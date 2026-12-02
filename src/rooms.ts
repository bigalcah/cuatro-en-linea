import { randomBytes, randomInt } from 'node:crypto';
import { createGame, hashState, move, opposite } from './game.ts';
import { parse, parseJson, reasons } from './protocol.ts';
import type { Color, State } from './game.ts';
import type { Request } from './protocol.ts';

type ErrorCode = keyof typeof reasons;
type Role = Color | 'spectator';
type PlayerView = { readonly nick: string; readonly color: Color };
type Event =
  | { readonly type: 'error'; readonly code: ErrorCode; readonly message: string }
  | { readonly type: 'session'; readonly room: string; readonly role: Role; readonly token: string | null }
  | (State & {
    readonly type: 'state';
    readonly room: string;
    readonly game: number;
    readonly players: readonly PlayerView[];
    readonly spectators: number;
    readonly rematch: { readonly requester: Color | null } | null;
  });

type Connection = {
  readonly send: (event: Event) => void;
  readonly recentMessages: number[];
  member: Member | null;
  closed: boolean;
};
type Reservation = { readonly deadline: number; readonly cancel: () => void };
type Player = {
  readonly nick: string;
  role: Color;
  readonly room: Room;
  readonly token: string;
  connection: Connection | null;
  reservation: Reservation | null;
};
type Spectator = { readonly role: 'spectator'; readonly room: Room };
type Member = Player | Spectator;
type Room = {
  readonly code: string;
  readonly seats: Partial<Record<Color, Player>>;
  readonly spectators: Set<Connection>;
  rematchRequester: Player | null;
  game: number;
  state: State;
};
type PlayedMove = { readonly color: Color; readonly col: number };
type Clock = {
  readonly now: () => number;
  readonly schedule: (delay: number, callback: () => void) => () => void;
};

const realClock: Clock = {
  now: () => performance.now(),
  schedule(delay, callback) {
    const timer = setTimeout(callback, delay);
    timer.unref();
    return () => clearTimeout(timer);
  },
};
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ23456789';
const reconnectWindowMs = 60_000;
const colors = ['R', 'A'] as const;

function availablePlayer(player: Player | undefined): player is Player {
  return Boolean(player && (player.connection || player.reservation));
}

export class Rooms {
  readonly clock: Clock;
  private readonly writeLog: (jsonl: string) => void;
  private readonly rooms = new Map<string, Room>();
  private readonly tokens = new Map<string, Player>();

  constructor(clock: Clock = realClock, writeLog: (jsonl: string) => void = () => {}) {
    this.clock = clock;
    this.writeLog = writeLog;
  }

  connect(send: Connection['send']): Connection {
    return { send, member: null, closed: false, recentMessages: [] };
  }

  receive(connection: Connection, raw: unknown): void {
    this.dispatch(connection, () => raw);
  }

  receiveJson(connection: Connection, text: string | null): void {
    this.dispatch(connection, () => parseJson(text));
  }

  private dispatch(connection: Connection, decode: () => unknown): void {
    if (connection.closed) return;
    const now = this.clock.now();
    const { recentMessages } = connection;
    while (recentMessages[0] !== undefined && recentMessages[0] <= now - 1000) recentMessages.shift();
    if (recentMessages.length >= 10) return this.fail(connection, 'rate_limited');
    recentMessages.push(now);
    const request = parse(decode());
    if (!request) return this.fail(connection, 'invalid_message');
    switch (request.type) {
      case 'create':
      case 'join':
        return this.admit(connection, request);
      case 'move':
        return this.play(connection, request);
      case 'resume':
        return this.resume(connection, request.token);
      case 'rematch':
        return this.rematch(connection, request);
      case 'leave':
        return this.leave(connection, request.room);
    }
  }

  disconnect(connection: Connection): void {
    if (connection.closed) return;
    connection.closed = true;
    const { member } = connection;
    if (!member) return;
    const { room } = member;
    if (member.role === 'spectator') {
      room.spectators.delete(connection);
      this.broadcast(room);
      this.collect(room);
      return;
    }
    member.connection = null;
    const deadline = this.clock.now() + reconnectWindowMs;
    this.reserveUntil(member, deadline);
  }

  private admit(connection: Connection, request: Extract<Request, { type: 'create' | 'join' }>): void {
    if (connection.member) return this.fail(connection, 'invalid_message');
    const length = [...request.nick].length;
    if (length < 1 || length > 16) return this.fail(connection, 'nick_invalid');
    const room = request.type === 'create' ? this.createRoom() : this.activeRoom(request.room);
    if (!room) return this.fail(connection, 'invalid_message');

    const role = colors.find(color => !room.seats[color]);
    if (role) {
      const token = randomBytes(24).toString('base64url');
      const player: Player = { nick: request.nick, role, room, token, connection, reservation: null };
      room.seats[role] = player;
      this.tokens.set(token, player);
      this.attach(connection, player);
    } else {
      if (room.spectators.size >= 8) return this.fail(connection, 'room_full');
      room.spectators.add(connection);
      this.attach(connection, { role: 'spectator', room });
    }
    this.broadcast(room);
  }

  private createRoom(): Room {
    let code: string;
    do {
      code = Array.from({ length: 6 }, () => alphabet.charAt(randomInt(alphabet.length))).join('');
    } while (this.rooms.has(code));
    const room: Room = { code, seats: {}, spectators: new Set(), rematchRequester: null, game: 1, state: createGame() };
    this.rooms.set(code, room);
    this.record(room);
    return room;
  }

  private attach(connection: Connection, member: Member): void {
    connection.member = member;
    connection.send({
      type: 'session', room: member.room.code, role: member.role,
      token: member.role === 'spectator' ? null : member.token,
    });
  }

