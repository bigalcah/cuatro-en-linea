import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../src/server.ts';

export async function startApp(t, options) {
  const app = createApp(options);
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    app.closeAllConnections();
    return new Promise(resolve => app.close(resolve));
  });
  return `http://127.0.0.1:${app.address().port}`;
}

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
        const [, ...states] = await Promise.all([
          clients[index % 2].send({ type: 'move', room, col }),
          ...clients.map(client => client.next(message => message.type === 'state' && message.seq === index + 1)),
        ]);
        samples.push(performance.now() - start);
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
