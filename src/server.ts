import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { Rooms } from './rooms.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/cloud-transport.js', ['cloud-transport.js', 'text/javascript; charset=utf-8']],
] as const);

async function readMessage(request: IncomingMessage): Promise<string | null> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes <= 4096) chunks.push(chunk);
  }
  if (bytes > 4096) return null;
  return Buffer.concat(chunks).toString('utf8');
}

const loopback = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

export function createApp(rooms = new Rooms()) {
  const connections = new Map<string, ReturnType<Rooms['connect']>>();

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const host = request.headers.host;
    if (!host || !loopback.test(host) || (request.headers.origin && request.headers.origin !== `http://${host}`)) {
      response.writeHead(403).end();
      return;
    }
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.method === 'GET' && request.url === '/runtime.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end("export const profile = 'local';");
      return;
    }
    if (request.method === 'GET' && request.url === '/events') {
      const id = randomBytes(24).toString('base64url');
      const send = (event: unknown) => {
        if (!response.destroyed) {
          response.write(`data: ${JSON.stringify(event)}\n\n`);
          if (response.writableLength > 64 * 1024) response.destroy();
        }
      };
      const connection = rooms.connect(send);
      connections.set(id, connection);
      response.on('close', () => {
        connections.delete(id);
        rooms.disconnect(connection);
      });
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      send({ type: 'connection', connection: id });
      return;
    }
    if (request.method === 'POST' && request.url === '/messages') {
      const id = request.headers['x-game-connection'];
      const connection = typeof id === 'string' ? connections.get(id) : undefined;
      if (!connection) {
        response.writeHead(403).end();
        return;
      }
      const message = await readMessage(request);
      if (!response.destroyed) {
        rooms.receiveJson(connection, message);
        response.writeHead(204).end();
      }
      return;
    }
    const asset = request.method === 'GET' ? [...assets].find(([route]) => route === request.url)?.[1] : undefined;
    if (asset) {
      const [filename, contentType] = asset;
      const content = readFileSync(new URL(`../frontend/${filename}`, import.meta.url));
      response.writeHead(200, {
        'Content-Type': contentType,
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      }).end(content);
      return;
    }
    response.writeHead(404).end();
  }

  return createServer((request, response) => {
    handle(request, response).catch(error => {
      console.error(error);
      if (response.headersSent) response.destroy();
      else response.writeHead(500).end();
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env['PORT'] ?? '3000');
  const rooms = new Rooms(undefined, line => process.stdout.write(line + '\n'));
  createApp(rooms).listen(port, '127.0.0.1', () => console.error(`Cuatro en Línea: http://localhost:${port}`));
}
