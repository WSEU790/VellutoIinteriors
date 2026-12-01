import type pg from 'pg';
import {
  checkPassword,
  permissionsFor,
  type CreateUserResponse,
  type Permission,
  type Role,
  type SessionResponse,
  type SessionUser,
  type SetupLink,
  type SetupPurpose,
  type SetupTokenInfo,
  type UserStatus,
  type UserSummary,
} from '@velluto/shared';
import { withTransaction, type Queryable } from '../db/transaction.js';
import { HttpError } from '../middleware/errors.js';
import { recordAudit, listAuditEvents, type AuditActor } from './audit.js';
import { hashPassword, needsRehash, verifyPassword, type ScryptParams } from './password.js';
import { deleteSession, deleteUserSessions, findActiveSession, insertSession, purgeExpiredSessions, touchSession } from './sessions.js';
import { findUsableToken, markTokenUsed, purgeStaleTokens, replaceSetupToken } from './setupTokens.js';
import { SECRET_TOKEN_FORMAT, hashToken, newSecretToken } from './tokens.js';
import {
  findUserByEmail,
  findUserById,
  insertUser,
  isLocked,
  listUsers,
  lockActiveOwnerIds,
  recordFailedLogin,
  recordSuccessfulLogin,
  setPassword,
  toSummary,
  updateUser,
  type UserRecord,
} from './users.js';

export interface IdentityOptions {
  sessionIdleHours: number;
  sessionMaxDays: number;
  passwordParams: ScryptParams;
  maxFailedLogins?: number;
  lockMinutes?: number;
  inviteTtlHours?: number;
  resetTtlHours?: number;
  /** The business time zone, sent with the session so the dashboard's "today" matches the server's. */
  timeZone?: string;
}

/** Where a request came from, for sessions and the audit log. */
export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

/** The signed-in user, attached to the request as `req.auth`. */
export interface AuthContext {
  user: SessionUser;
  sessionId: string;
  expiresAt: Date;
  permissions: Permission[];
}

export interface SessionGrant {
  /** The secret for the cookie. Never stored or logged. */
  token: string;
  response: SessionResponse;
}

export const LOGIN_FAILED = 'Email or password is incorrect.';
export const INVALID_LINK = 'This link is invalid or has expired. Ask an owner or administrator for a new one.';
const ONLY_OWNER = 'Only an owner can change owner accounts or make someone an owner.';
/** Update `last_seen_at` at most this often, to avoid a write on every request. */
const TOUCH_INTERVAL_MS = 5 * 60_000;

