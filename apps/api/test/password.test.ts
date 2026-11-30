import { describe, expect, it } from 'vitest';
import { checkPassword, hasPermission, permissionsFor, ROLES } from '@velluto/shared';
import { hashPassword, needsRehash, verifyPassword } from '../src/identity/password.js';
import { hashToken, newSecretToken, SECRET_TOKEN_FORMAT } from '../src/identity/tokens.js';

const FAST = { logN: 10, r: 8, p: 3 };

describe('password hashing (scrypt)', () => {
  it('verifies the right password and rejects the wrong one', async () => {
    const hash = await hashPassword('walnut island by the window', FAST);
    expect(hash).toMatch(/^\$scrypt\$ln=10,r=8,p=3\$[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*$/);
    expect(await verifyPassword('walnut island by the window', hash)).toBe(true);
    expect(await verifyPassword('walnut island by the door', hash)).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword('same password twice', FAST)).not.toBe(await hashPassword('same password twice', FAST));
  });

  it('uses the production cost by default', async () => {
    expect(await hashPassword('production cost check')).toMatch(/^\$scrypt\$ln=15,r=8,p=3\$/);
  });

  it('treats Unicode-equivalent passwords as equal (NFKC)', async () => {
    const composed = 'café counter stools';
    const decomposed = 'café counter stools';
    expect(await verifyPassword(decomposed, await hashPassword(composed, FAST))).toBe(true);
  });

  it('flags hashes made with other parameters for upgrade', async () => {
    const hash = await hashPassword('upgrade me later please', FAST);
    expect(needsRehash(hash, FAST)).toBe(false);
    expect(needsRehash(hash)).toBe(true);
  });

  it('returns false for malformed or tampered hashes instead of throwing', async () => {
    for (const bad of ['', 'plaintext', '$scrypt$ln=99,r=8,p=1$AAAA$BBBB', '$bcrypt$whatever']) {
      expect(await verifyPassword('anything at all here', bad)).toBe(false);
    }
  });
});

describe('secret tokens', () => {
  it('are 256-bit, URL-safe and stored only as SHA-256', () => {
    const token = newSecretToken();
    expect(token).toMatch(SECRET_TOKEN_FORMAT);
    expect(newSecretToken()).not.toBe(token);
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).not.toContain(token);
  });
});

describe('password policy (shared with the dashboard)', () => {
  it.each([
    ['too short', 'short pw', /at least 12/],
    ['too long', 'x'.repeat(129) + 'y', /at most 128/],
    ['common word with digits', 'Password1234!', /too common/],
    ['brand name', 'Velluto2026!!', /too common/],
    ['repeated character', 'aaaaaaaaaaaaaa', /too common/],
    ['digits only', '123456789012345', /too common/],
    ['built from the name', 'juliomartinez99', /name or email/],
  ])('rejects %s', (_label, password, message) => {
    expect(checkPassword(password, { email: 'julio@example.com', fullName: 'Julio Martinez' })).toMatch(message);
  });

  it.each(['correct horse battery staple', 'walnut-island-oak-river-42', 'julio likes the quartz countertops'])('accepts %j', (password) => {
    expect(checkPassword(password, { email: 'julio@example.com', fullName: 'Julio Martinez' })).toBeNull();
  });
});

describe('roles and permissions', () => {
  it('gives user management and the audit log only to owners and administrators', () => {
    for (const role of ROLES) {
      const privileged = role === 'owner' || role === 'admin';
      expect(hasPermission(role, 'users:manage')).toBe(privileged);
      expect(hasPermission(role, 'audit:read')).toBe(privileged);
    }
    expect(permissionsFor('owner')).toEqual(expect.arrayContaining(['users:read', 'users:manage', 'audit:read', 'leads:write', 'marketing:manage']));
    expect(permissionsFor('field')).toEqual(['projects:field']);
    expect(hasPermission('sales', 'leads:write')).toBe(true);
    expect(hasPermission('sales', 'marketing:manage')).toBe(false);
    expect(hasPermission('project_manager', 'leads:write')).toBe(false);
    expect(hasPermission('bookkeeper', 'marketing:read')).toBe(true);
    expect(hasPermission(null, 'users:read')).toBe(false);
  });

  it('matches the estimates permission table in docs/ESTIMATES.md', () => {
    const table = {
      'estimates:read': { owner: true, admin: true, sales: true, project_manager: true, field: false, bookkeeper: true },
      'estimates:write': { owner: true, admin: true, sales: true, project_manager: false, field: false, bookkeeper: false },
      'estimates:manage': { owner: true, admin: true, sales: false, project_manager: false, field: false, bookkeeper: false },
    } as const;
    for (const [permission, roles] of Object.entries(table)) {
      for (const role of ROLES) expect(hasPermission(role, permission as keyof typeof table), `${role} ${permission}`).toBe(roles[role]);
    }
    // Issuing and accepting move the opportunity, so writers can also work the pipeline.
    for (const role of ROLES) if (hasPermission(role, 'estimates:write')) expect(hasPermission(role, 'pipeline:write')).toBe(true);
  });

  it('matches the projects permission table in docs/PROJECTS.md', () => {
    const table = {
      'projects:read': { owner: true, admin: true, sales: true, project_manager: true, field: false, bookkeeper: true },
      'projects:write': { owner: true, admin: true, sales: false, project_manager: true, field: false, bookkeeper: false },
      'projects:field': { owner: true, admin: true, sales: false, project_manager: false, field: true, bookkeeper: false },
      'projects:financials': { owner: true, admin: true, sales: false, project_manager: true, field: false, bookkeeper: true },
      'payments:write': { owner: true, admin: true, sales: false, project_manager: false, field: false, bookkeeper: true },
      'projects:manage': { owner: true, admin: true, sales: false, project_manager: false, field: false, bookkeeper: false },
    } as const;
    for (const [permission, roles] of Object.entries(table)) {
      for (const role of ROLES) expect(hasPermission(role, permission as keyof typeof table), `${role} ${permission}`).toBe(roles[role]);
    }
    // Field crew see nothing of sales, customers or money.
    expect(permissionsFor('field')).toEqual(['projects:field']);
  });

  it('matches the pipeline permission table in docs/PIPELINE.md', () => {
    const table = {
      'pipeline:read': { owner: true, admin: true, sales: true, project_manager: true, field: false, bookkeeper: true },
      'pipeline:write': { owner: true, admin: true, sales: true, project_manager: false, field: false, bookkeeper: false },
      'pipeline:manage': { owner: true, admin: true, sales: false, project_manager: false, field: false, bookkeeper: false },
    } as const;
    for (const [permission, roles] of Object.entries(table)) {
      for (const role of ROLES) expect(hasPermission(role, permission as keyof typeof table), `${role} ${permission}`).toBe(roles[role]);
    }
  });

  it('matches the customer permission table in docs/CUSTOMERS.md', () => {
    const read = { owner: true, admin: true, sales: true, project_manager: true, field: false, bookkeeper: true } as const;
    const write = { owner: true, admin: true, sales: true, project_manager: true, field: false, bookkeeper: false } as const;
    for (const role of ROLES) {
      expect(hasPermission(role, 'customers:read'), role).toBe(read[role]);
      expect(hasPermission(role, 'customers:write'), role).toBe(write[role]);
      // Anyone who can change customers can also see them.
      if (hasPermission(role, 'customers:write')) expect(hasPermission(role, 'customers:read')).toBe(true);
    }
  });
});
