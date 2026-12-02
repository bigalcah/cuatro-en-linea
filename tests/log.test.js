import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const oracle = JSON.parse(readFileSync(new URL('./fixtures/e1_esperado.json', import.meta.url)));
const fixture = fileURLToPath(new URL('./oracle-run.js', import.meta.url));

function replay() {
  const stdout = execFileSync(process.execPath, [fixture], { encoding: 'utf8', timeout: 5000 });
  const cases = new Map();
  for (const row of stdout.trim().split('\n')) {
    const { caseId, line } = JSON.parse(row);
    const records = cases.get(caseId) ?? [];
    records.push(JSON.parse(line));
    cases.set(caseId, records);
  }
  return cases;
}

test('AC-011 AC-013 E1-TC-01..08 logs official states and hashes in two independent processes', () => {
  const runs = [replay(), replay()];
  const expectedCases = Object.keys(oracle).filter(key => key.startsWith('E1-TC-'));
  const final = runs.map(run => {
    assert.deepEqual([...run.keys()], expectedCases);
    return expectedCases.map(id => {
      const records = run.get(id);
      const expected = oracle[id];
      const first = records[0];
      assert.match(first.room, /^[A-Z2-9]{6}$/);
      assert.equal(first.game, 1);
      assert.equal(first.move, null);
      assert.equal(first.sha256, oracle.estado_inicial.sha256);
      const moves = records.slice(1);
      assert.equal(moves.length, expected.estado_final.seq);
      for (const [index, entry] of moves.entries()) {
        assert.equal(entry.room, first.room);
        assert.equal(entry.game, first.game);
        assert.equal(entry.state.seq, index + 1);
        assert.deepEqual(entry.move, { color: index % 2 ? 'A' : 'R', col: expected.input_cols?.[index] ?? 3 });
      }
      const { state, sha256 } = records.at(-1);
      assert.deepEqual(state, expected.estado_final);
      assert.equal(sha256, expected.sha256);
      return { state, sha256 };
    });
  });
  assert.deepEqual(final[0], final[1]);
});
