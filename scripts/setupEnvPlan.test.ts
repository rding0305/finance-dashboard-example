import { describe, expect, it } from 'vitest';
import {
  validateContactEmail,
  validateTiingoKey,
  assertSafeArgs,
  checkGeneratedConsistency,
  existingAcross,
  generateKey,
  mongoHost,
  parseEnvList,
  parsePlaidSwitch,
  planVariables,
  plaidSwitchVariables,
  targetsFor,
  validatePassword,
  validatePublicUrl,
} from './setupEnvPlan.js';

describe('targetsFor', () => {
  it('writes dev values to development (readable) and preview (sensitive)', () => {
    expect(targetsFor('dev')).toEqual([
      { environment: 'development', sensitive: false },
      { environment: 'preview', sensitive: true },
    ]);
  });

  it('writes production values as sensitive', () => {
    expect(targetsFor('production')).toEqual([{ environment: 'production', sensitive: true }]);
  });
});

describe('planVariables', () => {
  const none = new Set<string>();

  it('adds everything on a fresh project', () => {
    const plan = planVariables(none, 'production', { rotateSessionSecrets: false });
    expect(plan.every((p) => p.action === 'add')).toBe(true);
    expect(plan.map((p) => p.name)).toEqual(
      expect.arrayContaining([
        'DATA_KEY_V1',
        'ID_HMAC_KEY',
        'SESSION_SECRET',
        'CRON_SECRET',
        'HOUSEHOLD_USERNAME',
        'HOUSEHOLD_PASSWORD_HASH',
        'MONGODB_URI',
        'MONGODB_DB',
        'PLAID_CLIENT_ID',
        'PLAID_SECRET',
        'PLAID_ENV',
        'PUBLIC_BASE_URL',
      ]),
    );
  });

  it('never replaces existing encryption keys, which would make stored data unreadable', () => {
    const existing = new Set(['DATA_KEY_V1', 'ID_HMAC_KEY']);
    const plan = planVariables(existing, 'production', { rotateSessionSecrets: true });
    expect(plan.find((p) => p.name === 'DATA_KEY_V1')?.action).toBe('keep');
    expect(plan.find((p) => p.name === 'ID_HMAC_KEY')?.action).toBe('keep');
  });

  it('keeps existing session and cron secrets unless rotation is asked for', () => {
    const existing = new Set(['SESSION_SECRET', 'CRON_SECRET']);
    const kept = planVariables(existing, 'production', { rotateSessionSecrets: false });
    expect(kept.find((p) => p.name === 'SESSION_SECRET')?.action).toBe('keep');
    const rotated = planVariables(existing, 'production', { rotateSessionSecrets: true });
    expect(rotated.find((p) => p.name === 'SESSION_SECRET')?.action).toBe('replace');
    expect(rotated.find((p) => p.name === 'CRON_SECRET')?.action).toBe('replace');
  });

  it('asks before replacing values you typed earlier', () => {
    const plan = planVariables(new Set(['MONGODB_URI']), 'production', {
      rotateSessionSecrets: false,
    });
    expect(plan.find((p) => p.name === 'MONGODB_URI')?.action).toBe('ask');
  });

  it('only sets PUBLIC_BASE_URL for production; previews use their own Vercel URL', () => {
    const plan = planVariables(none, 'dev', { rotateSessionSecrets: false });
    expect(plan.map((p) => p.name)).not.toContain('PUBLIC_BASE_URL');
  });

  it('always starts in Plaid Sandbox', () => {
    const plan = planVariables(none, 'production', { rotateSessionSecrets: false });
    expect(plan.find((p) => p.name === 'PLAID_ENV')).toMatchObject({
      source: 'fixed',
      value: 'sandbox',
    });
  });
});

describe('checkGeneratedConsistency', () => {
  it('passes when keys exist in every target or in none', () => {
    const lists = new Map([
      ['development', new Set(['DATA_KEY_V1', 'ID_HMAC_KEY'])],
      ['preview', new Set(['DATA_KEY_V1', 'ID_HMAC_KEY'])],
    ]);
    expect(checkGeneratedConsistency(lists, ['development', 'preview'])).toEqual([]);
    expect(checkGeneratedConsistency(new Map(), ['development', 'preview'])).toEqual([]);
  });

  it('also flags session and cron secrets present in only some targets', () => {
    const lists = new Map([
      ['development', new Set<string>()],
      ['preview', new Set(['SESSION_SECRET'])],
    ]);
    expect(checkGeneratedConsistency(lists, ['development', 'preview'])).toEqual([
      'SESSION_SECRET',
    ]);
  });

  it('flags a key present in only some targets, which would split dev and preview', () => {
    const lists = new Map([
      ['development', new Set(['DATA_KEY_V1'])],
      ['preview', new Set<string>()],
    ]);
    expect(checkGeneratedConsistency(lists, ['development', 'preview'])).toEqual(['DATA_KEY_V1']);
  });
});

describe('existingAcross', () => {
  it('treats a name set in any target as existing', () => {
    const lists = new Map([
      ['development', new Set(['A'])],
      ['preview', new Set(['B'])],
      ['production', new Set(['C'])],
    ]);
    expect([...existingAcross(lists, ['development', 'preview'])].sort()).toEqual(['A', 'B']);
  });
});

