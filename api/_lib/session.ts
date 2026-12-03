/**
 * The household session: an HS256 JWT in a `__Host-` cookie (HttpOnly, Secure, SameSite=Strict).
 * The token carries the session epoch; bumping the stored epoch ends every session at once.
 */
import { jwtVerify, SignJWT } from 'jose';

export const SESSION_COOKIE = '__Host-session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

const ISSUER = 'household-finance';
const SUBJECT = 'household';

export async function createSessionToken(
  secret: Uint8Array,
  epoch: number,
  now: Date,
): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  return new SignJWT({ epoch })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setAudience(ISSUER)
    .setSubject(SUBJECT)
    .setIssuedAt(iat)
    .setExpirationTime(iat + SESSION_TTL_SECONDS)
    .sign(secret);
}

/** Returns the token's epoch if it is valid at `now`, otherwise null. */
export async function verifySessionToken(
  secret: Uint8Array,
  token: string,
  now: Date,
): Promise<number | null> {
  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: ISSUER,
      subject: SUBJECT,
      currentDate: now,
    });
    return typeof payload['epoch'] === 'number' ? payload['epoch'] : null;
  } catch {
    return null;
  }
}

export function sessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}`;
}

export function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

/** Read one cookie value from a Cookie header. */
export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}
