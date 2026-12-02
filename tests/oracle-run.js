import { readFileSync } from 'node:fs';
import { Rooms } from '../src/rooms.ts';

const oracle = JSON.parse(readFileSync(new URL('./fixtures/e1_esperado.json', import.meta.url), 'utf8'));
let room;
let now = 0;
let caseId;
const rooms = new Rooms({
  now: () => now,
  schedule: () => { throw new Error('Oracle replay does not disconnect clients'); },
}, line => console.log(JSON.stringify({ caseId, line })));

const attempts = {
  'E1-TC-05': [['R', 3], ['R', 4]],
  'E1-TC-07': [['R', 7], ['R', -1], ['R', 'x']],
};
for (const [id, expected] of Object.entries(oracle).filter(([key]) => key.startsWith('E1-TC-'))) {
  caseId = id;
  const red = rooms.connect(event => {
    if (event.type === 'session') room = event.room;
  });
  const yellow = rooms.connect(() => {});
  rooms.receive(red, { type: 'create', nick: 'Ana' });
  rooms.receive(yellow, { type: 'join', room, nick: 'Luis' });
  for (const [color, col] of attempts[id] ?? expected.input_cols.map((col, i) => [i % 2 ? 'A' : 'R', col])) {
    now += 200;
    rooms.receive(color === 'R' ? red : yellow, { type: 'move', room, col });
  }
}