const isUniqueViolation = (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';
const actorOf = (auth: AuthContext): AuditActor => ({ id: auth.user.id, email: auth.user.email });
const sessionUser = (u: Pick<UserRecord, 'id' | 'email' | 'fullName' | 'role'>): SessionUser => ({
  id: u.id,
  email: u.email,
  fullName: u.fullName,
  role: u.role,
});

/**
 * Identity and access rules: sign-in, sessions, setup links and user
 * management. Every state change is audited in the same transaction.
 * See docs/IDENTITY_ACCESS.md.
 */
export class IdentityService {
  readonly options: Required<IdentityOptions>;
  private decoyHash: Promise<string> | undefined;

  constructor(
    private readonly pool: pg.Pool,
    options: IdentityOptions,
  ) {
    this.options = { maxFailedLogins: 5, lockMinutes: 15, inviteTtlHours: 72, resetTtlHours: 24, timeZone: 'America/New_York', ...options };
  }

  /** A hash to verify against when there is no real one, so failures take the same time. */
  private decoy(): Promise<string> {
    this.decoyHash ??= hashPassword('decoy password for constant-time sign-in failures', this.options.passwordParams);
    return this.decoyHash;
  }

  sessionResponse(ctx: { user: SessionUser; expiresAt: Date }): SessionResponse {
    return { user: ctx.user, permissions: permissionsFor(ctx.user.role), expiresAt: ctx.expiresAt.toISOString(), timeZone: this.options.timeZone };
  }

  private async startSession(db: Queryable, user: SessionUser, meta: RequestMeta): Promise<SessionGrant> {
    const token = newSecretToken();
    const session = await insertSession(db, {
      tokenHash: hashToken(token),
      userId: user.id,
      idleHours: this.options.sessionIdleHours,
      maxDays: this.options.sessionMaxDays,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return { token, response: this.sessionResponse({ user, expiresAt: session.absoluteExpiresAt }) };
  }

  // ---------------------------------------------------------------------------
  // Sign-in and sessions
  // ---------------------------------------------------------------------------

  async login(email: string, password: string, meta: RequestMeta, previousToken?: string): Promise<SessionGrant> {
    const user = await findUserByEmail(this.pool, email);
    const fail = async (reason: string, target?: UserRecord) => {
      await recordAudit(this.pool, {
        action: 'auth.login.failed',
        actor: null,
        targetType: target ? 'user' : undefined,
        targetId: target?.id,
        ...meta,
        details: { reason },
      });
      return new HttpError(401, LOGIN_FAILED);
    };

    if (!user || !user.passwordHash || user.status !== 'active') {
      await verifyPassword(password, await this.decoy());
      const reason = !user ? 'unknown_email' : user.status === 'disabled' ? 'account_disabled' : 'account_not_set_up';
      throw await fail(reason, user ?? undefined);
    }
    if (isLocked(user)) {
      await verifyPassword(password, user.passwordHash);
      throw await fail('account_locked', user);
    }
    if (!(await verifyPassword(password, user.passwordHash))) {
      const { lockedNow } = await recordFailedLogin(this.pool, user.id, this.options.maxFailedLogins, this.options.lockMinutes);
      if (lockedNow) {
        await recordAudit(this.pool, {
          action: 'auth.login.locked',
          actor: null,
          targetType: 'user',
          targetId: user.id,
          ...meta,
          details: { minutes: this.options.lockMinutes },
        });
      }
      throw await fail('wrong_password', user);
    }

    const upgraded = needsRehash(user.passwordHash, this.options.passwordParams) ? await hashPassword(password, this.options.passwordParams) : undefined;
    return withTransaction(this.pool, async (db) => {
      await recordSuccessfulLogin(db, user.id, upgraded);
      // Session rotation: whatever session this browser had before ends now.
      if (previousToken && SECRET_TOKEN_FORMAT.test(previousToken)) await deleteSession(db, hashToken(previousToken));
      const grant = await this.startSession(db, sessionUser(user), meta);
      await recordAudit(db, { action: 'auth.login.succeeded', actor: { id: user.id, email: user.email }, targetType: 'user', targetId: user.id, ...meta });
      return grant;
    });
  }

  /** Resolves a cookie token to the signed-in user, or null. */
  async authenticate(token: string | undefined): Promise<AuthContext | null> {
    if (!token || !SECRET_TOKEN_FORMAT.test(token)) return null;
    const found = await findActiveSession(this.pool, hashToken(token));
    if (!found) return null;
    if (Date.now() - found.session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await touchSession(this.pool, found.session.id, this.options.sessionIdleHours);
    }
    return {
      user: found.user,
      sessionId: found.session.id,
      expiresAt: found.session.absoluteExpiresAt,
      permissions: permissionsFor(found.user.role),
    };
  }

  async logout(auth: AuthContext, meta: RequestMeta): Promise<void> {
    await withTransaction(this.pool, async (db) => {
      await deleteSession(db, auth.sessionId);
      await recordAudit(db, { action: 'auth.logout', actor: actorOf(auth), targetType: 'user', targetId: auth.user.id, ...meta });
    });
  }

  async changePassword(auth: AuthContext, currentPassword: string, newPassword: string, meta: RequestMeta): Promise<{ otherSessionsEnded: number }> {
    const user = await findUserById(this.pool, auth.user.id);
    if (!user?.passwordHash || !(await verifyPassword(currentPassword, user.passwordHash))) {
      const msg = 'Your current password is incorrect.';
      throw new HttpError(422, msg, { currentPassword: msg });
    }
    const problem = checkPassword(newPassword, { email: user.email, fullName: user.fullName });
    if (problem) throw new HttpError(422, problem, { newPassword: problem });
    if (await verifyPassword(newPassword, user.passwordHash)) {
      const msg = 'Choose a password different from your current one.';
      throw new HttpError(422, msg, { newPassword: msg });
    }
    const hash = await hashPassword(newPassword, this.options.passwordParams);
    return withTransaction(this.pool, async (db) => {
      await setPassword(db, user.id, hash);
      const ended = await deleteUserSessions(db, user.id, auth.sessionId);
      await recordAudit(db, {
        action: 'account.password_changed',
        actor: actorOf(auth),
        targetType: 'user',
        targetId: user.id,
        ...meta,
        details: { otherSessionsEnded: ended },
      });
      return { otherSessionsEnded: ended };
    });
  }

  async revokeOtherSessions(auth: AuthContext, meta: RequestMeta): Promise<{ sessionsEnded: number }> {
    return withTransaction(this.pool, async (db) => {
      const ended = await deleteUserSessions(db, auth.user.id, auth.sessionId);
      await recordAudit(db, {
        action: 'account.sessions_revoked',
        actor: actorOf(auth),
        targetType: 'user',
        targetId: auth.user.id,
        ...meta,
        details: { sessionsEnded: ended },
      });
      return { sessionsEnded: ended };
    });
  }

  // ---------------------------------------------------------------------------
  // Setup links (invites and password resets)
  // ---------------------------------------------------------------------------

  private async issueSetupLink(db: Queryable, user: UserRecord, createdBy: string | null): Promise<SetupLink> {
    const purpose: SetupPurpose = user.passwordHash ? 'password_reset' : 'invite';
    const token = newSecretToken();
    const { expiresAt } = await replaceSetupToken(db, {
      userId: user.id,
      purpose,
      tokenHash: hashToken(token),
      ttlHours: purpose === 'invite' ? this.options.inviteTtlHours : this.options.resetTtlHours,
      createdBy,
    });
    return { purpose, token, expiresAt: expiresAt.toISOString() };
  }

  async inspectSetupToken(token: string): Promise<SetupTokenInfo> {
    const found = SECRET_TOKEN_FORMAT.test(token) ? await findUsableToken(this.pool, hashToken(token)) : null;
    if (!found) throw new HttpError(404, INVALID_LINK);
    return { purpose: found.purpose, email: found.email, fullName: found.fullName, expiresAt: found.expiresAt.toISOString() };
  }

  /** Sets the password from a setup link, ends any other sessions, and signs the person in. */
  async completeSetup(token: string, password: string, meta: RequestMeta): Promise<SessionGrant> {
    const info = await this.inspectSetupToken(token);
    const problem = checkPassword(password, { email: info.email, fullName: info.fullName });
    if (problem) throw new HttpError(422, problem, { password: problem });
    const hash = await hashPassword(password, this.options.passwordParams);

    return withTransaction(this.pool, async (db) => {
      // Re-check under a row lock: the link may have been used meanwhile.
      const t = await findUsableToken(db, hashToken(token), { forUpdate: true });
      if (!t) throw new HttpError(404, INVALID_LINK);
      const user = await setPassword(db, t.userId, hash);
      await markTokenUsed(db, t.id);
      const ended = await deleteUserSessions(db, user.id);
      await recordAudit(db, {
        action: 'auth.setup_completed',
        actor: { id: user.id, email: user.email },
        targetType: 'user',
        targetId: user.id,
        ...meta,
        details: { purpose: t.purpose, sessionsEnded: ended },
      });
      return this.startSession(db, sessionUser(user), meta);
    });
  }

  // ---------------------------------------------------------------------------
  // User management
  // ---------------------------------------------------------------------------

  private assertCanManage(actor: AuthContext, target: Pick<UserRecord, 'role'>, newRole?: Role) {
    if (actor.user.role !== 'owner' && (target.role === 'owner' || newRole === 'owner')) throw new HttpError(403, ONLY_OWNER);
  }

  async listUsers(): Promise<UserSummary[]> {
    return (await listUsers(this.pool)).map(toSummary);
  }

  async createUser(actor: AuthContext, input: { email: string; fullName: string; role: Role }, meta: RequestMeta): Promise<CreateUserResponse> {
    this.assertCanManage(actor, { role: input.role });
    try {
      return await withTransaction(this.pool, async (db) => {
        const user = await insertUser(db, { ...input, createdBy: actor.user.id });
        const setupLink = await this.issueSetupLink(db, user, actor.user.id);
        await recordAudit(db, {
          action: 'user.created',
          actor: actorOf(actor),
          targetType: 'user',
          targetId: user.id,
          ...meta,
          details: { email: user.email, fullName: user.fullName, role: user.role },
        });
        return { user: toSummary(user), setupLink };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'An account with this email already exists.', { email: 'An account with this email already exists.' });
      throw err;
    }
  }

  async updateUser(
    actor: AuthContext,
    id: string,
    patch: { email?: string; fullName?: string; role?: Role; status?: 'active' | 'disabled' },
    meta: RequestMeta,
  ): Promise<UserSummary> {
    try {
      return await withTransaction(this.pool, async (db) => {
        // Lock active owners first, in a fixed order, then the target: a consistent
        // lock order means concurrent updates queue instead of deadlocking.
        const activeOwners = await lockActiveOwnerIds(db);
        const target = await findUserById(db, id, { forUpdate: true });
        if (!target) throw new HttpError(404, 'User not found.');
        this.assertCanManage(actor, target, patch.role);

        const fields: Partial<{ email: string; fullName: string; role: Role; status: UserStatus }> = {};
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        const change = <K extends keyof typeof fields>(key: K, from: (typeof fields)[K], to: (typeof fields)[K]) => {
          if (to !== undefined && to !== from) {
            fields[key] = to;
            changes[key] = { from, to };
          }
        };
        change('fullName', target.fullName, patch.fullName?.trim());
        change('email', target.email, patch.email?.trim().toLowerCase());
        change('role', target.role, patch.role);
        if (patch.status === 'disabled') change('status', target.status, 'disabled');
        if (patch.status === 'active' && target.status === 'disabled') change('status', target.status, target.passwordHash ? 'active' : 'invited');

        if (!Object.keys(changes).length) return toSummary(target);
        if (target.id === actor.user.id && (fields.role || fields.status)) {
          throw new HttpError(403, "You can't change your own role or disable your own account.");
        }
        const removesActiveOwner = target.role === 'owner' && target.status === 'active' && ((fields.role && fields.role !== 'owner') || fields.status === 'disabled');
        if (removesActiveOwner && !activeOwners.some((o) => o !== target.id)) {
          throw new HttpError(409, 'There must always be at least one active owner. Make someone else an owner first.');
        }

        const updated = await updateUser(db, id, fields);
        const sessionsEnded = fields.role || fields.status === 'disabled' ? await deleteUserSessions(db, id) : 0;
        await recordAudit(db, {
          action: 'user.updated',
          actor: actorOf(actor),
          targetType: 'user',
          targetId: id,
          ...meta,
          details: { changes, sessionsEnded },
        });
        return toSummary(updated);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'An account with this email already exists.', { email: 'An account with this email already exists.' });
      throw err;
    }
  }

  async createSetupLink(actor: AuthContext, id: string, meta: RequestMeta): Promise<SetupLink> {
    return withTransaction(this.pool, async (db) => {
      const target = await findUserById(db, id, { forUpdate: true });
      if (!target) throw new HttpError(404, 'User not found.');
      this.assertCanManage(actor, target);
      if (target.status === 'disabled') throw new HttpError(409, 'Enable this account before creating a new link.');
      const link = await this.issueSetupLink(db, target, actor.user.id);
      await recordAudit(db, {
        action: 'user.setup_link_created',
        actor: actorOf(actor),
        targetType: 'user',
        targetId: id,
        ...meta,
        details: { purpose: link.purpose, expiresAt: link.expiresAt },
      });
      return link;
    });
  }

  async revokeUserSessions(actor: AuthContext, id: string, meta: RequestMeta): Promise<{ sessionsEnded: number }> {
    return withTransaction(this.pool, async (db) => {
      const target = await findUserById(db, id);
      if (!target) throw new HttpError(404, 'User not found.');
      this.assertCanManage(actor, target);
      // Revoking your own sessions keeps the one you are using.
      const ended = await deleteUserSessions(db, id, id === actor.user.id ? actor.sessionId : undefined);
      await recordAudit(db, {
        action: 'user.sessions_revoked',
        actor: actorOf(actor),
        targetType: 'user',
        targetId: id,
        ...meta,
        details: { sessionsEnded: ended },
      });
      return { sessionsEnded: ended };
    });
  }

  listAuditEvents(opts: { before?: string; limit: number }) {
    return listAuditEvents(this.pool, opts);
  }

  /** Housekeeping: run periodically. */
  async purgeExpired(): Promise<{ sessions: number; tokens: number }> {
    return { sessions: await purgeExpiredSessions(this.pool), tokens: await purgeStaleTokens(this.pool) };
  }

  // ---------------------------------------------------------------------------
  // Server command line (shell access to the server is full trust)
  // ---------------------------------------------------------------------------

  async createOwnerFromCli(email: string, fullName: string): Promise<{ user: UserSummary; setupLink: SetupLink; otherActiveOwners: number }> {
    try {
      return await withTransaction(this.pool, async (db) => {
        const owners = await lockActiveOwnerIds(db);
        const user = await insertUser(db, { email, fullName, role: 'owner', createdBy: null });
        const setupLink = await this.issueSetupLink(db, user, null);
        await recordAudit(db, { action: 'cli.owner_created', actor: 'cli', targetType: 'user', targetId: user.id, details: { email: user.email } });
        return { user: toSummary(user), setupLink, otherActiveOwners: owners.length };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, `An account with the email ${email} already exists. Use reset-link instead.`);
      throw err;
    }
  }

  async resetLinkFromCli(email: string): Promise<{ user: UserSummary; setupLink: SetupLink }> {
    return withTransaction(this.pool, async (db) => {
      const found = await findUserByEmail(db, email);
      if (!found) throw new HttpError(404, `No account has the email ${email}.`);
      const user = await findUserById(db, found.id, { forUpdate: true });
      if (!user || user.status === 'disabled') throw new HttpError(409, 'That account is disabled. An owner must enable it first.');
      const setupLink = await this.issueSetupLink(db, user, null);
      await recordAudit(db, { action: 'cli.reset_link_created', actor: 'cli', targetType: 'user', targetId: user.id, details: { purpose: setupLink.purpose } });
      return { user: toSummary(user), setupLink };
    });
  }
}
