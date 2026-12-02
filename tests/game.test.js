import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createGame, move, hashState } from '../src/game.ts';

const oracle = JSON.parse(readFileSync(new URL('./fixtures/e1_esperado.json', import.meta.url)));
const attempts = {
  'E1-TC-05': [['R', 3], ['R', 4]],
  'E1-TC-07': [['R', 7], ['R', -1], ['R', 'x']],
};
const errorCodes = {
  'E1-TC-05': ['not_your_turn'],
  'E1-TC-06': ['column_full'],
  'E1-TC-07': ['invalid_column', 'invalid_column', 'invalid_message'],
};

for (const [id, expected] of Object.entries(oracle).filter(([id]) => id.startsWith('E1-TC-'))) {
  const criteria = Number(id.slice(-2)) <= 4 ? 'AC-003 AC-005' : id.endsWith('08') ? 'AC-006' : 'AC-004';
  test(`${criteria} ${id} reproduces the official state`, () => {
    let state = createGame();
    const errors = [];
    for (const [color, col] of attempts[id] ?? expected.input_cols.map((col, i) => [i % 2 ? 'A' : 'R', col])) {
      const result = move(state, color, col);
      if (result.ok) state = result.state;
      else errors.push(result.code);
    }
    assert.deepEqual(errors, errorCodes[id] ?? []);
    assert.deepEqual(state, expected.estado_final);
    assert.equal(hashState(state), expected.sha256);
    if (state.status !== 'playing') assert.deepEqual(move(state, 'R', 0), { ok: false, code: 'game_over' });
  });
}
