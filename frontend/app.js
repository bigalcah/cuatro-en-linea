import { profile } from './runtime.js';
import { workersTransport } from './cloud-transport.js';

const $ = id => document.getElementById(id);
const lobby = $('lobby');
const board = $('board');
const colors = { R: 'Rojo', A: 'Amarillo', '.': 'Vacía' };
const classes = { R: 'red', A: 'yellow', '.': 'empty' };
const sessionKey = 'cuatro-en-linea-token';
const roomKey = 'cuatro-en-linea-room';
let connection = null;
let role = null;
let state = null;
let resuming = false;
let needsSnapshot = true;
let pendingMove = null;
let pendingRematch = null;
let activeDrop = null;
const drops = [];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const rematch = $('rematch');
const rematchStatus = $('rematch-status');

const columns = Array.from({ length: 7 }, (_, col) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'column';
  button.disabled = true;
  button.addEventListener('click', async () => {
    if (!state || button.disabled) return;
    const before = state;
    pendingMove = before;
    render();
    if (!await send({ type: 'move', room: before.room, col }) && pendingMove === before) {
      pendingMove = null;
      render();
    }
  });
  const cells = Array.from({ length: 6 }, () => {
    const cell = document.createElement('span');
    cell.setAttribute('aria-hidden', 'true');
    button.append(cell);
    return cell;
  });
  board.append(button);
  return { button, cells };
});

export function renderNick(element, nick) {
  element.textContent = nick;
}

function cancelDrops() {
  const animation = activeDrop;
  activeDrop = null;
  animation?.cancel();
  for (const cell of drops.splice(0)) cell.removeAttribute('data-drop-queued');
}

function startDrop() {
  const cell = drops.shift();
  if (!cell) return;
  cell.removeAttribute('data-drop-queued');
  const offset = board.getBoundingClientRect().top - cell.getBoundingClientRect().top;
  const animation = cell.animate([
    { transform: `translateY(${offset}px)` },
    { transform: 'translateY(0)' },
  ], { duration: 300, easing: 'cubic-bezier(.55, .05, .9, .75)' });
  activeDrop = animation;
  animation.onfinish = () => {
    if (activeDrop !== animation) return;
    activeDrop = null;
    startDrop();
    render();
  };
  animation.oncancel = () => {
    if (activeDrop !== animation) return;
    cancelDrops();
    render();
  };
}

function receiveState(next) {
  const sameGame = !needsSnapshot && state?.room === next.room && state.game === next.game;
  if (!needsSnapshot && state?.room === next.room && next.game < state.game) return;
  if (sameGame && next.seq < state.seq) return;
  if (!sameGame || next.seq > state.seq + 1) cancelDrops();
  if (sameGame && next.seq === state.seq + 1 && !reducedMotion.matches) {
    const row = state.board.findIndex((line, index) => line !== next.board[index]);
    if (row !== -1) {
      const col = [...state.board[row]].findIndex((piece, index) => piece !== next.board[row][index]);
      const cell = columns[col].cells[row];
      cell.setAttribute('data-drop-queued', '');
      drops.push(cell);
    }
  }
  if (!sameGame || next.seq > state.seq || next.status !== 'playing') pendingMove = null;
  state = next;
  needsSnapshot = false;
  pendingRematch = null;
  if (!activeDrop) startDrop();
  render();
}

function renderRematch() {
  const offer = state.rematch;
  const player = role === 'R' || role === 'A';
  let action = '';
  let status = '';
  if (offer && player) {
    if (offer.requester === role) status = 'Revancha solicitada. Esperando respuesta…';
    else if (offer.requester) action = 'accept';
    else if (state.status === 'draw' || role !== state.winner) action = 'request';
    else status = 'Esperando solicitud de revancha';
  }
  rematch.hidden = !action;
  rematch.disabled = !connection || needsSnapshot || Boolean(pendingRematch);
  rematch.dataset.action = action;
  rematch.textContent = action === 'accept' ? 'Aceptar revancha' : 'Pedir revancha';
  rematchStatus.hidden = !status;
  rematchStatus.textContent = status;
}

