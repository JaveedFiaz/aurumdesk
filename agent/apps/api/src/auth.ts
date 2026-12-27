import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Role, SessionUser } from '@agent/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { writeAudit } from './audit.js';
import type { Config } from './config.js';
import { transaction, type Db, type Queryable } from './db/index.js';
import { HttpError } from './errors.js';
import { hashPassword, verifyPassword } from './passwords.js';

export const COOKIE = 'agent_session';
const MAX_AGE_S = 7 * 24 * 3600;
const RANK: Record<Role, number> = { VIEWER: 0, TRADER: 1, OWNER: 2 };
const digest = (token: string) => createHash('sha256').update(token).digest();

declare module 'fastify' {
  interface FastifyRequest { user: SessionUser | null }
}

export class Auth {
  // Verified against when the user does not exist, so timing does not reveal usernames.
  private readonly decoy = hashPassword(randomBytes(16).toString('hex'));

  constructor(private readonly db: Db, private readonly config: Config) {}

  async needsSetup(): Promise<boolean> {
    const { rows } = await this.db.query('SELECT 1 FROM users LIMIT 1');
    return rows.length === 0;
  }

  /** Creates the owner. Works exactly once; the lock settles simultaneous attempts. */
  async setup(username: string, password: string, code = ''): Promise<{ user: SessionUser; token: string }> {
    if (this.config.SETUP_CODE && !timingSafeEqual(digest(code), digest(this.config.SETUP_CODE))) throw new HttpError(403, 'Open the complete setup link you were given. This address alone cannot create the account.');
    const hash = await hashPassword(password);
    return transaction(this.db, async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('aurumdesk-agent:setup'))");
      if ((await tx.query('SELECT 1 FROM users LIMIT 1')).rows.length) throw new HttpError(409, 'The owner account already exists. Sign in instead.');
      const { rows } = await tx.query<SessionUser>(
        "INSERT INTO users (username, password_hash, role) VALUES ($1,$2,'OWNER') RETURNING id, username, role", [username, hash]);
      const user = rows[0]!;
      await writeAudit(tx, { category: 'SECURITY', event: 'OWNER_CREATED', message: 'Owner account created', actorId: user.id });
      return { user, token: await this.open(tx, user.id) };
    });
  }

  /** A new name and password for the owner who forgot them. The code is only readable where the agent is hosted. Nothing else changes. */
  async reset(username: string, password: string, code: string): Promise<{ user: SessionUser; token: string }> {
    if (!this.config.RESET_CODE) throw new HttpError(403, 'Resetting is not set up. Add RESET_CODE where the agent is hosted.');
    if (!timingSafeEqual(digest(code), digest(this.config.RESET_CODE))) {
      await writeAudit(this.db, { level: 'WARN', category: 'SECURITY', event: 'RESET_FAILED', message: 'Someone tried to reset the sign-in with a wrong code' });
      throw new HttpError(403, 'This reset code is not right.');
    }
    const hash = await hashPassword(password);
    return transaction(this.db, async (tx) => {
      const { rows } = await tx.query<SessionUser>("SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1 FOR UPDATE"), id = rows[0]?.id;
      if (!id) throw new HttpError(409, 'There is no owner account yet.');
      if ((await tx.query('SELECT 1 FROM users WHERE lower(username) = lower($1) AND id <> $2', [username, id])).rows.length) throw new HttpError(409, 'Another account has this name.');
      const user = (await tx.query<SessionUser>('UPDATE users SET username = $2, password_hash = $3 WHERE id = $1 RETURNING id, username, role', [id, username, hash])).rows[0]!;
      // Every device has to sign in again.
      await tx.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      await writeAudit(tx, { level: 'WARN', category: 'SECURITY', event: 'SIGN_IN_RESET', message: 'The owner set a new name and password with the reset code', actorId: id });
      return { user, token: await this.open(tx, id) };
    });
  }

  async login(username: string, password: string): Promise<{ user: SessionUser; token: string }> {
    const { rows } = await this.db.query<SessionUser & { password_hash: string; disabled_at: Date | null }>(
      'SELECT id, username, role, password_hash, disabled_at FROM users WHERE lower(username) = lower($1)', [username]);
    const row = rows[0];
    const ok = await verifyPassword(password, row?.password_hash ?? (await this.decoy));
    if (!row || !ok || row.disabled_at) {
      // The typed username is not logged: people type passwords into that box.
      await writeAudit(this.db, { level: 'WARN', category: 'SECURITY', event: 'LOGIN_FAILED', message: row ? 'Failed sign-in for an existing user' : 'Failed sign-in for an unknown user', actorId: row?.id ?? null });
      throw new HttpError(401, 'Wrong username or password.');
    }
    return transaction(this.db, async (tx) => {
      await tx.query('DELETE FROM sessions WHERE expires_at < now()');
      await writeAudit(tx, { category: 'SECURITY', event: 'LOGIN', message: 'Signed in', actorId: row.id });
      return { user: { id: row.id, username: row.username, role: row.role }, token: await this.open(tx, row.id) };
    });
  }

  private async open(tx: Queryable, userId: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await tx.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))`, [digest(token), userId, MAX_AGE_S]);
    return token;
  }

  /** Sessions end after 12 idle hours or 7 days, whichever is first. */
  async resolve(token: string | undefined): Promise<SessionUser | null> {
    if (!token) return null;
    const hash = digest(token);
    const { rows } = await this.db.query<SessionUser & { stale: boolean }>(
      `SELECT u.id, u.username, u.role, s.last_seen_at < now() - interval '1 minute' AS stale
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND s.last_seen_at > now() - interval '12 hours' AND u.disabled_at IS NULL`, [hash]);
    const row = rows[0];
    if (!row) return null;
    if (row.stale) await this.db.query('UPDATE sessions SET last_seen_at = now() WHERE token_hash = $1', [hash]);
    return { id: row.id, username: row.username, role: row.role };
  }

  async logout(token: string | undefined): Promise<void> {
    if (token) await this.db.query('DELETE FROM sessions WHERE token_hash = $1', [digest(token)]);
  }

  setCookie(reply: FastifyReply, token: string): void {
    // The phone's address is https. The PC's own is not.
    const secure = this.config.COOKIE_SECURE || `https://${reply.request.headers.host}` === this.config.PHONE_URL;
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'strict', secure, maxAge: MAX_AGE_S });
  }
}

/** preHandler that requires a signed-in user of at least the given role. */
export const requireRole = (role: Role) => async (req: FastifyRequest) => {
  if (!req.user) throw new HttpError(401, 'Sign in to continue.');
  if (RANK[req.user.role] < RANK[role]) throw new HttpError(403, `This needs the ${role.toLowerCase()} role.`);
};
