import { createHash } from 'node:crypto';

export type Color = 'R' | 'A';
type Cell = readonly [row: number, col: number];
export type State = {
  readonly board: readonly string[];
  readonly seq: number;
  readonly win_cells: readonly Cell[];
} & (
  | { readonly status: 'playing'; readonly turn: Color; readonly winner: null }
  | { readonly status: 'win' | 'forfeit'; readonly turn: null; readonly winner: Color }
  | { readonly status: 'draw'; readonly turn: null; readonly winner: null }
);

type MoveError = 'invalid_message' | 'game_over' | 'not_your_turn' | 'invalid_column' | 'column_full';
type MoveResult = { readonly ok: true; readonly state: State } | { readonly ok: false; readonly code: MoveError };
const height = 6;
const width = 7;
const directions = [[0, 1], [1, 0], [1, 1], [1, -1]] as const;

export const opposite = (color: Color): Color => color === 'R' ? 'A' : 'R';

export function createGame(): State {
  return { board: Array.from({ length: height }, () => '.'.repeat(width)), seq: 0, status: 'playing', turn: 'R', winner: null, win_cells: [] };
}

function winningCells(board: readonly string[], row: number, col: number, color: Color): Cell[] {
  const cells = new Map<number, Cell>();
  for (const [dr, dc] of directions) {
    const line: Cell[] = [[row, col]];
    for (const step of [-1, 1]) {
      let r = row + step * dr;
      let c = col + step * dc;
      while (board[r]?.[c] === color) {
        line.push([r, c]);
        r += step * dr;
        c += step * dc;
      }
    }
    if (line.length >= 4) {
      for (const [r, c] of line) cells.set(r * width + c, [r, c]);
    }
  }
  return [...cells.entries()].sort(([a], [b]) => a - b).map(([, cell]) => cell);
}

export function move(state: State, color: Color, col: unknown): MoveResult {
  if (typeof col !== 'number' || !Number.isInteger(col)) return { ok: false, code: 'invalid_message' };
  if (state.status !== 'playing') return { ok: false, code: 'game_over' };
  if (color !== state.turn) return { ok: false, code: 'not_your_turn' };
  if (col < 0 || col >= width) return { ok: false, code: 'invalid_column' };
  const row = state.board.findLastIndex(line => line[col] === '.');
  if (row < 0) return { ok: false, code: 'column_full' };
  const board = state.board.map((line, i) => i === row ? line.slice(0, col) + color + line.slice(col + 1) : line);
  const seq = state.seq + 1;
  const win_cells = winningCells(board, row, col, color);
  if (win_cells.length) return { ok: true, state: { board, seq, status: 'win', turn: null, winner: color, win_cells } };
  if (seq === height * width) {
    return { ok: true, state: { board, seq, status: 'draw', turn: null, winner: null, win_cells } };
  }
  return { ok: true, state: { board, seq, status: 'playing', turn: opposite(color), winner: null, win_cells } };
}

export function hashState({ board, seq, status, turn, win_cells, winner }: State): string {
  const canonical = JSON.stringify({ board, seq, status, turn, win_cells, winner });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
