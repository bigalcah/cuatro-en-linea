const $ = id => document.getElementById(id);
const lobby = $('lobby');
const board = $('board');
const colors = { R: 'Rojo', A: 'Amarillo', '.': 'Vacía' };
const classes = { R: 'red', A: 'yellow', '.': 'empty' };
const sessionKey = 'cuatro-en-linea-token';
let connection = null;
let role = null;
let state = null;
let resuming = false;
const rematch = $('rematch');

const columns = Array.from({ length: 7 }, (_, col) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'column';
  button.disabled = true;
  button.addEventListener('click', () => {
    if (state) void send({ type: 'move', room: state.room, col });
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
  rematch.hidden = role === 'spectator' || state.status === 'playing' || state.status === 'forfeit';
  rematch.disabled = !connection;
  board.dataset.seq = state.seq;
  for (const [col, { button, cells }] of columns.entries()) {
    const enabled = connection && players.length === 2 && state.turn === role && state.status === 'playing';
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

rematch.addEventListener('click', () => {
  if (state && connection) {
    void send({ type: 'rematch', room: state.room });
    $('feedback').textContent = 'Revancha solicitada.';
  }
});
$('leave').addEventListener('click', () => {
  sessionStorage.removeItem(sessionKey);
  location.reload();
});

async function send(message) {
  try {
    const response = await fetch('/messages', {
      method: 'POST',
      headers: { 'X-Game-Connection': connection, 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) $('feedback').textContent = 'No se pudo enviar la acción.';
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof DOMException)) throw error;
    $('feedback').textContent = 'La conexión no está disponible.';
  }
}

function setLobby(ready) {
  for (const button of lobby.querySelectorAll('button')) button.disabled = !ready;
}

const events = new EventSource('/events');
events.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  if (message.type === 'connection') {
    connection = message.connection;
    const token = sessionStorage.getItem(sessionKey);
    resuming = Boolean(token);
    if (token) void send({ type: 'resume', token });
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
    if (message.token) sessionStorage.setItem(sessionKey, message.token);
    lobby.hidden = true;
    $('game').hidden = false;
  }
  if (message.type === 'state') {
    state = message;
    $('feedback').textContent = '';
    render();
  }
  if (message.type === 'error') {
    if (resuming) {
      resuming = false;
      sessionStorage.removeItem(sessionKey);
      $('game').hidden = true;
      lobby.hidden = false;
      setLobby(true);
    }
    $('feedback').textContent = message.message;
  }
});
events.addEventListener('error', () => {
  connection = null;
  setLobby(false);
  render();
  $('feedback').textContent = 'Reconectando…';
});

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