describe('validatePublicUrl', () => {
  it('accepts https URLs', () => {
    expect(validatePublicUrl('https://my-app.vercel.app')).toBeNull();
  });

  it.each(['my-app.vercel.app', 'http://my-app.vercel.app', 'ftp://x.test', 'https://'])(
    'rejects %j',
    (url) => {
      expect(validatePublicUrl(url)).toMatch(/https/);
    },
  );
});

describe('validatePassword', () => {
  it('accepts a long passphrase', () => {
    expect(validatePassword('correct horse battery staple')).toBeNull();
  });

  it('rejects short passwords', () => {
    expect(validatePassword('short')).toMatch(/at least 12/);
  });

  it('rejects passwords bcrypt would silently truncate', () => {
    expect(validatePassword('a'.repeat(73))).toMatch(/72/);
    expect(validatePassword('é'.repeat(37))).toMatch(/72/);
  });
});

describe('mongoHost', () => {
  it('shows only the cluster host, never the credentials', () => {
    const host = mongoHost(
      'mongodb+srv://finance-app:s3cret@cluster0.ab12c.mongodb.net/?retryWrites=true',
    );
    expect(host).toBe('cluster0.ab12c.mongodb.net');
  });

  it('never shows part of a password that contains an unencoded @', () => {
    expect(mongoHost('mongodb+srv://u:p@ss@cluster0.ab12c.mongodb.net/')).toBe(
      'cluster0.ab12c.mongodb.net',
    );
  });

  it('returns null for something that is not a MongoDB URI', () => {
    expect(mongoHost('https://example.com')).toBeNull();
    expect(mongoHost('not a uri')).toBeNull();
  });
});

describe('parseEnvList', () => {
  it('reads names per environment and ignores values', () => {
    const json = {
      envs: [
        { key: 'DATA_KEY_V1', target: ['production'], value: 'secret-ish' },
        { key: 'MONGODB_DB', target: ['development', 'preview'] },
      ],
    };
    const lists = parseEnvList(json);
    expect([...(lists.get('production') ?? [])]).toEqual(['DATA_KEY_V1']);
    expect([...(lists.get('preview') ?? [])]).toEqual(['MONGODB_DB']);
  });

  it('accepts a bare array and a string target', () => {
    const lists = parseEnvList([{ key: 'A', target: 'preview' }]);
    expect(lists.get('preview')?.has('A')).toBe(true);
  });

  it('fails closed on a shape it does not understand', () => {
    expect(() => parseEnvList({ unexpected: true })).toThrow(/Could not read/);
  });
});

describe('generateKey', () => {
  it('returns 32 random bytes, base64-encoded', () => {
    const a = generateKey();
    expect(Buffer.from(a, 'base64')).toHaveLength(32);
    expect(generateKey()).not.toBe(a);
  });
});

describe('assertSafeArgs', () => {
  it('allows plain names and flags', () => {
    expect(() => {
      assertSafeArgs(['env', 'add', 'DATA_KEY_V1', '-e', 'production', '--sensitive']);
    }).not.toThrow();
  });

  it('refuses anything a shell could interpret', () => {
    expect(() => {
      assertSafeArgs(['env', 'add', 'X;whoami']);
    }).toThrow();
    expect(() => {
      assertSafeArgs(['env', 'add', 'X & calc']);
    }).toThrow();
  });
});

describe('parsePlaidSwitch', () => {
  it('is null without the option', () => {
    expect(parsePlaidSwitch(['--group=production'])).toBeNull();
    expect(parsePlaidSwitch([])).toBeNull();
  });

  it('accepts production or sandbox', () => {
    expect(parsePlaidSwitch(['--plaid=production'])).toBe('production');
    expect(parsePlaidSwitch(['--group=production', '--plaid=sandbox'])).toBe('sandbox');
  });

  it('refuses anything else, twice, or aimed at dev and previews', () => {
    expect(parsePlaidSwitch(['--plaid=development'])).toHaveProperty('error');
    expect(parsePlaidSwitch(['--plaid=production', '--plaid=sandbox'])).toHaveProperty('error');
    expect(parsePlaidSwitch(['--group=dev', '--plaid=production'])).toEqual({
      error: 'The Plaid switch only changes production; dev and previews stay on Sandbox.',
    });
  });
});

describe('plaidSwitchVariables', () => {
  it('writes the secret before PLAID_ENV, so a half-finished switch fails closed', () => {
    expect(plaidSwitchVariables('production')).toEqual([
      { name: 'PLAID_SECRET' },
      { name: 'PLAID_ENV', value: 'production' },
    ]);
  });
});

describe('shares setup', () => {
  it('checks the Tiingo token and the SEC contact', () => {
    expect(validateTiingoKey('0123456789abcdef0123456789abcdef01234567')).toBeNull();
    expect(validateTiingoKey('short')).not.toBeNull();
    expect(validateTiingoKey('has spaces in it 0123456789')).not.toBeNull();
    expect(validateContactEmail('someone@example.com')).toBeNull();
    expect(validateContactEmail('someone')).not.toBeNull();
  });
});
