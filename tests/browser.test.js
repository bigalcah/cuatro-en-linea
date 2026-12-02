import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { startChrome } from './support/chrome.js';
import { startApp } from './support/http.js';

const oracle = JSON.parse(await readFile(new URL('./fixtures/e1_esperado.json', import.meta.url)));
const output = new URL('../artifacts/', import.meta.url);
const text = selector => `document.querySelector(${JSON.stringify(selector)}).textContent`;

async function wait(page, expression) {
  const stop = performance.now() + 4000;
  while (performance.now() < stop) {
    if (await page.evaluate(expression)) return;
    await pause(20);
  }
  assert.fail(`Browser condition did not become true: ${expression}`);
}

async function admit(page, mode, nick, room = '') {
  const button = `document.querySelector('button[value=${mode}]')`;
  await wait(page, `${button}?.disabled === false`);
  await page.evaluate(`
    document.querySelector('#nick').value = ${JSON.stringify(nick)};
    document.querySelector('#code').value = ${JSON.stringify(room)};
    ${button}.click();
  `);
  await wait(page, 'document.querySelector("#game")?.hidden === false');
}

test('AC-010 AC-012 AC-015 E1-TC-03 E1-TC-12-B/C plays and captures a local browser game', { timeout: 30000 }, async t => {
  const origin = await startApp(t);
  const newPage = await startChrome(t);
  const [red, yellow, viewer] = await Promise.all([newPage(origin), newPage(origin), newPage(origin)]);
  const nick = '<b>Ana</b>';
  await admit(red, 'create', nick);
  const room = await red.evaluate(text('#room'));
  await admit(yellow, 'join', 'Luis', room);
  await admit(viewer, 'join', 'Público', room);

  const { input_cols, estado_final } = oracle['E1-TC-03'];
  for (const [index, col] of input_cols.entries()) {
    const player = index % 2 ? yellow : red;
    const button = `document.querySelectorAll('.column')[${col}]`;
    await wait(player, `${button}?.disabled === false && document.querySelector('#board').dataset.seq === '${index}'`);
    await player.evaluate(`${button}.click()`);
  }
  await wait(viewer, `document.querySelector('#board').dataset.seq === '${input_cols.length}'`);
  const visible = await viewer.evaluate(`({
    cols: [...document.querySelectorAll('.column')].map(col => col.children.length),
    finish: ${text('#status')},
    players: [...document.querySelectorAll('#players li')].map(li => [li.querySelector('.nick').textContent, li.querySelector('.marker').className]),
    room: ${text('#room')},
    spectators: ${text('#spectators')},
    winning: [...document.querySelectorAll('.column')].flatMap((col, c) =>
      [...col.children].flatMap((cell, r) => cell.matches('.winning') ? [[r, c]] : []))
  })`);
  assert.deepEqual(visible.cols, Array(7).fill(6));
  assert.match(visible.finish, /Victoria.*Rojo/);
  assert.deepEqual(visible.players, [[nick, 'marker red'], ['Luis', 'marker yellow']]);
  assert.match(visible.room, /^[A-Z2-9]{6}$/);
  assert.equal(visible.room, room);
  assert.equal(visible.spectators, '1');
  assert.deepEqual(visible.winning.sort(([r], [s]) => r - s), estado_final.win_cells);
  assert.equal(await viewer.evaluate('document.querySelector(".nick").childElementCount'), 0);

  await mkdir(output, { recursive: true });
  for (const width of [390, 1440]) {
    await viewer.send('Emulation.setDeviceMetricsOverride', { width, height: width === 390 ? 844 : 960, deviceScaleFactor: 1, mobile: false });
    for (const theme of ['light', 'dark']) {
      await viewer.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      const [contentWidth, layoutWidth] = await viewer.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
      assert.equal(contentWidth, layoutWidth, `horizontal overflow at ${width}px in ${theme} mode`);
      const { data } = await viewer.send('Page.captureScreenshot', { captureBeyondViewport: true, format: 'png' });
      const name = `E1-TC-03-${width}-${theme}.png`;
      await writeFile(new URL(name, output), Buffer.from(data, 'base64'));
      t.diagnostic(`artifacts/${name}`);
    }
  }

  const payload = '<img src=x onerror=alert(1)>';
  const baseline = viewer.requests.length;
  const isolated = await viewer.evaluate(`(async () => {
    const { renderNick } = await import('/app.js');
    const fixture = document.createElement('bdi');
    document.body.append(fixture);
    renderNick(fixture, ${JSON.stringify(payload)});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const result = [fixture.textContent, fixture.childElementCount, fixture.querySelectorAll('img').length];
    fixture.remove();
    return result;
  })()`);
  assert.deepEqual(isolated, [payload, 0, 0]);
  assert.deepEqual(viewer.dialogs, []);
  assert.equal(viewer.requests.length, baseline);

  await red.evaluate('document.querySelector("#rematch").click()');
  await yellow.evaluate('document.querySelector("#rematch").click()');
  await wait(viewer, 'document.querySelector("#board").dataset.seq === "0"');
  assert.equal(await viewer.evaluate(text('#players .nick')), 'Luis');
  const requests = new Set([red, yellow, viewer].flatMap(page => page.requests));
  for (const endpoint of ['/', '/app.js', '/events', '/messages']) assert.ok(requests.has(origin + endpoint));
  const origins = new Set([...requests].map(url => new URL(url).origin));
  assert.deepEqual([...origins], [origin]);
  t.diagnostic(`origins=${[...origins]} requests=${requests.size}`);
});
