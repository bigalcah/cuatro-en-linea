export type Request =
  | { readonly type: 'create'; readonly nick: string }
  | { readonly type: 'join'; readonly room: string; readonly nick: string }
  | { readonly type: 'move'; readonly room: string; readonly col: number }
  | { readonly type: 'resume'; readonly token: string };

export const reasons = {
  invalid_message: 'El mensaje o la sesión no es válido.',
  nick_invalid: 'El apodo debe tener entre 1 y 16 caracteres.',
  room_full: 'La sala está llena.',
  spectator_cannot_move: 'Los espectadores no pueden jugar.',
  game_over: 'La partida ya terminó.',
  not_your_turn: 'Aún no es tu turno.',
  invalid_column: 'La columna está fuera del tablero.',
  column_full: 'La columna está llena.',
} as const;

export function parse(value: unknown): Request | null {
  if (!value || typeof value !== 'object' || !('type' in value)) return null;
  switch (value.type) {
    case 'create':
      return 'nick' in value && typeof value.nick === 'string' ? { type: 'create', nick: value.nick } : null;
    case 'join':
      return 'nick' in value && typeof value.nick === 'string' && 'room' in value && typeof value.room === 'string'
        ? { type: 'join', room: value.room, nick: value.nick } : null;
    case 'move':
      return 'room' in value && typeof value.room === 'string' && 'col' in value &&
        typeof value.col === 'number' && Number.isInteger(value.col)
        ? { type: 'move', room: value.room, col: value.col } : null;
    case 'resume':
      return 'token' in value && typeof value.token === 'string' ? { type: 'resume', token: value.token } : null;
    default:
      return null;
  }
}
