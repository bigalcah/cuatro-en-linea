import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Rooms } from '../src/rooms.ts';
import { hashState } from '../src/game.ts';

function fakeClock() {
  let now = 0;
  const tasks = new Map();
  return {
    now: () => now,
    schedule(delay, callback) {
      tasks.set(callback, now + delay);
      return () => tasks.delete(callback);
    },
    advance(ms, deliver = true) {
      now += ms;
      if (!deliver) return;
      for (const [callback, deadline] of tasks) {
        if (deadline <= now) {
          tasks.delete(callback);
          callback();
        }
      }
    },
  };
}

test('AC-008 E1-TC-10 applies an expired reservation before a move', () => {
  const clock = fakeClock();
  const rooms = new Rooms(clock);
  const { red, yellow, room } = pair(rooms);
  yellow.close();
  clock.advance(61_000, false);
  red.send({ type: 'move', room, col: 3 });
  assert.equal(red.last('state').status, 'forfeit');
  assert.equal(red.last('state').seq, 0);
  assert.equal(red.last('error').code, 'game_over');
});

test('AC-008 E1-TC-10 awards the first expired deadline even if the other player tries to resume first', () => {
  const clock = fakeClock();
  const rooms = new Rooms(clock);
  const { red, yellow, room } = pair(rooms);
  const spectator = connect(rooms);
  spectator.send({ type: 'join', room, nick: 'Público' });
  const { token } = red.last('session');
  yellow.close();
  clock.advance(1000, false);
  red.close();
  clock.advance(61_000, false);
  const returning = connect(rooms);
  returning.send({ type: 'resume', token });
  assert.equal(returning.last('error').code, 'invalid_message');
  assert.equal(spectator.last('state').status, 'forfeit');
  assert.equal(spectator.last('state').winner, 'R');
});

const create = { type: 'create', nick: 'Ana' };
function connect(rooms) {
  const messages = [];
  const connection = rooms.connect(message => messages.push(message));
  return {
    send: message => rooms.receive(connection, message),
    close: () => rooms.disconnect(connection),
    last: type => messages.findLast(message => message.type === type),
  };
}

function pair(rooms) {
  const red = connect(rooms);
  const yellow = connect(rooms);
  red.send(create);
  const { room } = red.last('session');
  yellow.send({ type: 'join', room, nick: 'Luis' });
  return { red, yellow, room };
}

test('AC-009 AC-020 AC-021 E1-TC-13 restarts only after the loser requests and winner accepts', () => {
  const rooms = new Rooms(fakeClock());
  const { red, yellow, room } = pair(rooms);
  const request = { type: 'rematch', room, game: 1, action: 'request' };
  const accept = { ...request, action: 'accept' };
  red.send(request);
  assert.equal(red.last('error').code, 'invalid_message');
  for (const [index, col] of [3, 4, 3, 4, 3, 4, 3].entries()) {
    (index % 2 ? yellow : red).send({ type: 'move', room, col });
  }
  assert.equal(red.last('state').status, 'win');
  const spectator = connect(rooms);
  spectator.send({ type: 'join', room, nick: 'Público' });
  spectator.send(request);
  assert.equal(spectator.last('error').code, 'invalid_message');
  red.send(request);
  red.send(accept);
  assert.equal(red.last('state').rematch.requester, null);
  yellow.send(request);
  yellow.send(request);
  yellow.send(accept);
  assert.equal(yellow.last('error').code, 'invalid_message');
  spectator.send(accept);
  assert.equal(spectator.last('error').code, 'invalid_message');
  assert.equal(red.last('state').rematch.requester, 'A');
  assert.equal(red.last('state').seq, 7);
  red.send(accept);
  const initial = red.last('state');
  red.send(accept);
  assert.deepEqual(red.last('state'), initial);
  assert.equal(initial.game, 2);
  assert.equal(initial.rematch, null);
  assert.equal(initial.seq, 0);
  assert.equal(initial.turn, 'R');
  assert.equal(hashState(initial), 'c0ed0d6305ed39d5a73ade87dec83ac095a7f3ef3e7c6b91f457c6db12c039bc');
  assert.equal(red.last('session').role, 'A');
  assert.equal(yellow.last('session').role, 'R');
  assert.deepEqual(initial.players, [{ color: 'R', nick: 'Luis' }, { color: 'A', nick: 'Ana' }]);
  yellow.send({ type: 'move', room, col: 2 });
  assert.equal(red.last('state').board[5], '..R....');
});

