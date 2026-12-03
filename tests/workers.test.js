import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashState } from '../src/game.ts';
import { startChrome } from './support/chrome.js';
import { create, open, startWorkers, until } from './support/workers.js';

const state = (client, predicate) => client.next(event => event.type === 'state' && predicate(event));
const session = client => client.next(event => event.type === 'session');
const action = (type, number, rest = {}) => ({ type, game: 1, actionId: `${type}-${number}`, ...rest });
const testedOrigin = async t => process.env.WORKERS_TEST_ORIGIN ?? (await startWorkers(t)).origin;

test('AC-026 AC-027 AC-029 Workers serves assets, distinct API routes and same-origin WebSocket admission', { timeout: 30000 }, async t => {
  const origin = await testedOrigin(t);
  for (const path of ['/', '/app.js', '/runtime.js', '/cloud-transport.js']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), path === '/' ? /text\/html/ : /javascript/);
    assert.equal(new URL(response.url).origin, origin);
  }
  for (const path of ['/api/does-not-exist', '/does-not-exist']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type'), /application\/json/);
  }
  const invalid = await fetch(`${origin}/api/rooms`, { method: 'POST', body: JSON.stringify({ nick: 'Ana', padding: 'x'.repeat(4096) }) });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'nick_invalid' });
  if (process.env.WORKERS_TEST_REVISION) {
    const remote = await fetch(`${origin}/api/health`).then(response => response.json());
    assert.equal(remote.version, process.env.WORKERS_TEST_REVISION);
  }
  const { room, token } = await create(origin);
  const socketPath = `/api/rooms/${room}/socket`;
  assert.equal((await fetch(origin + socketPath)).status, 426);
  const denied = await fetch(origin + socketPath, { headers: { Origin: 'http://localhost:1' } });
  assert.equal(denied.status, 403);
  const client = await open(origin, room);
  t.after(() => client.close());
  client.send(action('move', 1, { col: 0 }));
  assert.equal((await client.next(event => event.type === 'error')).code, 'invalid_message');
  client.send({ type: 'resume', token });
  assert.equal((await session(client)).role, 'R');
  assert.equal((await state(client, () => true)).seq, 0);
});

test('AC-028 plays and accepts a rematch using the Workers profile in Chrome', { timeout: 40000 }, async t => {
  const origin = await testedOrigin(t);
  const browsers = await Promise.all([startChrome(t), startChrome(t), startChrome(t)]);
  const pages = await Promise.all(browsers.map(openPage => openPage(origin)));
  const [red, yellow, spectator] = pages;
  for (const page of pages) await page.send('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-reduced-motion', value: 'reduce' },
  ] });
  const wait = (page, expression) => until(() => page.evaluate(expression));
  async function enter(page, nick, mode, room = '') {
    const button = `document.querySelector('button[value=${mode}]')`;
    await wait(page, `${button}?.disabled === false`);
    await page.evaluate(`document.querySelector('#nick').value=${JSON.stringify(nick)};
      document.querySelector('#code').value=${JSON.stringify(room)}; ${button}.click();`);
    await wait(page, `document.querySelector('#room').textContent.length === 6`);
    return page.evaluate(`document.querySelector('#room').textContent`);
  }
  const room = await enter(red, 'Ana', 'create');
  await enter(yellow, 'Luis', 'join', room);
  await enter(spectator, 'Público', 'join', room);
  for (const [index, col] of [3, 4, 3, 4, 3, 4, 3].entries()) {
    const page = pages[index % 2];
    const column = `document.querySelectorAll('.column')[${col}]`;
    await wait(page, `${column}?.disabled === false && document.querySelector('#board').dataset.seq === '${index}'`);
    await page.evaluate(`${column}.click()`);
  }
  await Promise.all(pages.map(page => wait(page, `document.querySelector('#status').textContent === 'Victoria de Rojo' &&
    document.querySelector('#board').dataset.seq === '7'`)));
  assert.equal(await spectator.evaluate(`document.querySelector('#spectators').textContent`), '1');
  await yellow.evaluate(`document.querySelector('#rematch').click()`);
  await wait(red, `document.querySelector('#rematch').textContent === 'Aceptar revancha'`);
  await red.evaluate('window.beforeRematchReload = true');
  await red.send('Page.reload');
  await wait(red, `!window.beforeRematchReload && document.querySelector('#rematch')?.textContent === 'Aceptar revancha'`);
  await red.evaluate(`document.querySelector('#rematch').click()`);
  await Promise.all(pages.map(page => wait(page, `document.querySelector('#board').dataset.seq === '0' &&
    document.querySelector('#players .nick').textContent === 'Luis'`)));
  const requested = new Set(pages.flatMap(page => page.requests));
  assert.ok(requested.has(`${origin}/api/rooms`));
  assert.ok(requested.has(`${origin}/api/rooms/${room}`));
  assert.ok([...requested].every(url => new URL(url).origin === origin));
  const socket = new URL(`/api/rooms/${room}/socket`, origin);
  socket.protocol = socket.protocol === 'https:' ? 'wss:' : 'ws:';
  assert.ok(pages.every(page => page.sockets.length >= 1 && page.sockets.every(url => url === socket.href)));
});

