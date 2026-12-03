/**
 * Encryption at rest. Every record is sealed with AES-256-GCM before it reaches MongoDB.
 *
 * The additional authenticated data (AAD) binds a ciphertext to its record id, kind and key
 * version, so a ciphertext copied onto another record (or relabeled) fails to decrypt instead of
 * silently reading as that record. Record ids for Plaid objects are an HMAC of the Plaid id, so raw
 * Plaid ids never appear in the database.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;
const DATA_KEY_NAME = /^DATA_KEY_V([1-9]\d*)$/;

export interface Keyring {
  /** Key version used for new writes (the highest configured). */
  readonly current: number;
  readonly dataKeys: ReadonlyMap<number, Buffer>;
  readonly idKey: Buffer;
}

export interface Sealed {
  /** Key version. */
  k: number;
  iv: Uint8Array;
  ct: Uint8Array;
  tag: Uint8Array;
}

/** Thrown when a record cannot be decrypted: wrong key, wrong record, or tampering. */
export class DecryptError extends Error {
  constructor() {
    super('Record failed to decrypt');
    this.name = 'DecryptError';
  }
}

function decodeKey(name: string, value: string | undefined): Buffer {
  if (!value) throw new Error(`${name} is not set`);
  const key = Buffer.from(value, 'base64');
  // Never include the value in the message: errors can reach logs.
  if (key.length !== KEY_BYTES)
    throw new Error(`${name} must be ${KEY_BYTES} bytes, base64-encoded`);
  return key;
}

/**
 * Build the keyring from environment variables: DATA_KEY_V1..N (encryption, rotatable) and
 * ID_HMAC_KEY (record ids, never rotated).
 */
export function loadKeyring(env: Readonly<Record<string, string | undefined>>): Keyring {
  const dataKeys = new Map<number, Buffer>();
  for (const [name, value] of Object.entries(env)) {
    const match = DATA_KEY_NAME.exec(name);
    if (match) dataKeys.set(Number(match[1]), decodeKey(name, value));
  }
  if (!dataKeys.has(1)) throw new Error('DATA_KEY_V1 is not set');
  return {
    current: Math.max(...dataKeys.keys()),
    dataKeys,
    idKey: decodeKey('ID_HMAC_KEY', env['ID_HMAC_KEY']),
  };
}

function aad(id: string, kind: string, k: number): Buffer {
  return Buffer.from(`${id}|${kind}|${k}`, 'utf8');
}

/** Encrypt a JSON-serializable payload for the record (id, kind) with the current key. */
export function sealRecord(ring: Keyring, id: string, kind: string, payload: unknown): Sealed {
  const k = ring.current;
  const key = ring.dataKeys.get(k);
  if (!key) throw new Error('Current data key is missing');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(aad(id, kind, k));
  const ct = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return { k, iv, ct, tag: cipher.getAuthTag() };
}

/**
 * Decrypt a record. The caller must validate the result with a schema.
 * @throws DecryptError if the key is unknown, the record id or kind differs, or data was altered.
 */
export function openRecord(ring: Keyring, id: string, kind: string, sealed: Sealed): unknown {
  const key = ring.dataKeys.get(sealed.k);
  if (!key) throw new DecryptError();
  try {
    const decipher = createDecipheriv(ALGORITHM, key, sealed.iv);
    decipher.setAAD(aad(id, kind, sealed.k));
    decipher.setAuthTag(sealed.tag);
    const plain = Buffer.concat([decipher.update(sealed.ct), decipher.final()]);
    return JSON.parse(plain.toString('utf8')) as unknown;
  } catch {
    throw new DecryptError();
  }
}

/** Deterministic, opaque record id for an external (Plaid) id: base64url HMAC-SHA256. */
export function recordId(ring: Keyring, kind: string, externalId: string): string {
  return createHmac('sha256', ring.idKey).update(`${kind}:${externalId}`).digest('base64url');
}
