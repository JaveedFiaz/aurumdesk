import { credentialsSchema } from '@agent/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COOKIE, type Auth } from '../auth.js';

const loginSchema = z.object({ username: z.string().trim().min(1).max(200), password: z.string().min(1).max(200) }).strict();

export function authRoutes(app: FastifyInstance, auth: Auth) {
  const limited = { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } };

  app.get('/api/auth/session', async (req) => ({ user: req.user, needsSetup: req.user ? false : await auth.needsSetup() }));

  app.post('/api/auth/setup', limited, async (req, reply) => {
    const { username, password, code } = credentialsSchema.extend({ code: z.string().max(200).optional() }).parse(req.body);
    const { user, token } = await auth.setup(username, password, code);
    auth.setCookie(reply, token);
    return { user };
  });

  app.post('/api/auth/reset', limited, async (req, reply) => {
    const { username, password, code } = credentialsSchema.extend({ code: z.string().trim().min(1).max(200) }).parse(req.body);
    const { user, token } = await auth.reset(username, password, code);
    auth.setCookie(reply, token);
    return { user };
  });

  app.post('/api/auth/login', limited, async (req, reply) => {
    const { username, password } = loginSchema.parse(req.body);
    const { user, token } = await auth.login(username, password);
    auth.setCookie(reply, token);
    return { user };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await auth.logout(req.cookies[COOKIE]);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });
}