test('AC-028 AC-035 keeps the interface available during an outage and offers manual reconnection', { timeout: 30000 }, async t => {
  const origin = await testedOrigin(t);
  const newPage = await startChrome(t);
  const page = await newPage(origin);
  await page.send('Network.setBlockedURLs', { urls: [`${origin}/api/*`] });
  await page.send('Page.reload');
  await until(() => page.evaluate(`document.querySelector('#feedback')?.textContent.includes('servicio de partidas')`));
  assert.equal(await page.evaluate(`document.querySelector('h1').textContent`), 'Cuatro en Línea');
  assert.equal(await page.evaluate(`Array.from(document.querySelectorAll('#lobby button')).every(button => button.disabled)`), true);
  await until(() => page.evaluate(`document.querySelector('#retry').hidden === false`), 15000);
  await page.send('Network.setBlockedURLs', { urls: [] });
  await page.evaluate(`document.querySelector('#retry').click()`);
  await until(() => page.evaluate(`document.querySelector('button[value=create]').disabled === false`));
});

test('AC-030 issues 1000 unique active codes concurrently and enforces room capacity', { timeout: 240000 }, async t => {
  const { origin } = await startWorkers(t, 'tests/support/reservation-worker.js');
  const collision = 'PAIR23';
  const reserve = nick => fetch(`${origin}/api/test-reservation`, {
    method: 'POST', body: JSON.stringify({ code: collision, nick }),
  });
  const competing = await Promise.all([reserve('Ana'), reserve('Luis')]);
  assert.deepEqual(competing.map(response => response.status).sort(), [201, 409]);
  const winner = competing.findIndex(response => response.status === 201);
  const firstToken = (await competing[winner].json()).token;
  const reserved = await open(origin, collision);
  t.after(() => reserved.close());
  reserved.send({ type: 'resume', token: firstToken });
  assert.equal((await state(reserved, () => true)).players[0].nick, ['Ana', 'Luis'][winner]);
  const codes = new Set();
  for (let batch = 0; batch < 100; batch++) {
    const admissions = await Promise.all(Array.from({ length: 10 }, () => create(origin)));
    for (const { room } of admissions) {
      assert.match(room, /^[A-Z2-9]{6}$/);
      assert.equal(codes.has(room), false);
      codes.add(room);
    }
  }
  assert.equal(codes.size, 1000);
  t.diagnostic(`unique_active_rooms=${codes.size}`);
  const { room, token } = await create(origin);
  const clients = [];
  t.after(() => Promise.all(clients.map(client => client.close())));
  for (let index = 0; index < 11; index++) {
    const client = await open(origin, room);
    clients.push(client);
    client.send(index === 0 ? { type: 'resume', token } : { type: 'join', nick: `Persona ${index}` });
    if (index < 10) assert.equal((await session(client)).role, ['R', 'A'][index] ?? 'spectator');
    else assert.equal((await client.next(event => event.type === 'error')).code, 'room_full');
  }
  await state(clients[0], update => update.spectators === 8);
});

test('AC-031 AC-032 AC-034 reconstructs a SQLite room, retains authorization and deduplicates actions', { timeout: 60000 }, async t => {
  const runtime = await startWorkers(t);
  const { origin } = runtime;
  const { room, token } = await create(origin);
  const original = await Promise.all([open(origin, room), open(origin, room)]);
  const clients = [...original];
  t.after(() => Promise.all(clients.map(client => client.close())));
  const [red, yellow] = original;
  red.send({ type: 'resume', token });
  await session(red);
  yellow.send({ type: 'join', nick: 'Luis' });
  const otherToken = (await session(yellow)).token;
  for (const [index, col] of [3, 4, 3, 4, 3, 4, 3].entries()) {
    original[index % 2].send(action('move', index, { col }));
    await state(red, update => update.seq === index + 1);
  }
  yellow.send(action('rematch', 0, { action: 'request' }));
  const before = await state(red, update => update.rematch?.requester === 'A');
  await yellow.close();
  await red.close();
  await fetch(`${origin}/api/rooms/${room}`);
  await runtime.reconstruct();
  const fresh = await Promise.all([open(origin, room), open(origin, room)]);
  clients.push(...fresh);
  for (const [index, client] of fresh.entries()) {
    client.send({ type: 'resume', token: [token, otherToken][index] });
    assert.equal((await session(client)).role, ['R', 'A'][index]);
    const after = await state(client, update => update.rematch?.requester === 'A');
    assert.equal(hashState(after), hashState(before));
    assert.deepEqual(after.players, before.players);
  }
  fresh[0].send(action('move', 6, { col: 3 }));
  await until(() => fresh[0].events.filter(event => event.type === 'state' && event.seq === 7).length === 3);
  const spectator = await open(origin, room);
  clients.push(spectator);
  spectator.send({ type: 'join', nick: 'Espectador' });
  assert.equal((await session(spectator)).role, 'spectator');
  spectator.send(action('rematch', 1, { action: 'accept', role: 'R' }));
  assert.equal((await spectator.next(event => event.type === 'error')).code, 'invalid_message');
  const accept = action('rematch', 1, { action: 'accept' });
  fresh[0].send(accept);
  const restarted = await state(fresh[1], update => update.game === 2);
  fresh[0].send(accept);
  assert.equal((await fresh[0].next(event => event.type === 'error')).code, 'invalid_message');
  assert.equal(restarted.seq, 0);
  assert.equal(restarted.rematch, null);
  assert.equal(restarted.players[0].nick, 'Luis');
});
