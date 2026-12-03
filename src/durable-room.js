import { DurableObject } from 'cloudflare:workers';
import { parseJson, reasons } from './protocol.ts';
import { act, createRoom, deadline, departure, inactivityMs, issueMember, reservationMs, settle, snapshot, tokenDigest, validNick } from './cloud-game.js';

const key = 'room';
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const send = (socket, message) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
};
const fail = (socket, code) => send(socket, { type: 'error', code, message: reasons[code] });

export class DurableRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const connections = ctx.getWebSockets().length;
    if (connections > 0) console.log(JSON.stringify({ event: 'room_wake', connections, revision: env.GAME_REVISION ?? 'local' }));
  }

  async fetch(request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const { pathname } = new URL(request.url);
      const now = Date.now();
      const room = await this.load(now);
      if (pathname === '/reserve') {
        if (room) return json({ error: 'room_exists' }, 409);
        const { code, nick } = await request.json();
        const { member, token } = issueMember(nick, 'R', now + reservationMs);
        await this.save(createRoom(code, member));
        return json({ room: code, token }, 201);
      }
      if (!room) return json({ error: 'room_not_found' }, 404);
      if (pathname === '/status') return json({ room: room.code });
      if (pathname !== '/socket') return json({ error: 'not_found' }, 404);
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ memberId: null, recent: [] });
      return new Response(null, { status: 101, webSocket: client });
    });
  }

  async load(now, closing = null) {
    const room = await this.ctx.storage.get(key);
    if (!room) return null;
    const present = new Set(this.ctx.getWebSockets().filter(socket => socket.readyState === WebSocket.OPEN || socket === closing)
      .map(socket => socket.deserializeAttachment()?.memberId));
    const lost = room.members.filter(member => member.reservedUntil === null && !present.has(member.id));
    for (const member of lost) {
      if (member.role === 'spectator') departure(room, member);
      else member.reservedUntil = now + reservationMs;
    }
    const changed = settle(room, now) || lost.length > 0;
    if (room.idleSince !== null && room.idleSince + inactivityMs <= now) {
      for (const socket of this.ctx.getWebSockets()) socket.close(1001, 'Room closed');
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.deleteAlarm();
      return null;
    }
    if (changed) {
      await this.save(room);
      this.broadcast(room);
    }
    return room;
  }

  async save(room) {
    const next = deadline(room);
    await this.ctx.storage.transaction(async transaction => {
      await transaction.put(key, room);
      const alarm = await transaction.getAlarm();
      if (next === null && alarm !== null) await transaction.deleteAlarm();
      if (next !== null && next !== alarm) await transaction.setAlarm(next);
    });
    await this.ctx.storage.sync();
  }

  sendSession(room, socket, member, token = undefined) {
    send(socket, { type: 'session', room: room.code, role: member.role, token });
  }

  broadcast(room, updateRoles = false) {
    const state = snapshot(room);
    for (const socket of this.ctx.getWebSockets()) {
      const id = socket.deserializeAttachment()?.memberId;
      const member = room.members.find(candidate => candidate.id === id);
      if (!member) continue;
      if (updateRoles) this.sendSession(room, socket, member);
      send(socket, state);
    }
  }

  async admit(room, socket, attachment, message) {
    let member;
    let token;
    if (message.type === 'resume' && typeof message.token === 'string' && message.token.length === 36) {
      token = message.token;
      const digest = tokenDigest(token);
      member = room.members.find(candidate => candidate.digest === digest && candidate.reservedUntil !== null);
      if (!member) return fail(socket, 'invalid_message');
      member.reservedUntil = null;
    } else if (message.type === 'join') {
      if (!validNick(message.nick)) return fail(socket, 'nick_invalid');
      const player = room.state.status === 'playing'
        ? ['R', 'A'].find(color => !room.members.some(candidate => candidate.role === color)) : undefined;
      if (!player && room.members.filter(candidate => candidate.role === 'spectator').length >= 8) {
        return fail(socket, 'room_full');
      }
      const admission = issueMember(message.nick, player ?? 'spectator');
      member = admission.member;
      token = admission.token;
      room.members.push(member);
    } else {
      return fail(socket, 'invalid_message');
    }
    room.idleSince = null;
    await this.save(room);
    socket.serializeAttachment({ ...attachment, memberId: member.id });
    this.sendSession(room, socket, member, token);
    this.broadcast(room);
  }

  async webSocketMessage(socket, input) {
    await this.ctx.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const attachment = socket.deserializeAttachment();
      if (!attachment) return fail(socket, 'invalid_message');
      const recent = attachment.recent.filter(time => time > now - 1000);
      if (recent.length >= 10) return fail(socket, 'rate_limited');
      recent.push(now);
      attachment.recent = recent;
      socket.serializeAttachment(attachment);
      const room = await this.load(now);
      const message = typeof input === 'string' && input.length <= 4096 ? parseJson(input) : null;
      if (!room || !message || typeof message !== 'object' || message.room !== room.code) return fail(socket, 'invalid_message');
      if (!attachment.memberId) return this.admit(room, socket, attachment, message);
      const member = room.members.find(candidate => candidate.id === attachment.memberId);
      if (!member) return fail(socket, 'invalid_message');
      const result = act(room, member, message);
      if (result === 'duplicate') return send(socket, snapshot(room));
      if (result !== 'restart' && result !== 'changed' && result !== 'left') return fail(socket, result);
      settle(room, now);
      await this.save(room);
      if (result === 'left') {
        socket.serializeAttachment({ ...attachment, memberId: null });
        send(socket, { type: 'left' });
        socket.close(1000, 'Left room');
      }
      this.broadcast(room, result === 'restart');
    });
  }

  async webSocketClose(socket) {
    try {
      await this.ctx.blockConcurrencyWhile(async () => {
        const now = Date.now();
        const room = await this.load(now, socket);
        const memberId = socket.deserializeAttachment()?.memberId;
        const member = room?.members.find(candidate => candidate.id === memberId);
        if (!member || member.reservedUntil !== null) return;
        if (member.role === 'spectator') departure(room, member);
        else member.reservedUntil = now + reservationMs;
        settle(room, now);
        await this.save(room);
        this.broadcast(room);
      });
    } finally {
      socket.close(1000);
    }
  }

  async webSocketError(socket) {
    await this.webSocketClose(socket);
  }

  async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      const room = await this.load(Date.now());
      if (!room) return;
      const next = deadline(room);
      if (next !== null && await this.ctx.storage.getAlarm() !== next) await this.ctx.storage.setAlarm(next);
    });
  }
}