function render() {
  if (!state) return;
  $('room').textContent = state.room;
  $('spectators').textContent = state.spectators;
  const players = state.players.map(({ nick, color }) => {
    const item = document.createElement('li');
    const marker = document.createElement('span');
    marker.className = `marker ${classes[color]}`;
    marker.setAttribute('aria-hidden', 'true');
    const name = document.createElement('bdi');
    name.className = 'nick';
    renderNick(name, nick);
    const label = document.createElement('span');
    label.className = 'player-color';
    label.textContent = colors[color];
    item.append(marker, name, label);
    return item;
  });
  $('players').replaceChildren(...players);

  let status = `Turno de ${colors[state.turn] ?? ''}`;
  if (state.status === 'draw') status = 'Empate';
  if (state.status === 'win') status = `Victoria de ${colors[state.winner]}`;
  if (state.status === 'forfeit') status = `Victoria de ${colors[state.winner]} por abandono`;
  if (state.status === 'playing' && players.length < 2) status = 'Esperando al segundo jugador';
  $('status').textContent = status;
  renderRematch();
  board.dataset.seq = state.seq;
  const enabled = connection && !needsSnapshot && !pendingMove && !activeDrop &&
    players.length === 2 && state.turn === role && state.status === 'playing';
  for (const [col, { button, cells }] of columns.entries()) {
    button.disabled = !enabled || state.board[0][col] !== '.';
    const pieces = state.board.map(row => colors[row[col]]);
    button.setAttribute('aria-label', `Columna ${col + 1}: ${pieces.join(', ')}`);
    for (const [row, cell] of cells.entries()) {
      const piece = state.board[row][col];
      cell.className = `cell ${classes[piece]}`;
      cell.classList.toggle('winning', state.win_cells.some(([r, c]) => r === row && c === col));
    }
  }
}

rematch.addEventListener('click', async () => {
  if (!state || rematch.hidden || rematch.disabled) return;
  const request = { type: 'rematch', room: state.room, game: state.game, action: rematch.dataset.action };
  pendingRematch = request;
  renderRematch();
  if (!await send(request) && pendingRematch === request) {
    pendingRematch = null;
    renderRematch();
  }
});
$('leave').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  if (connection && state && !needsSnapshot && !await send({ type: 'leave', room: state.room })) {
    button.disabled = false;
    return;
  }
  sessionStorage.removeItem(sessionKey);
  sessionStorage.removeItem(roomKey);
  location.reload();
});

reducedMotion.addEventListener('change', () => {
  if (reducedMotion.matches) {
    cancelDrops();
    render();
  }
});

async function sendLocal(message) {
  try {
    const response = await fetch('/messages', {
      method: 'POST',
      headers: { 'X-Game-Connection': connection, 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) $('feedback').textContent = 'No se pudo enviar la acción.';
    return response.ok;
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof DOMException)) throw error;
    $('feedback').textContent = 'La conexión no está disponible.';
    return false;
  }
}

function setLobby(ready) {
  for (const button of lobby.querySelectorAll('button')) button.disabled = !ready;
}

function receive(message) {
  if (message.type === 'connection') {
    connection = message.connection;
    $('retry').hidden = true;
    const token = sessionStorage.getItem(sessionKey);
    resuming = Boolean(token);
    if (token) void send({ type: 'resume', token, room: sessionStorage.getItem(roomKey) });
    else {
      $('game').hidden = true;
      lobby.hidden = false;
      setLobby(true);
      $('feedback').textContent = '';
    }
  }
  if (message.type === 'session') {
    resuming = false;
    role = message.role;
    if (message.token) {
      sessionStorage.setItem(sessionKey, message.token);
      sessionStorage.setItem(roomKey, message.room);
    }
    lobby.hidden = true;
    $('game').hidden = false;
  }
  if (message.type === 'state') {
    $('feedback').textContent = '';
    receiveState(message);
  }
  if (message.type === 'error') {
    pendingMove = null;
    pendingRematch = null;
    render();
    if (resuming) {
      resuming = false;
      sessionStorage.removeItem(sessionKey);
      sessionStorage.removeItem(roomKey);
      $('game').hidden = true;
      lobby.hidden = false;
      setLobby(true);
    }
    $('feedback').textContent = message.message;
  }
}

function disconnected(exhausted = false) {
  connection = null;
  needsSnapshot = true;
  pendingMove = null;
  pendingRematch = null;
  cancelDrops();
  setLobby(false);
  render();
  $('retry').hidden = !exhausted;
  $('feedback').textContent = profile === 'workers'
    ? exhausted ? 'El servicio de partidas no está disponible.' : 'El servicio de partidas no responde. Reconectando…'
    : 'Reconectando…';
}

const transport = profile === 'workers' ? workersTransport(receive, disconnected, () => state?.game) : null;
const send = message => transport ? transport.send(message) : sendLocal(message);
if (transport) {
  $('retry').addEventListener('click', () => transport.retry());
  void transport.start();
} else {
  const events = new EventSource('/events');
  events.addEventListener('message', event => receive(JSON.parse(event.data)));
  events.addEventListener('error', () => disconnected());
}

lobby.addEventListener('submit', event => {
  event.preventDefault();
  if (!connection) return;
  const nick = $('nick').value;
  if (event.submitter?.value === 'join') {
    void send({ type: 'join', room: $('code').value.trim().toUpperCase(), nick });
  } else {
    void send({ type: 'create', nick });
  }
});

const toggle = document.querySelector('.theme-toggle');
toggle.addEventListener('click', () => {
  const current = document.documentElement.dataset.theme;
  const dark = current ? current !== 'dark' : !matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  toggle.setAttribute('aria-pressed', String(dark));
});
