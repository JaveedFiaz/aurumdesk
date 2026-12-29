import type { FastifyInstance } from 'fastify';
import { COOKIE, requireRole, type Auth } from '../auth.js';
import type { Bus } from '../bus.js';

/** Server to browser only. The origin check in app.ts also covers this upgrade request. */
export function realtimeRoutes(app: FastifyInstance, bus: Bus, auth: Auth) {
  app.get('/api/ws', { websocket: true, preHandler: requireRole('VIEWER') }, (socket, req) => {
    const unsubscribe = bus.subscribe((event) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
    });
    let alive = true;
    socket.on('pong', () => { alive = true; });
    const timer = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
      // Ends the stream after sign-out or expiry. A database outage is not a sign-out.
      auth.resolve(req.cookies[COOKIE]).then((u) => { if (!u) socket.close(4401, 'Signed out'); }, () => {});
    }, 30_000);
    socket.on('error', () => socket.terminate());
    socket.on('close', () => { clearInterval(timer); unsubscribe(); });
  });
}
