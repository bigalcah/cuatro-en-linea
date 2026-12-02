import { createHash } from 'node:crypto';
import { createGame, move, opposite } from './game.ts';

export const reservationMs = 60_000;
export const inactivityMs = 24 * 60 * 60 * 1000;
export const roomCode = /^[A-Z2-9]{6}$/;
export const validNick = nick => typeof nick === 'string' && [...nick].length >= 1 && [...nick].length <= 16;
export const tokenDigest = token => createHash('sha256').update(token).digest('hex');

export function issueMember(nick, role, reservedUntil = null) {
  const token = crypto.randomUUID();
  const member = { id: crypto.randomUUID(), nick, role, digest: tokenDigest(token), reservedUntil };
  return { member, token };
}

export function createRoom(code, creator) {
  return {
    code, members: [creator], game: 1, state: createGame(), requester: null, applied: [], idleSince: null,
  };
}

export function departure(room, member) {
  const other = room.members.find(candidate => candidate.role !== 'spectator' && candidate.id !== member.id);
  room.members = room.members.filter(candidate => candidate.id !== member.id);
  if (member.role === 'spectator') return;
  room.requester = null;
  if (room.state.status === 'playing' && other) {
    room.state = { ...room.state, status: 'forfeit', turn: null, winner: other.role, win_cells: [] };
  }
}

export function settle(room, now) {
  const expired = room.members.filter(member => member.reservedUntil !== null && member.reservedUntil <= now);
  expired.sort((left, right) => left.reservedUntil - right.reservedUntil || Number(right.role === 'R') - Number(left.role === 'R'));
  for (const member of expired) departure(room, member);
  if (room.members.length === 0) room.idleSince ??= expired.at(-1)?.reservedUntil ?? now;
  if (room.members.length > 0) room.idleSince = null;
  return expired.length > 0;
}

export function deadline(room) {
  const dates = room.members.flatMap(member => member.reservedUntil === null ? [] : [member.reservedUntil]);
  if (room.idleSince !== null) dates.push(room.idleSince + inactivityMs);
  return dates.length ? Math.min(...dates) : null;
}

function rematchAvailable(room) {
  return (room.state.status === 'win' || room.state.status === 'draw') &&
    room.members.filter(member => member.role !== 'spectator').length === 2;
}

export function snapshot(room) {
  const players = ['R', 'A'].flatMap(color => {
    const member = room.members.find(candidate => candidate.role === color);
    return member ? [{ nick: member.nick, color }] : [];
  });
  return {
    type: 'state', room: room.code, game: room.game, ...room.state, players,
    spectators: room.members.filter(member => member.role === 'spectator' && member.reservedUntil === null).length,
    rematch: rematchAvailable(room)
      ? { requester: room.members.find(member => member.id === room.requester)?.role ?? null } : null,
  };
}

function requestRematch(room, member, action) {
  if (!rematchAvailable(room) || member.role === 'spectator') return 'invalid_message';
  if (action === 'request') {
    if (room.state.status === 'win' && member.role === room.state.winner) return 'invalid_message';
    if (room.requester === member.id) return 'duplicate';
    if (room.requester === null) {
      room.requester = member.id;
      return 'changed';
    }
  } else if (action !== 'accept' || room.requester === null || room.requester === member.id) {
    return 'invalid_message';
  }
  for (const player of room.members) if (player.role !== 'spectator') player.role = opposite(player.role);
  room.state = createGame();
  room.requester = null;
  room.game++;
  room.applied = [];
  return 'restart';
}

export function act(room, member, message) {
  if (message.room !== room.code || message.game !== room.game ||
      typeof message.actionId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(message.actionId)) return 'invalid_message';
  const key = `${member.id}/${message.actionId}`;
  if (room.applied.includes(key)) return 'duplicate';
  if (message.type === 'move') {
    if (member.role === 'spectator') return 'spectator_cannot_move';
    if (room.state.status === 'playing' && room.members.filter(player => player.role !== 'spectator').length !== 2) return 'invalid_message';
    const result = move(room.state, member.role, message.col);
    if (!result.ok) return result.code;
    room.state = result.state;
    room.applied.push(key);
    return 'changed';
  }
  if (message.type === 'rematch') {
    const result = requestRematch(room, member, message.action);
    if (result === 'changed') room.applied.push(key);
    return result;
  }
  if (message.type === 'leave') {
    departure(room, member);
    return 'left';
  }
  return 'invalid_message';
}
