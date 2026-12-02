import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { startApp } from './support/http.js';

async function connect(origin) {
  const abort = new AbortController();
  const response = await fetch(origin + '/events', { signal: abort.signal });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function next(predicate) {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const message = JSON.parse(buffer.slice(6, end));
        buffer = buffer.slice(end + 2);
        if (predicate(message)) return message;
      } else {
        const { done, value } = await reader.read();
        assert.equal(done, false, 'event stream closed');
        buffer += value;
      }
    }
  }
  const { connection } = await next(message => message.type === 'connection');
  return {
    next,
    close: () => abort.abort(),
    async send(message) {
      const response = await fetch(origin + '/messages', {
        method: 'POST',
        headers: { 'X-Game-Connection': connection, 'Content-Type': 'application/json' },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(3000),
      });
      assert.equal(response.status, 204);
    },
  };
}

function hash({ board, seq, status, turn, win_cells, winner }) {
  return createHash('sha256').update(JSON.stringify({ board, seq, status, turn, win_cells, winner })).digest('hex');
}

test('AC-020 AC-021 enforces the rematch order over direct HTTP messages', { timeout: 10000 }, async t => {
  const origin = await startApp(t);
  const clients = await Promise.all([connect(origin), connect(origin), connect(origin)]);
  const [red, yellow, spectator] = clients;
  t.after(() => clients.forEach(client => client.close()));
  await red.send({ type: 'create', nick: 'Ana' });
  const { room } = await red.next(event => event.type === 'session');
  await yellow.send({ type: 'join', room, nick: 'Luis' });
  await spectator.send({ type: 'join', room, nick: 'Público' });
  for (const [index, col] of [3, 4, 3, 4, 3, 4, 3].entries()) {
    await clients[index % 2].send({ type: 'move', room, col });
  }
  const victory = await red.next(event => event.type === 'state' && event.status === 'win');
  const request = { type: 'rematch', room, game: victory.game, action: 'request' };
  const accept = { ...request, action: 'accept' };
  for (const [client, action] of [[red, request], [red, accept], [spectator, request], [spectator, accept]]) {
    await client.send(action);
    assert.equal((await client.next(event => event.type === 'error')).code, 'invalid_message');
  }
  await yellow.send(request);
  const pending = await red.next(event => event.type === 'state' && event.rematch?.requester === 'A');
  assert.equal(hash(pending), hash(victory));
  await red.send(accept);
  const restarted = await spectator.next(event => event.type === 'state' && event.game === victory.game + 1);
  assert.equal(restarted.seq, 0);
  assert.equal(restarted.players[0].nick, 'Luis');
});

test('AC-007 E1-TC-14 synchronizes three localhost clients across 200 moves', { timeout: 20000 }, async t => {
  const origin = await startApp(t);
  const samples = [];
  const columns = [0, 1, 1, 2, 3, 2, 2, 3, 6, 3];
  for (let game = 0; game < 20; game++) {
    const clients = await Promise.all([connect(origin), connect(origin), connect(origin)]);
    const [red, yellow, spectator] = clients;
    try {
      await red.send({ type: 'create', nick: 'Ana' });
      const { room } = await red.next(message => message.type === 'session');
      await yellow.send({ type: 'join', room, nick: 'Luis' });
      await spectator.send({ type: 'join', room, nick: 'Público' });
      await Promise.all(clients.map(client => client.next(message => message.type === 'state' && message.spectators === 1)));
      for (const [index, col] of columns.entries()) {
        const start = performance.now();
        const [states] = await Promise.all([
          Promise.all(clients.map(client => client.next(message => message.type === 'state' && message.seq === index + 1)))
            .then(states => {
              samples.push(performance.now() - start);
              return states;
            }),
          clients[index % 2].send({ type: 'move', room, col }),
        ]);
        assert.equal(new Set(states.map(hash)).size, 1);
      }
    } finally {
      for (const client of clients) client.close();
    }
  }
  samples.sort((a, b) => a - b);
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
  t.diagnostic(`moves=${samples.length} p95_ms=${p95.toFixed(3)}`);
  assert.ok(p95 <= 250);
});

test('AC-014 E1-TC-15 limits 50 localhost messages and retains the connection', { timeout: 10000 }, async t => {
  const origin = await startApp(t);
  const client = await connect(origin);
  const codes = [];
  try {
    const receive = (async () => {
      for (let i = 0; i < 50; i++) codes.push((await client.next(message => message.type === 'error')).code);
    })();
    const start = performance.now();
    await Promise.all([receive, ...Array.from({ length: 50 }, () => client.send({ type: 'unknown' }))]);
    assert.ok(performance.now() - start < 1000, 'the burst reached the server inside a second');
    assert.deepEqual(codes.slice(0, 10), Array(10).fill('invalid_message'));
    assert.deepEqual(codes.slice(10), Array(40).fill('rate_limited'));
    await new Promise(resolve => setTimeout(resolve, 1000));
    await client.send({ type: 'create', nick: 'Ana' });
    assert.equal((await client.next(message => message.type === 'session' || message.type === 'error')).type, 'session');
  } finally {
    client.close();
  }
});
