import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { hashState } from '../src/game.ts';
import { create, open, startWorkers } from './support/workers.js';

test('AC-037 measures confirmed move delivery through Workers with two players and eight spectators', { timeout: 90000 }, async t => {
  const deployed = process.env.WORKERS_TEST_ORIGIN;
  const origin = deployed ?? (await startWorkers(t)).origin;
  const health = await fetch(origin + '/api/health');
  assert.equal(health.status, 200);
  const { version } = await health.json();
  const edge = health.headers.get('cf-ray')?.split('-').at(-1) ?? null;
  const { room, token } = await create(origin);
  const clients = [];
  t.after(() => Promise.all(clients.map(client => client.close())));
  for (let index = 0; index < 10; index++) {
    const client = await open(origin, room);
    clients.push(client);
    client.send(index === 0 ? { type: 'resume', token } : { type: 'join', nick: `Persona ${index}` });
    const admitted = await client.next(event => event.type === 'session');
    assert.equal(admitted.role, ['R', 'A'][index] ?? 'spectator');
  }
  const samples = [];
  const columns = [0, 1, 1, 2, 3, 2, 2, 3, 6, 3];
  if (deployed) await pause(18_000);
  for (const [index, col] of columns.entries()) {
    const start = performance.now();
    clients[index % 2].send({ type: 'move', game: 1, col, actionId: `observed-${index}` });
    const states = await Promise.all(clients.map(client => client.next(event => event.type === 'state' && event.seq === index + 1)));
    samples.push(performance.now() - start);
    assert.ok(states.every(state => state.spectators === 8 && state.players.length === 2));
    assert.equal(new Set(states.map(hashState)).size, 1);
  }
  const p95 = [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
  t.diagnostic(JSON.stringify({ environment: deployed ? 'published' : 'local', origin, version, edge,
    players: 2, spectators: 8, moves: samples.length, p95Ms: Number(p95.toFixed(2)), client: process.version }));
});
