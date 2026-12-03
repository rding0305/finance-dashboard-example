import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DecryptError, loadKeyring, openRecord, recordId, sealRecord } from './crypto.js';

const b64 = (n: number) => randomBytes(n).toString('base64');

function keyring(extra: Record<string, string> = {}) {
  return loadKeyring({ DATA_KEY_V1: b64(32), ID_HMAC_KEY: b64(32), ...extra });
}

describe('loadKeyring', () => {
  it('uses the highest numbered DATA_KEY_V<n> for new writes', () => {
    const ring = keyring({ DATA_KEY_V2: b64(32) });
    expect(ring.current).toBe(2);
  });

  it('rejects a data key that is not 32 bytes', () => {
    expect(() => loadKeyring({ DATA_KEY_V1: b64(16), ID_HMAC_KEY: b64(32) })).toThrow(/32 bytes/);
  });

  it('rejects a missing id key without echoing any key material', () => {
    const key = b64(32);
    let message = '';
    try {
      loadKeyring({ DATA_KEY_V1: key });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/ID_HMAC_KEY/);
    expect(message).not.toContain(key);
  });

  it('rejects a configuration with no data key', () => {
    expect(() => loadKeyring({ ID_HMAC_KEY: b64(32) })).toThrow(/DATA_KEY_V1/);
  });
});

describe('sealRecord / openRecord', () => {
  it('round-trips a JSON payload', () => {
    const ring = keyring();
    const sealed = sealRecord(ring, 'abc', 'txn', { cents: -8412, name: 'Whole Foods' });
    expect(openRecord(ring, 'abc', 'txn', sealed)).toEqual({ cents: -8412, name: 'Whole Foods' });
  });

  it('does not leave the plaintext visible in the ciphertext', () => {
    const ring = keyring();
    const sealed = sealRecord(ring, 'abc', 'txn', { name: 'Whole Foods' });
    expect(Buffer.from(sealed.ct).toString('utf8')).not.toContain('Whole Foods');
  });

  it('uses a fresh IV for every write', () => {
    const ring = keyring();
    const a = sealRecord(ring, 'abc', 'txn', { x: 1 });
    const b = sealRecord(ring, 'abc', 'txn', { x: 1 });
    expect(Buffer.from(a.iv).equals(Buffer.from(b.iv))).toBe(false);
    expect(a.iv).toHaveLength(12);
  });

  it('refuses a ciphertext moved to a different record id', () => {
    const ring = keyring();
    const sealed = sealRecord(ring, 'record-a', 'txn', { cents: 1 });
    expect(() => openRecord(ring, 'record-b', 'txn', sealed)).toThrow(DecryptError);
  });

  it('refuses a ciphertext moved to a different kind', () => {
    const ring = keyring();
    const sealed = sealRecord(ring, 'same-id', 'item', { accessToken: 'secret' });
    expect(() => openRecord(ring, 'same-id', 'account', sealed)).toThrow(DecryptError);
  });

  it('refuses a tampered ciphertext', () => {
    const ring = keyring();
    const sealed = sealRecord(ring, 'abc', 'txn', { cents: 1 });
    const ct = Buffer.from(sealed.ct);
    ct[0] = (ct[0] ?? 0) ^ 0xff;
    expect(() => openRecord(ring, 'abc', 'txn', { ...sealed, ct })).toThrow(DecryptError);
  });

  it('refuses a relabeled key version', () => {
    const ring = keyring({ DATA_KEY_V2: b64(32) });
    const sealed = sealRecord(ring, 'abc', 'txn', { cents: 1 });
    expect(() => openRecord(ring, 'abc', 'txn', { ...sealed, k: 1 })).toThrow(DecryptError);
  });

  it('still reads records written with an older key after rotation', () => {
    const v1 = b64(32);
    const id = b64(32);
    const before = loadKeyring({ DATA_KEY_V1: v1, ID_HMAC_KEY: id });
    const sealed = sealRecord(before, 'abc', 'txn', { cents: 5 });
    const after = loadKeyring({ DATA_KEY_V1: v1, DATA_KEY_V2: b64(32), ID_HMAC_KEY: id });
    expect(openRecord(after, 'abc', 'txn', sealed)).toEqual({ cents: 5 });
  });

  it('fails clearly when the key version is unknown', () => {
    const ring = keyring();
    const sealed = sealRecord(ring, 'abc', 'txn', { cents: 1 });
    expect(() => openRecord(ring, 'abc', 'txn', { ...sealed, k: 9 })).toThrow(DecryptError);
  });
});

describe('recordId', () => {
  it('is stable for the same kind and external id', () => {
    const ring = keyring();
    expect(recordId(ring, 'txn', 'plaid-123')).toBe(recordId(ring, 'txn', 'plaid-123'));
  });

  it('differs by kind, so ids cannot collide across kinds', () => {
    const ring = keyring();
    expect(recordId(ring, 'txn', 'x')).not.toBe(recordId(ring, 'account', 'x'));
  });

  it('does not contain the external id', () => {
    const ring = keyring();
    const id = recordId(ring, 'item', 'plaid-item-abc');
    expect(id).not.toContain('plaid-item-abc');
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('differs between keys, so ids reveal nothing without the key', () => {
    expect(recordId(keyring(), 'txn', 'x')).not.toBe(recordId(keyring(), 'txn', 'x'));
  });
});
