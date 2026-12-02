import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../../', import.meta.url));

export async function startWorkers(t, entrypoint) {
  const statePath = await mkdtemp(join(tmpdir(), 'cuatro-workers-'));
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  let processGroup;

  async function stop() {
    if (!processGroup) return;
    const { child, exited } = processGroup;
    processGroup = null;
    if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGTERM');
    await exited;
  }

  async function start() {
    const binary = join(cwd, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    const local = existsSync(binary);
    const args = ['dev', ...(entrypoint ? [entrypoint] : []), '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0',
      '--var', `GAME_ORIGINS:${origin}`, '--persist-to', statePath];
    const child = spawn(local ? process.execPath : 'npm', local ? [binary, ...args] : [
      'exec', '--offline', '--yes', '--package=wrangler@4.170.0', '--', 'wrangler', ...args,
    ], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
    processGroup = { child, exited: once(child, 'close') };
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-4000); });
    const end = Date.now() + 15000;
    while (Date.now() < end && child.exitCode === null) {
      try {
        const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(500) });
        if (response.ok) return;
      } catch (error) {
        if (!(error instanceof TypeError || error instanceof DOMException)) throw error;
      }
      await pause(50);
    }
    assert.fail(`Wrangler local did not start: ${output}`);
  }

  t.after(async () => {
    await stop();
    await rm(statePath, { recursive: true, force: true });
  });
  await start();
  return { origin, async reconstruct() { await stop(); await start(); } };
}

export async function create(origin, nick = 'Ana') {
  const response = await fetch(`${origin}/api/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nick }),
  });
  if (response.status !== 201) assert.fail(`Room creation returned ${response.status}: ${(await response.text()).slice(0, 240)}`);
  return response.json();
}

export async function open(origin, room) {
  const url = new URL(`/api/rooms/${room}/socket`, origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url, { headers: { origin } });
  const events = [];
  const waiters = new Set();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    events.push(message);
    for (const notify of waiters) notify(message);
  });
  await until(() => socket.readyState !== WebSocket.CONNECTING);
  assert.equal(socket.readyState, WebSocket.OPEN);
  return {
    events,
    send: message => socket.send(JSON.stringify({ room, ...message })),
    next(predicate) {
      const observed = events.find(predicate);
      if (observed) return Promise.resolve(observed);
      return new Promise((resolve, reject) => {
        const finish = message => {
          if (!predicate(message)) return;
          waiters.delete(finish);
          clearTimeout(timeout);
          resolve(message);
        };
        const timeout = setTimeout(() => {
          waiters.delete(finish);
          reject(new Error(`Timed out waiting for a matching WebSocket message. Received: ${events.map(event => event.type).join(', ')}`));
        }, 7000);
        waiters.add(finish);
      });
    },
    async close() {
      socket.close();
      await until(() => socket.readyState === WebSocket.CLOSED);
    },
  };
}

export async function until(poll, timeout = 7000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await poll();
    if (value) return value;
    await pause(20);
  }
  assert.fail(`Timed out waiting for ${poll}`);
}
