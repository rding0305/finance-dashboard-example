import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { WebhookKey } from './plaid.js';
import { verifyPlaidWebhook, WebhookKeyCache } from './webhookVerify.js';

const NOW = new Date('2026-11-23T12:00:00Z');
const nowSec = Math.floor(NOW.getTime() / 1000);
const KID = 'kid-6c5516e1-92dc-479e-a8ff-5a51992e0001';
const BODY = Buffer.from('{"webhook_type":"TRANSACTIONS","webhook_code":"SYNC_UPDATES_AVAILABLE"}');

let privateKey: CryptoKey;
let publicJwk: WebhookKey;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey;
  const jwk = await exportJWK(pair.publicKey);
  publicJwk = {
    alg: 'ES256',
    crv: jwk.crv ?? '',
    kid: KID,
    kty: jwk.kty ?? '',
    x: jwk.x ?? '',
    y: jwk.y ?? '',
    createdAt: nowSec - 86_400,
    expiredAt: null,
  };
});

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function sign(opts: { body?: Uint8Array; iat?: number; kid?: string; hash?: string } = {}) {
  return new SignJWT({ request_body_sha256: opts.hash ?? sha(opts.body ?? BODY) })
    .setProtectedHeader({ alg: 'ES256', kid: opts.kid ?? KID, typ: 'JWT' })
    .setIssuedAt(opts.iat ?? nowSec)
    .sign(privateKey);
}

function verify(header: string | null, opts: { body?: Uint8Array; key?: WebhookKey } = {}) {
  return verifyPlaidWebhook({
    rawBody: opts.body ?? BODY,
    header,
    getKey: () => Promise.resolve(opts.key ?? publicJwk),
    now: NOW,
  });
}

function b64url(s: string) {
  return Buffer.from(s).toString('base64url');
}

describe('verifyPlaidWebhook', () => {
  it('accepts a correctly signed, fresh webhook for the exact body', async () => {
    expect(await verify(await sign())).toEqual({ ok: true });
  });

  it('rejects a missing header', async () => {
    expect(await verify(null)).toEqual({ ok: false, reason: 'missing_header' });
  });

  it('rejects an unsigned token (alg none)', async () => {
    const header = `${b64url(JSON.stringify({ alg: 'none', kid: KID }))}.${b64url(
      JSON.stringify({ iat: nowSec, request_body_sha256: sha(BODY) }),
    )}.`;
    expect(await verify(header)).toEqual({ ok: false, reason: 'bad_alg' });
  });

  it('rejects an HMAC token, even one keyed with the public key', async () => {
    const header = await new SignJWT({ request_body_sha256: sha(BODY) })
      .setProtectedHeader({ alg: 'HS256', kid: KID })
      .setIssuedAt(nowSec)
      .sign(Buffer.from(publicJwk.x));
    expect(await verify(header)).toEqual({ ok: false, reason: 'bad_alg' });
  });

  it('rejects a token signed by a different key', async () => {
    const other = await generateKeyPair('ES256');
    const header = await new SignJWT({ request_body_sha256: sha(BODY) })
      .setProtectedHeader({ alg: 'ES256', kid: KID })
      .setIssuedAt(nowSec)
      .sign(other.privateKey);
    expect(await verify(header)).toEqual({ ok: false, reason: 'bad_signature_or_age' });
  });

  it('rejects a token issued more than 5 minutes ago', async () => {
    expect(await verify(await sign({ iat: nowSec - 5 * 60 - 1 }))).toEqual({
      ok: false,
      reason: 'bad_signature_or_age',
    });
    expect(await verify(await sign({ iat: nowSec - 5 * 60 + 5 }))).toEqual({ ok: true });
  });

  it('rejects a body that differs from the one that was signed, by even one byte', async () => {
    const header = await sign();
    const tampered = Buffer.from(BODY);
    tampered[tampered.length - 2] = 0x20;
    expect(await verify(header, { body: tampered })).toEqual({
      ok: false,
      reason: 'body_mismatch',
    });
  });

  it('rejects a key Plaid has marked expired', async () => {
    const expired = { ...publicJwk, expiredAt: nowSec - 1 };
    expect(await verify(await sign(), { key: expired })).toEqual({
      ok: false,
      reason: 'key_expired',
    });
  });

  it('rejects when the key cannot be fetched', async () => {
    const result = await verifyPlaidWebhook({
      rawBody: BODY,
      header: await sign(),
      getKey: () => Promise.reject(new Error('Plaid down')),
      now: NOW,
    });
    expect(result).toEqual({ ok: false, reason: 'key_unavailable' });
  });

  it('rejects garbage in the header', async () => {
    expect(await verify('not-a-jwt')).toEqual({ ok: false, reason: 'malformed_header' });
  });

  it('rejects a token without a body hash claim', async () => {
    const header = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: KID })
      .setIssuedAt(nowSec)
      .sign(privateKey);
    expect(await verify(header)).toEqual({ ok: false, reason: 'body_mismatch' });
  });
});

describe('WebhookKeyCache', () => {
  it('fetches a key once per key id, and fetches again for an unknown id', async () => {
    let now = NOW;
    const fetchKey = vi.fn((kid: string) => Promise.resolve({ ...publicJwk, kid }));
    const cache = new WebhookKeyCache(fetchKey, () => now);
    await cache.get('a');
    await cache.get('a');
    expect(fetchKey).toHaveBeenCalledTimes(1);
    await cache.get('b');
    expect(fetchKey).toHaveBeenCalledTimes(2);
    now = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    await cache.get('a');
    expect(fetchKey).toHaveBeenCalledTimes(3);
  });

  it('does not cache a failed fetch', async () => {
    const fetchKey = vi
      .fn<(kid: string) => Promise<WebhookKey>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(publicJwk);
    const cache = new WebhookKeyCache(fetchKey, () => NOW);
    await expect(cache.get(KID)).rejects.toThrow('down');
    await expect(cache.get(KID)).resolves.toEqual(publicJwk);
  });
});
