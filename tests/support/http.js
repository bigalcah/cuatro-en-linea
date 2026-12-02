import { once } from 'node:events';
import { createApp } from '../../src/server.ts';

export async function startApp(t, rooms) {
  const app = createApp(rooms);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => {
    app.closeAllConnections();
    return new Promise(resolve => app.close(resolve));
  });
  return `http://127.0.0.1:${app.address().port}`;
}
