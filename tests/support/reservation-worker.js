import worker, { DurableRoom as ProductionRoom } from '../../src/worker.js';

export class DurableRoom extends ProductionRoom {
  async fetch(request) {
    if (new URL(request.url).pathname !== '/test-time') return super.fetch(request);
    const { advance = 0, tie = false, alarm = false } = await request.json();
    await this.ctx.blockConcurrencyWhile(async () => {
      const room = await this.ctx.storage.get('room');
      if (!room || advance === 0) return;
      const reservations = room.members.filter(member => member.reservedUntil !== null);
      const earliest = Math.min(...reservations.map(member => member.reservedUntil));
      for (const member of reservations) member.reservedUntil = (tie ? earliest : member.reservedUntil) - advance;
      if (room.idleSince !== null) room.idleSince -= advance;
      await this.ctx.storage.put('room', room);
    });
    if (alarm) await this.alarm();
    const room = await this.ctx.storage.get('room');
    return Response.json({
      stored: Boolean(room),
      alarm: await this.ctx.storage.getAlarm(),
      members: room?.members.map(member => ({ role: member.role, reservedUntil: member.reservedUntil })) ?? [],
      state: room?.state ?? null,
    });
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path !== '/api/test-reservation' && path !== '/api/test-time') return worker.fetch(request, env);
    const input = await request.json();
    const route = path === '/api/test-reservation' ? 'reserve' : 'test-time';
    return env.ROOMS.getByName(input.code).fetch(`https://room.internal/${route}`, {
      method: 'POST', body: JSON.stringify(input),
    });
  },
};