for (const requestBeforeDisconnect of [false, true]) {
  test(`AC-009 AC-023 E1-TC-13 honors a rematch request ${requestBeforeDisconnect ? 'before' : 'during'} a reserved disconnection`, () => {
    const clock = fakeClock();
    const rooms = new Rooms(clock);
    const { red, yellow, room } = pair(rooms);
    const request = { type: 'rematch', room, game: 1, action: 'request' };
    const accept = { ...request, action: 'accept' };
    for (const [index, col] of [3, 4, 3, 4, 3, 4, 3].entries()) {
      (index % 2 ? yellow : red).send({ type: 'move', room, col });
    }
    const { token } = red.last('session');
    if (requestBeforeDisconnect) yellow.send(request);
    red.close();
    if (!requestBeforeDisconnect) yellow.send(request);
    assert.equal(yellow.last('state').rematch.requester, 'A');
    assert.equal(yellow.last('state').seq, 7);

    clock.advance(30_000);
    const returning = connect(rooms);
    returning.send({ type: 'resume', token });
    assert.equal(returning.last('state').rematch.requester, 'A');
    returning.send(accept);
    assert.equal(returning.last('state').seq, 0);
    assert.equal(returning.last('session').role, 'A');
    assert.equal(yellow.last('session').role, 'R');
  });
}

const drawColumns = JSON.parse(readFileSync(new URL('./fixtures/e1_esperado.json', import.meta.url)))['E1-TC-08'].input_cols;

for (const firstColor of ['R', 'A']) {
  test(`AC-022 counts the second draw request as acceptance when ${firstColor} requests first`, () => {
    const clock = fakeClock();
    const rooms = new Rooms(clock);
    const { red, yellow, room } = pair(rooms);
    for (const [index, col] of drawColumns.entries()) {
      clock.advance(150);
      (index % 2 ? yellow : red).send({ type: 'move', room, col });
    }
    const request = { type: 'rematch', room, game: red.last('state').game, action: 'request' };
    const [first, second] = firstColor === 'R' ? [red, yellow] : [yellow, red];
    assert.equal(first.last('state').status, 'draw');
    first.send(request);
    first.send(request);
    assert.equal(second.last('state').status, 'draw');
    assert.equal(second.last('state').rematch.requester, firstColor);
    second.send(request);
    assert.equal(first.last('state').game, 2);
    assert.equal(first.last('state').seq, 0);
    assert.equal(first.last('state').rematch, null);
    second.send(request);
    assert.equal(first.last('state').game, 2);
  });
}

for (const departure of ['leave', 'expiry']) {
  test(`AC-023 drops a pending request after a player leaves by ${departure}`, () => {
    const clock = fakeClock();
    const rooms = new Rooms(clock);
    const { red, yellow, room } = pair(rooms);
    for (const [index, col] of [3, 4, 3, 4, 3, 4, 3].entries()) {
      (index % 2 ? yellow : red).send({ type: 'move', room, col });
    }
    const token = red.last('session').token;
    const request = { type: 'rematch', room, game: 1, action: 'request' };
    yellow.send(request);
    const before = yellow.last('state');
    assert.equal(before.rematch.requester, 'A');
    if (departure === 'leave') red.send({ type: 'leave', room });
    else {
      red.close();
      clock.advance(61_000);
    }
    const after = yellow.last('state');
    assert.equal(after.rematch, null);
    assert.equal(after.game, before.game);
    assert.equal(hashState(after), hashState(before));
    const returning = connect(rooms);
    returning.send({ type: 'resume', token });
    assert.equal(returning.last('error').code, 'invalid_message');
  });
}

