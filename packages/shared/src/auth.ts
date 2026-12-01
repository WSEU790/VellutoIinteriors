/**
 * Identity and access: roles, permissions and the password policy, shared by
 * the API (which enforces them) and the dashboard (which hides what a user
 * cannot use). See docs/IDENTITY_ACCESS.md.
 */

export const ROLES = ['owner', 'admin', 'sales', 'project_manager', 'field', 'bookkeeper'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_INFO: Record<Role, { label: string; description: string }> = {
  owner: { label: 'Owner', description: 'Full access, including managing other owners.' },
  admin: { label: 'Administrator', description: 'Manages staff accounts and settings. Cannot change owners.' },
  sales: { label: 'Sales', description: 'Leads, customers, pipeline and estimates. Sees projects.' },
  project_manager: { label: 'Project manager', description: 'Runs projects: scheduling, crews, procurement, change orders and job costs.' },
  field: { label: 'Field crew', description: 'Their assigned projects: schedule, tasks, punch list and progress updates. No prices.' },
  bookkeeper: { label: 'Bookkeeper', description: 'Invoices, customer payments, statements, job costs and profitability. Reads sales records.' },
};

/** Each module adds its permissions here and to ROLE_PERMISSIONS. */
export const PERMISSIONS = [
  'users:read',
  'users:manage',
  'audit:read',
  'leads:read',
  'leads:write',
  'marketing:read',
  'marketing:manage',
  'customers:read',
  'customers:write',
  'pipeline:read',
  'pipeline:write',
  'pipeline:manage',
  'estimates:read',
  'estimates:write',
  'estimates:manage',
  'projects:read',
  'projects:write',
  'projects:field',
  'projects:financials',
  'payments:write',
  'projects:manage',
  'invoices:read',
  'invoices:write',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS,
  sales: ['leads:read', 'leads:write', 'marketing:read', 'customers:read', 'customers:write', 'pipeline:read', 'pipeline:write', 'estimates:read', 'estimates:write', 'projects:read', 'invoices:read'],
  project_manager: ['leads:read', 'customers:read', 'customers:write', 'pipeline:read', 'estimates:read', 'projects:read', 'projects:write', 'projects:financials', 'invoices:read'],
  field: ['projects:field'],
  bookkeeper: ['marketing:read', 'customers:read', 'pipeline:read', 'estimates:read', 'projects:read', 'projects:financials', 'payments:write', 'invoices:read', 'invoices:write'],
};

export function permissionsFor(role: Role): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

export function hasPermission(role: Role | null | undefined, permission: Permission): boolean {
  return !!role && ROLE_PERMISSIONS[role].includes(permission);
}

export const USER_STATUSES = ['invited', 'active', 'disabled'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const SETUP_PURPOSES = ['invite', 'password_reset'] as const;
export type SetupPurpose = (typeof SETUP_PURPOSES)[number];

// ---------------------------------------------------------------------------
// Password policy (NIST SP 800-63B style): length and a blocklist, no
// composition rules, no forced expiry. Shown and enforced identically in the
// browser and on the server.
// ---------------------------------------------------------------------------

export const PASSWORD_POLICY = { minLength: 12, maxLength: 128 } as const;

/** Words that make a password guessable, checked after stripping digits and symbols. */
const COMMON_BASES = new Set([
  'password', 'passw0rd', 'passphrase', 'qwerty', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'letmein', 'welcome', 'iloveyou',
  'admin', 'administrator', 'changeme', 'default', 'secret', 'login', 'master', 'monkey', 'dragon', 'sunshine', 'princess',
  'football', 'baseball', 'superman', 'batman', 'trustno', 'starwars', 'whatever', 'freedom', 'hello', 'abc', 'abcdef',
  'velluto', 'vellutointeriors', 'interiors', 'designsbyjulio', 'kitchen', 'cabinet', 'cabinets', 'remodel', 'florida',
]);

/** Normalise as NIST recommends, so visually identical passwords hash identically. */
export function normalizePassword(password: string): string {
  return password.normalize('NFKC');
}

/**
 * Returns a message explaining why the password is not acceptable, or null.
 * `context` holds personal details the password must not be built from.
 */
export function checkPassword(password: string, context: { email?: string; fullName?: string } = {}): string | null {
  const pw = normalizePassword(password);
  const length = [...pw].length;
  if (length < PASSWORD_POLICY.minLength) return `Use at least ${PASSWORD_POLICY.minLength} characters.`;
  if (length > PASSWORD_POLICY.maxLength) return `Use at most ${PASSWORD_POLICY.maxLength} characters.`;

  const lower = pw.toLowerCase();
  const core = lower.replace(/^[^a-z]+|[^a-z]+$/g, '').replace(/[^a-z0-9]/g, '');
  if (/^(.)\1+$/.test(lower) || /^\d+$/.test(lower) || COMMON_BASES.has(core) || COMMON_BASES.has(core.replace(/\d+/g, ''))) {
    return 'This password is too common. Try a longer phrase that is unique to you.';
  }

  const personal = [context.email?.split('@')[0], ...(context.fullName?.split(/\s+/) ?? [])]
    .map((s) => s?.toLowerCase().replace(/[^a-z0-9]/g, '') ?? '')
    .filter((s) => s.length >= 4);
  const compact = lower.replace(/[^a-z0-9]/g, '');
  if (personal.some((p) => compact.includes(p)) && compact.length - Math.max(...personal.map((p) => (compact.includes(p) ? p.length : 0))) < 8) {
    return 'Avoid building your password from your name or email address.';
  }
  return null;
}

// ---------------------------------------------------------------------------
// API contracts
// ---------------------------------------------------------------------------

export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
}

/** GET /api/auth/session, POST /api/auth/login, POST /api/auth/setup/complete */
export interface SessionResponse {
  user: SessionUser;
  permissions: Permission[];
  /** When the session ends at the latest, regardless of activity. */
  expiresAt: string;
  /** The business time zone (IANA name). "Today" follows it, on the server and in the dashboard. */
  timeZone: string;
}

export interface UserSummary {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  status: UserStatus;
  /** True while the account is temporarily locked after failed sign-ins. */
  locked: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface UsersResponse {
  items: UserSummary[];
}

export interface SetupLink {
  purpose: SetupPurpose;
  /** Single-use secret. The dashboard builds the link: /admin/setup#token=… */
  token: string;
  expiresAt: string;
}

/** POST /api/users */
export interface CreateUserResponse {
  user: UserSummary;
  setupLink: SetupLink;
}

/** POST /api/auth/setup/inspect */
export interface SetupTokenInfo {
  purpose: SetupPurpose;
  email: string;
  fullName: string;
  expiresAt: string;
}

export interface AuditEvent {
  id: string;
  occurredAt: string;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  /** Human-readable name of the target, when it is a user. */
  targetLabel: string | null;
  ip: string | null;
  details: Record<string, unknown>;
}

/** GET /api/audit-events */
export interface AuditEventsResponse {
  items: AuditEvent[];
  /** Pass as `before` to load older events; null when there are none. */
  nextCursor: string | null;
}
