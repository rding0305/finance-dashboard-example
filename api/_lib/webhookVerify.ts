/**
 * Plaid webhook verification (https://plaid.com/docs/api/webhooks/webhook-verification/).
 *
 * The `Plaid-Verification` header is an ES256 JWT. We accept a webhook only if:
 * 1. the header names ES256 (never `none` or an HMAC algorithm) and a key id;
 * 2. that key, fetched from Plaid and cached by key id, has not expired;
 * 3. the signature verifies and the token was issued no more than 5 minutes ago;
 * 4. the SHA-256 of the exact raw body equals the token's `request_body_sha256` (constant time).
 *
 * Pure apart from the injected key fetcher and clock, so every rule is tested with a key pair
 * generated in the test.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import type { WebhookKey } from './plaid.js';

export type KeyFetcher = (kid: string) => Promise<WebhookKey>;

export type VerifyResult = { ok: true } | { ok: false; reason: string };

/** True when verification failed (a type guard, for the same reason as http.ts `failed`). */
export function rejected(result: VerifyResult): result is { ok: false; reason: string } {
  return !result.ok;
}

const MAX_AGE_SECONDS = 5 * 60;
/** Refetch a cached key after a day, so an expiry Plaid sets later is noticed. */
const KEY_CACHE_MS = 24 * 60 * 60 * 1000;

/** Caches Plaid's verification keys by key id; an unknown id triggers a fresh fetch. */
export class WebhookKeyCache {
  private readonly keys = new Map<string, { key: WebhookKey; fetchedAt: number }>();

  constructor(
    private readonly fetchKey: KeyFetcher,
    private readonly now: () => Date,
  ) {}

  async get(kid: string): Promise<WebhookKey> {
    const cached = this.keys.get(kid);
    const nowMs = this.now().getTime();
    if (cached && nowMs - cached.fetchedAt < KEY_CACHE_MS) return cached.key;
    const key = await this.fetchKey(kid);
    this.keys.set(kid, { key, fetchedAt: nowMs });
    return key;
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a.toLowerCase(), 'utf8');
  const y = Buffer.from(b.toLowerCase(), 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Verify a webhook. Never throws: any failure is a rejection with a short, loggable reason. */
export async function verifyPlaidWebhook(input: {
  rawBody: Uint8Array;
  header: string | null;
  getKey: (kid: string) => Promise<WebhookKey>;
  now: Date;
}): Promise<VerifyResult> {
  const { rawBody, header, getKey, now } = input;
  if (!header) return { ok: false, reason: 'missing_header' };

  let kid: string;
  try {
    const protectedHeader = decodeProtectedHeader(header);
    if (protectedHeader.alg !== 'ES256') return { ok: false, reason: 'bad_alg' };
    if (typeof protectedHeader.kid !== 'string' || protectedHeader.kid === '') {
      return { ok: false, reason: 'missing_kid' };
    }
    kid = protectedHeader.kid;
  } catch {
    return { ok: false, reason: 'malformed_header' };
  }

  let key: WebhookKey;
  try {
    key = await getKey(kid);
  } catch {
    return { ok: false, reason: 'key_unavailable' };
  }
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (key.expiredAt !== null && key.expiredAt <= nowSeconds) {
    return { ok: false, reason: 'key_expired' };
  }

  let claimedHash: unknown;
  try {
    const publicKey = await importJWK(
      { kty: key.kty, crv: key.crv, x: key.x, y: key.y, alg: 'ES256' },
      'ES256',
    );
    const { payload } = await jwtVerify(header, publicKey, {
      algorithms: ['ES256'],
      currentDate: now,
      maxTokenAge: MAX_AGE_SECONDS,
    });
    claimedHash = payload['request_body_sha256'];
  } catch {
    return { ok: false, reason: 'bad_signature_or_age' };
  }

  if (typeof claimedHash !== 'string' || !sameHex(claimedHash, sha256Hex(rawBody))) {
    return { ok: false, reason: 'body_mismatch' };
  }
  return { ok: true };
}
