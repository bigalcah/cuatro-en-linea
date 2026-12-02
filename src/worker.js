import { randomInt } from 'node:crypto';
import { roomCode, validNick } from './cloud-game.js';
export { DurableRoom } from './durable-room.js';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ23456789';
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function readNick(request) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let data = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 4096) {
      await reader.cancel();
      return null;
    }
    data += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(data + decoder.decode())?.nick;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const configured = (env.GAME_ORIGINS ?? '').split(',').map(origin => origin.trim());
    const origin = request.headers.get('Origin');
    const isAllowed = configured.includes(url.origin);
    if (!url.pathname.startsWith('/api/')) return json({ error: 'not_found' }, 404);
    if (!isAllowed) return json({ error: 'service_unavailable' }, 503);
    if (origin !== null && origin !== url.origin) return json({ error: 'origin_denied' }, 403);
    if (url.pathname === '/api/health' && request.method === 'GET') return json({ service: 'workers', version: env.GAME_REVISION ?? 'local' });
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const nick = await readNick(request);
      if (!validNick(nick)) return json({ error: 'nick_invalid' }, 400);
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = Array.from({ length: 6 }, () => alphabet.charAt(randomInt(alphabet.length))).join('');
        const result = await env.ROOMS.getByName(code).fetch('https://room.internal/reserve', {
          method: 'POST', body: JSON.stringify({ code, nick }),
        });
        if (result.status !== 409) return result;
      }
      return json({ error: 'service_unavailable' }, 503);
    }
    const match = /^\/api\/rooms\/([^/]+)(\/socket)?$/.exec(url.pathname);
    if (!match || !roomCode.test(match[1]) || request.method !== 'GET') return json({ error: 'not_found' }, 404);
    const stub = env.ROOMS.getByName(match[1]);
    if (!match[2]) return stub.fetch('https://room.internal/status');
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'expected_websocket' }, 426);
    if (origin !== url.origin) return json({ error: 'origin_denied' }, 403);
    return stub.fetch(new Request('https://room.internal/socket', request));
  },
};
