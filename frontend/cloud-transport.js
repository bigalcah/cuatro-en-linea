const attemptsLimit = 5;
const timeoutMs = 5000;
const messages = {
  nick_invalid: 'El apodo debe tener entre 1 y 16 caracteres.',
  room_not_found: 'No se encontró la sala.',
};

export function workersTransport(receive, disconnected, gameNumber) {
  let socket = null;
  let attempts = 0;
  let retryTimer = null;
  let pendingLeave = null;
  let opening = false;

  function later() {
    if (retryTimer !== null) return;
    const exhausted = attempts >= attemptsLimit;
    disconnected(exhausted);
    if (!exhausted) {
      const delay = 250 * (2 ** attempts++);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void start();
      }, delay);
    }
  }

  async function start() {
    try {
      const response = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok || (await response.json()).service !== 'workers') return later();
      receive({ type: 'connection', connection: 'workers' });
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof DOMException || error instanceof SyntaxError)) throw error;
      later();
    }
  }

  async function attach(message) {
    const url = new URL(`/api/rooms/${encodeURIComponent(message.room)}/socket`, location.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    socket?.close();
    const connection = new WebSocket(url);
    socket = connection;
    const timer = setTimeout(() => connection.close(), timeoutMs);
    return new Promise(resolve => {
      connection.addEventListener('open', () => {
        if (socket !== connection) return resolve(false);
        connection.send(JSON.stringify(message));
        resolve(true);
      });
      connection.addEventListener('message', event => {
        if (socket !== connection) return;
        const update = JSON.parse(event.data);
        if (update.type === 'session' || update.type === 'error') clearTimeout(timer);
        if (update.type === 'session') attempts = 0;
        if (update.type === 'left') {
          socket = null;
          pendingLeave?.(true);
          return;
        }
        receive(update);
      });
      connection.addEventListener('close', () => {
        clearTimeout(timer);
        resolve(false);
        if (socket !== connection) return;
        socket = null;
        pendingLeave?.(false);
        later();
      });
    });
  }

  async function enter(message) {
    if (opening) return false;
    opening = true;
    try {
      if (message.type === 'resume') return await attach(message);
      const create = message.type === 'create';
      const path = create ? '/api/rooms' : `/api/rooms/${encodeURIComponent(message.room)}`;
      const response = await fetch(path, {
        method: create ? 'POST' : 'GET',
        headers: create ? { 'Content-Type': 'application/json' } : undefined,
        body: create ? JSON.stringify({ nick: message.nick }) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data = await response.json();
      if (!response.ok) {
        if (messages[data.error]) receive({ type: 'error', message: messages[data.error] });
        else later();
        return false;
      }
      return await attach(create
        ? { type: 'resume', room: data.room, token: data.token }
        : message);
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof DOMException || error instanceof SyntaxError)) throw error;
      later();
      return false;
    } finally {
      opening = false;
    }
  }

  return {
    start,
    retry() {
      attempts = 0;
      void start();
    },
    async send(message) {
      if (['create', 'join', 'resume'].includes(message.type)) return enter(message);
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({ ...message, game: message.game ?? gameNumber(), actionId: crypto.randomUUID() }));
      if (message.type !== 'leave') return true;
      return new Promise(resolve => {
        const timer = setTimeout(() => pendingLeave?.(false), timeoutMs);
        pendingLeave = accepted => {
          pendingLeave = null;
          clearTimeout(timer);
          resolve(accepted);
        };
      });
    },
  };
}