test('AC-012 E1-TC-12-A applies nickname bounds to creation and joining', () => {
  const rooms = new Rooms(fakeClock());
  const { room } = pair(rooms);
  for (const nick of ['', 'a', '😀'.repeat(16), 'a'.repeat(17), '<img src=x onerror=alert(1)>']) {
    const allowed = [1, 16].includes([...nick].length);
    for (const request of [{ type: 'create', nick }, { type: 'join', room, nick }]) {
      const client = connect(rooms);
      client.send(request);
      if (allowed) assert.ok(client.last('session'));
      else assert.equal(client.last('error').code, 'nick_invalid');
    }
  }
});

test('AC-001 E1-TC-13 issues 1000 distinct active room codes', () => {
  const rooms = new Rooms(fakeClock());
  const codes = Array.from({ length: 1000 }, () => {
    const client = connect(rooms);
    client.send(create);
    const { room } = client.last('session');
    assert.match(room, /^[A-Z2-9]{6}$/);
    return room;
  });
  assert.equal(new Set(codes).size, 1000);
});

test('AC-002 E1-TC-11 vertical_access_denied and eight spectator slots', () => {
  const rooms = new Rooms(fakeClock());
  const { red, yellow, room } = pair(rooms);
  assert.equal(red.last('session').role, 'R');
  assert.equal(yellow.last('session').role, 'A');
  assert.equal(yellow.last('state').turn, 'R');
  for (let i = 0; i <= 8; i++) {
    const watcher = connect(rooms);
    watcher.send({ type: 'join', room, nick: 'Público' });
    if (i === 8) {
      assert.equal(watcher.last('error').code, 'room_full');
    } else {
      assert.equal(watcher.last('session').role, 'spectator');
      assert.equal(watcher.last('state').spectators, i + 1);
      watcher.send({ type: 'move', room, col: 0 });
      assert.equal(watcher.last('error').code, 'spectator_cannot_move');
    }
  }
  assert.equal(red.last('state').seq, 0);
});

test('AC-002 anonymous_denied and horizontal_access_denied', () => {
  const rooms = new Rooms(fakeClock());
  const { red, room } = pair(rooms);
  const other = pair(rooms);
  const stranger = connect(rooms);
  stranger.send({ type: 'move', room, col: 0 });
  other.red.send({ type: 'move', room, col: 0 });
  assert.equal(stranger.last('error').code, 'invalid_message');
  assert.equal(other.red.last('error').code, 'invalid_message');
  assert.equal(red.last('state').seq, 0);
});

for (const elapsed of [30_000, 61_000]) {
  test(`AC-008 E1-TC-${elapsed === 30_000 ? '09' : '10'} reconnects after ${elapsed}ms`, () => {
    const clock = fakeClock();
    const rooms = new Rooms(clock);
    const { red, yellow, room } = pair(rooms);
    red.send({ type: 'move', room, col: 3 });
    yellow.send({ type: 'move', room, col: 4 });
    red.send({ type: 'move', room, col: 3 });
    const before = red.last('state');
    assert.equal(before.seq, 3);
    const { token } = yellow.last('session');
    yellow.close();
    clock.advance(elapsed);
    const returning = connect(rooms);
    returning.send({ type: 'resume', token });
    if (elapsed === 30_000) {
      assert.deepEqual(returning.last('state'), before);
      assert.equal(returning.last('session').role, 'A');
      clock.advance(31_000);
      assert.deepEqual(red.last('state'), before);
    } else {
      assert.equal(red.last('state').status, 'forfeit');
      assert.equal(red.last('state').winner, 'R');
      assert.equal(red.last('state').seq, 3);
      assert.equal(returning.last('error').code, 'invalid_message');
    }
  });
}