  private resume(connection: Connection, token: string): void {
    const player = this.tokens.get(token);
    if (connection.member || !player) return this.fail(connection, 'invalid_message');
    this.settleExpired(player.room);
    if (!player.reservation) return this.fail(connection, 'invalid_message');
    player.reservation.cancel();
    player.reservation = null;
    player.connection = connection;
    this.attach(connection, player);
    connection.send(this.snapshot(player.room));
  }

  private activeRoom(code: string): Room | undefined {
    const room = this.rooms.get(code);
    if (room) this.settleExpired(room);
    return this.rooms.get(code);
  }

  private reserveUntil(player: Player, deadline: number): void {
    const delay = Math.max(1, Math.ceil(deadline - this.clock.now()));
    const cancel = this.clock.schedule(delay, () => {
      if (player.reservation?.deadline !== deadline) return;
      if (this.clock.now() < deadline) this.reserveUntil(player, deadline);
      else this.settleExpired(player.room);
    });
    player.reservation = { deadline, cancel };
  }

  private settleExpired(room: Room): void {
    const now = this.clock.now();
    const expired = colors.flatMap(color => {
      const player = room.seats[color];
      const reservation = player?.reservation;
      return player && reservation && reservation.deadline <= now ? [{ player, deadline: reservation.deadline }] : [];
    });
    expired.sort((a, b) => a.deadline - b.deadline);
    for (const { player } of expired) this.expire(player);
  }

  private expire(player: Player): void {
    if (!player.reservation) return;
    this.removePlayer(player);
  }

  private leave(connection: Connection, code: string): void {
    const { member } = connection;
    if (!member || member.room.code !== code) return this.fail(connection, 'invalid_message');
    this.settleExpired(member.room);
    connection.member = null;
    if (member.role === 'spectator') {
      member.room.spectators.delete(connection);
      this.broadcast(member.room);
      this.collect(member.room);
    } else {
      member.connection = null;
      this.removePlayer(member);
    }
  }

  private removePlayer(player: Player): void {
    player.reservation?.cancel();
    player.reservation = null;
    this.tokens.delete(player.token);
    const { room } = player;
    room.rematchRequester = null;
    const winner = opposite(player.role);
    if (room.state.status === 'playing' && room.seats[winner]) {
      room.state = { ...room.state, status: 'forfeit', winner, turn: null, win_cells: [] };
      this.record(room);
    } else if (room.state.status === 'playing') {
      delete room.seats[player.role];
    }
    this.broadcast(room);
    this.collect(room);
  }

  private collect(room: Room): void {
    const occupied = Object.values(room.seats).some(player => player.connection || player.reservation);
    if (!occupied && room.spectators.size === 0) this.rooms.delete(room.code);
  }

  private play(connection: Connection, request: Extract<Request, { type: 'move' }>): void {
    const { member } = connection;
    if (!member || member.room.code !== request.room) return this.fail(connection, 'invalid_message');
    if (member.role === 'spectator') return this.fail(connection, 'spectator_cannot_move');
    const { room } = member;
    this.settleExpired(room);
    if (!room.seats.A || !room.seats.R) return this.fail(connection, 'invalid_message');
    const result = move(room.state, member.role, request.col);
    if (!result.ok) return this.fail(connection, result.code);
    room.state = result.state;
    this.record(room, { color: member.role, col: request.col });
    this.broadcast(room);
  }

  private rematch(connection: Connection, request: Extract<Request, { type: 'rematch' }>): void {
    const { member } = connection;
    if (!member || member.role === 'spectator' || member.room.code !== request.room) {
      return this.fail(connection, 'invalid_message');
    }
    const { room } = member;
    this.settleExpired(room);
    const red = room.seats.R;
    const yellow = room.seats.A;
    const { status, winner } = room.state;
    if (!availablePlayer(red) || !availablePlayer(yellow) || room.game !== request.game ||
      (status !== 'win' && status !== 'draw')) {
      return this.fail(connection, 'invalid_message');
    }
    const requester = room.rematchRequester;
    if (request.action === 'request') {
      if (status === 'win' && member.role === winner) return this.fail(connection, 'invalid_message');
      if (requester === member) return;
      if (!requester) {
        room.rematchRequester = member;
        this.broadcast(room);
        return;
      }
    } else if (!requester || requester === member) {
      return this.fail(connection, 'invalid_message');
    }
    room.rematchRequester = null;
    room.seats.R = yellow;
    room.seats.A = red;
    yellow.role = 'R';
    red.role = 'A';
    room.state = createGame();
    room.game++;
    this.record(room);
    if (yellow.connection) this.attach(yellow.connection, yellow);
    if (red.connection) this.attach(red.connection, red);
    this.broadcast(room);
  }

  private record(room: Room, move: PlayedMove | null = null): void {
    const { state, game, code } = room;
    const sha256 = hashState(state);
    this.writeLog(JSON.stringify({ room: code, game, move, state, sha256 }));
  }

  private fail(connection: Connection, code: ErrorCode): void {
    connection.send({ type: 'error', code, message: reasons[code] });
  }

  private snapshot(room: Room): Event {
    const players: PlayerView[] = [];
    for (const color of colors) {
      const player = room.seats[color];
      if (player) players.push({ color, nick: player.nick });
    }
    const rematch = (room.state.status === 'win' || room.state.status === 'draw') &&
      availablePlayer(room.seats.R) && availablePlayer(room.seats.A)
      ? { requester: room.rematchRequester?.role ?? null } : null;
    return { type: 'state', room: room.code, game: room.game, ...room.state, players, spectators: room.spectators.size, rematch };
  }

  private broadcast(room: Room): void {
    const state = this.snapshot(room);
    for (const player of Object.values(room.seats)) player.connection?.send(state);
    for (const spectator of room.spectators) spectator.send(state);
  }
}
