import { createHash, randomBytes } from 'node:crypto';

/** 256-bit secret, URL-safe (43 characters). Used for session cookies and setup links. */
export function newSecretToken(): string {
  return randomBytes(32).toString('base64url');
}

export const SECRET_TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** What the database stores instead of the secret itself. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
