import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { hashState } from '../src/game.ts';
import { create, open, startWorkers, until } from './support/workers.js';

const state = (client, predicate = () => true) => client.next(event => event.type === 'state' && predicate(event));
const session = client => client.next(event => event.type === 'session');
const failure = (client, code) => client.next(event => event.type === 'error' && event.code === code);

async function fixture(t) {
  const { origin } = await startWorkers(t, 'tests/support/reservation-worker.js');
  const { room, token } = await create(origin);
  const clients = [];
  t.after(() => Promise.all(clients.map(client => client.close())));
  async function attach(message) {
    const client = await open(origin, room);
    clients.push(client);
    if (message) client.send(message);
    return client;
  }
  async function shift(input = {}) {
    const response = await fetch(`${origin}/api/test-time`, { method: 'POST', body: JSON.stringify({ code: room, ...input }) });
    assert.equal(response.status, 200);
    return response.json();
  }
  const red = await attach({ type: 'resume', token });
  assert.equal((await session(red)).role, 'R');
  const yellow = await attach({ type: 'join', nick: 'Luis' });
  assert.equal((await session(yellow)).role, 'A');
  const viewer = await attach({ type: 'join', nick: 'Espectador' });
  assert.equal((await session(viewer)).role, 'spectator');
  return { origin, token, room, red, yellow, viewer, attach, shift };
}

test('AC-033 restores at 30 seconds and applies tied expired reservations before a late alarm', { timeout: 30000 }, async t => {
  const { token, red, yellow, viewer, attach, shift } = await fixture(t);
  const before = await state(viewer);
  await red.close();
  const first = await until(async () => {
    const storage = await shift();
    return storage.members.some(member => member.role === 'R' && member.reservedUntil !== null) && storage;
  });
  assert.equal(first.alarm, first.members.find(member => member.role === 'R').reservedUntil);
  await shift({ advance: 30_000, alarm: true });
  const reconnected = await attach({ type: 'resume', token });
  assert.equal((await session(reconnected)).role, 'R');
  assert.equal(hashState(await state(reconnected)), hashState(before));

  await reconnected.close();
  await yellow.close();
  await until(async () => (await shift()).members.filter(member => member.reservedUntil !== null).length === 2);
  await shift({ advance: 61_000, tie: true });
  viewer.send({ type: 'move', game: 1, col: 3, actionId: 'late-before-alarm' });
  const abandoned = await state(viewer, update => update.status === 'forfeit');
  assert.equal(abandoned.winner, 'A');
  assert.equal(abandoned.seq, before.seq);
  for (let repeat = 0; repeat < 2; repeat++) {
    const retry = await shift({ alarm: true });
    assert.equal(hashState(retry.state), hashState(abandoned));
  }
  const expired = await attach({ type: 'resume', token });
  assert.equal((await failure(expired, 'invalid_message')).code, 'invalid_message');
});

test('AC-034 ignores forged roles and preserves the per-socket limit through the room lifecycle', { timeout: 30000 }, async t => {
  const { red, yellow, viewer, attach } = await fixture(t);
  await pause(1050);
  const stranger = await attach({ type: 'resume', token: '00000000-0000-4000-8000-000000000000' });
  await failure(stranger, 'invalid_message');
  viewer.send({ type: 'move', game: 1, col: 3, actionId: 'forged-role', role: 'R', color: 'R' });
  await failure(viewer, 'spectator_cannot_move');
  yellow.send({ type: 'move', game: 1, col: 3, actionId: 'forged-color', role: 'R', color: 'R' });
  await failure(yellow, 'not_your_turn');
  for (let index = 0; index < 50; index++) red.send({ type: 'unknown', game: 1, actionId: `message-${index}` });
  await until(() => red.events.filter(event => event.type === 'error').length === 50);
  assert.deepEqual(red.events.filter(event => event.type === 'error').map(event => event.code), [
    ...Array(10).fill('invalid_message'), ...Array(40).fill('rate_limited'),
  ]);
  await pause(1050);
  red.send({ type: 'move', game: 1, col: 3, actionId: 'move-after-refill' });
  assert.equal((await state(viewer, update => update.seq === 1)).board[5], '...R...');
});

test('AC-036 keeps an occupied room and removes its storage and old tokens after 24 hours idle', { timeout: 30000 }, async t => {
  const { origin, room, token, red, yellow, viewer, attach, shift } = await fixture(t);
  const day = 24 * 60 * 60 * 1000;
  await red.close();
  await yellow.close();
  await until(async () => (await shift()).members.filter(member => member.reservedUntil !== null).length === 2);
  assert.equal((await shift({ advance: 30_000, alarm: true })).members.length, 3);
  const watching = await shift({ advance: day, alarm: true });
  assert.equal(watching.stored, true);
  assert.deepEqual(watching.members, [{ role: 'spectator', reservedUntil: null }]);
  await viewer.close();
  await until(async () => (await shift()).members.length === 0);
  assert.equal((await shift({ advance: day - 1000, alarm: true })).stored, true);
  const deleted = await shift({ advance: 2000, alarm: true });
  assert.equal(deleted.stored, false);
  assert.equal(deleted.alarm, null);
  assert.equal((await fetch(`${origin}/api/rooms/${room}`)).status, 404);
  const reused = await fetch(`${origin}/api/test-reservation`, { method: 'POST', body: JSON.stringify({ code: room, nick: 'Nueva' }) });
  assert.equal(reused.status, 201);
  const old = await attach({ type: 'resume', token });
  await failure(old, 'invalid_message');
  old.send({ type: 'resume', token: (await reused.json()).token });
  assert.equal((await session(old)).role, 'R');
  assert.equal((await state(old)).players[0].nick, 'Nueva');
});
