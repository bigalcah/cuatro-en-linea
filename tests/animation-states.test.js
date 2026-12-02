import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { createGame, hashState, move } from '../src/game.ts';
import { startChrome } from './support/chrome.js';
import { startApp } from './support/http.js';

const sourceHook = `window.EventSource = class extends window.EventSource {
  constructor(url) {
    super(url);
    window.gameEvents = this;
  }
};`;
const activeDrops = 'document.getAnimations().filter(animation => animation.effect.target?.matches(".cell"))';
const readBoard = `Array.from({ length: 6 }, (_, row) =>
  Array.from(document.querySelectorAll('.column'), column => {
    const colors = column.children[row].classList;
    return colors.contains('red') ? 'R' : colors.contains('yellow') ? 'A' : '.';
  }).join(''))`;
const firstColumn = 'document.querySelector(".column")';

async function wait(page, expression) {
  const stop = performance.now() + 4000;
  while (performance.now() < stop) {
    if (await page.evaluate(expression)) return;
    await pause(20);
  }
  assert.fail(`Browser condition did not become true: ${expression}`);
}

async function openGame(t) {
  const origin = await startApp(t);
  const newPage = await startChrome(t);
  const page = await newPage(origin, sourceHook);
  const create = 'document.querySelector("button[value=create]")';
  await wait(page, `${create}?.disabled === false`);
  await page.evaluate(`document.querySelector('#nick').value = 'Ana'; ${create}.click();`);
  await wait(page, 'document.querySelector("#board").dataset.seq === "0"');
  const room = await page.evaluate('document.querySelector("#room").textContent');
  await page.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  return { page, room };
}

function deliver(message) {
  return `window.gameEvents.dispatchEvent(new MessageEvent('message', { data: ${JSON.stringify(JSON.stringify(message))} }))`;
}

function stream(room) {
  const players = [{ nick: 'Ana', color: 'R' }, { nick: 'Luis', color: 'A' }];
  let state = createGame();
  const snapshot = (game = 1) => ({ ...state, type: 'state', room, game, players, spectators: 0, rematch: null });
  return {
    snapshot,
    play(col) {
      const result = move(state, state.turn, col);
      assert.equal(result.ok, true);
      state = result.state;
      return snapshot();
    },
  };
}

async function assertSnapshot(page, state) {
  const shown = await page.evaluate(`({
    board: ${readBoard},
    seq: Number(document.querySelector('#board').dataset.seq),
    turn: document.querySelector('#status').textContent,
  })`);
  assert.deepEqual(shown.board, state.board);
  assert.equal(shown.seq, state.seq);
  assert.equal(shown.turn, `Turno de ${state.turn === 'R' ? 'Rojo' : 'Amarillo'}`);
  assert.equal(hashState({ ...state, board: shown.board, seq: shown.seq }), hashState(state));
}

test('AC-017 renders recovered snapshots, errors, duplicates and a new game without a drop', { timeout: 15000 }, async t => {
  const { page, room } = await openGame(t);
  const game = stream(room);
  game.play(3);
  game.play(4);
  const recovered = game.play(3);
  const assertNoDrop = async message => assert.equal(await page.evaluate(`${deliver(message)}; ${activeDrops}.length`), 0);
  await assertNoDrop(recovered);
  await assertSnapshot(page, recovered);
  await assertNoDrop(recovered);
  await assertNoDrop({ type: 'error', code: 'not_your_turn', message: 'Aún no es tu turno.' });
  assert.equal(await page.evaluate('document.querySelector("#feedback").textContent'), 'Aún no es tu turno.');
  await assertSnapshot(page, recovered);

  await page.evaluate('window.gameEvents.dispatchEvent(new Event("error"))');
  const resumed = game.play(4);
  await assertNoDrop(resumed);
  await assertSnapshot(page, resumed);
  const restarted = stream(room).snapshot(2);
  await assertNoDrop(restarted);
  await assertSnapshot(page, restarted);
});

test('AC-018 receives successive states during a falling piece and recovers after animation cancellation', { timeout: 15000 }, async t => {
  const { page, room } = await openGame(t);
  const game = stream(room);
  const first = game.play(3);
  const second = game.play(4);
  await page.evaluate(`${deliver(first)}; ${activeDrops}[0].pause();`);
  const posts = page.requests.filter(url => url.endsWith('/messages')).length;
  assert.equal(await page.evaluate(`${deliver(second)}; ${firstColumn}.disabled`), true);
  await page.evaluate(`${firstColumn}.click(); ${firstColumn}.click();`);
  assert.equal(page.requests.filter(url => url.endsWith('/messages')).length, posts);
  assert.equal(await page.evaluate(`${activeDrops}[0].effect.target.parentElement === document.querySelectorAll('.column')[3]`), true);
  await assertSnapshot(page, second);
  await page.evaluate(`${activeDrops}[0].cancel()`);
  await wait(page, `${activeDrops}.length === 0 && ${firstColumn}.disabled === false`);
  assert.equal(await page.evaluate(`getComputedStyle(document.querySelectorAll('.column')[4].lastChild).visibility`), 'visible');
  await assertSnapshot(page, second);
});

test('AC-019 stays aligned after resizing and removes movement with reduced motion', { timeout: 15000 }, async t => {
  const { page, room } = await openGame(t);
  const game = stream(room);
  const first = game.play(3);
  await page.evaluate(`${deliver(first)}; ${activeDrops}[0].pause()`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await page.evaluate(`${activeDrops}[0].finish()`);
  await wait(page, `${activeDrops}.length === 0`);
  const tops = await page.evaluate(`[3, 4].map(col => document.querySelectorAll('.column')[col].lastChild.getBoundingClientRect().top)`);
  assert.ok(Math.abs(tops[0] - tops[1]) < 0.5, `Row misaligned after resize: ${tops}`);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await wait(page, 'matchMedia("(prefers-reduced-motion: reduce)").matches');
  const second = game.play(4);
  assert.equal(await page.evaluate(`${deliver(second)}; ${activeDrops}.length`), 0);
  await assertSnapshot(page, second);
});
