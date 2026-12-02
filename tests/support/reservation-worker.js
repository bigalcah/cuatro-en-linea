import worker, { DurableRoom } from '../../src/worker.js';

export { DurableRoom };

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/test-reservation') return worker.fetch(request, env);
    const input = await request.json();
    return env.ROOMS.getByName(input.code).fetch('https://room.internal/reserve', {
      method: 'POST', body: JSON.stringify(input),
    });
  },
};
