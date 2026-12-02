export type Request =
  | { readonly type: 'create'; readonly nick: string }
  | { readonly type: 'join'; readonly room: string; readonly nick: string }
  | { readonly type: 'move'; readonly room: string; readonly col: number }
  | { readonly type: 'rematch'; readonly room: string; readonly game: number; readonly action: 'request' | 'accept' }
  | { readonly type: 'leave'; readonly room: string }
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
  rate_limited: 'Enviaste demasiados mensajes. Intenta de nuevo en un segundo.',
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
    case 'rematch':
      return 'room' in value && typeof value.room === 'string' && 'game' in value &&
        typeof value.game === 'number' && Number.isSafeInteger(value.game) && value.game >= 1 &&
        'action' in value && (value.action === 'request' || value.action === 'accept')
        ? { type: 'rematch', room: value.room, game: value.game, action: value.action } : null;
    case 'leave':
      return 'room' in value && typeof value.room === 'string' ? { type: 'leave', room: value.room } : null;
    default:
      return null;
  }
}

export function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
