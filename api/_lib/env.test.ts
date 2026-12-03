import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseServerEnv } from './env.js';

const HASH = '$2b$12$abcdefghijklmnopqrstuuJ4Q0pZb3e1v2Xx6yE7cH9mN0kL1oP2q';

function base() {
  return {
    HOUSEHOLD_USERNAME: 'household',
    HOUSEHOLD_PASSWORD_HASH: HASH,
    SESSION_SECRET: randomBytes(32).toString('base64'),
    MONGODB_URI: 'mongodb+srv://cluster0.example.invalid/',
    PUBLIC_BASE_URL: 'https://finance.example.test',
  };
}

describe('parseServerEnv', () => {
  it('normalizes the public URL to a bare origin', () => {
    const env = parseServerEnv({ ...base(), PUBLIC_BASE_URL: 'https://finance.example.test/' });
    expect(env.publicOrigin).toBe('https://finance.example.test');
  });

  it('defaults the database name', () => {
    expect(parseServerEnv(base()).mongoDb).toBe('finance');
  });

  it('requires https for a non-local public URL', () => {
    expect(() =>
      parseServerEnv({ ...base(), PUBLIC_BASE_URL: 'http://finance.example.test' }),
    ).toThrow(/PUBLIC_BASE_URL/);
  });

  it('rejects a short session secret', () => {
    expect(() =>
      parseServerEnv({ ...base(), SESSION_SECRET: randomBytes(16).toString('base64') }),
    ).toThrow(/SESSION_SECRET/);
  });

  it('rejects a password hash that is not bcrypt', () => {
    expect(() => parseServerEnv({ ...base(), HOUSEHOLD_PASSWORD_HASH: 'plaintext' })).toThrow(
      /HOUSEHOLD_PASSWORD_HASH/,
    );
  });

  it('allows this deployment and branch URLs as origins on a Vercel preview', () => {
    const env = parseServerEnv({
      ...base(),
      PUBLIC_BASE_URL: undefined,
      VERCEL_ENV: 'preview',
      VERCEL_URL: 'finance-abc123-household.vercel.app',
      VERCEL_BRANCH_URL: 'finance-git-main-household.vercel.app',
    });
    expect(env.publicOrigin).toBe('https://finance-git-main-household.vercel.app');
    expect(env.allowedOrigins).toEqual([
      'https://finance-git-main-household.vercel.app',
      'https://finance-abc123-household.vercel.app',
    ]);
  });

  it('uses the production domain in production when PUBLIC_BASE_URL is unset', () => {
    const env = parseServerEnv({
      ...base(),
      PUBLIC_BASE_URL: undefined,
      VERCEL_ENV: 'production',
      VERCEL_URL: 'finance-abc123-household.vercel.app',
      VERCEL_PROJECT_PRODUCTION_URL: 'finance-household.vercel.app',
    });
    expect(env.publicOrigin).toBe('https://finance-household.vercel.app');
    expect(env.allowedOrigins).toContain('https://finance-household.vercel.app');
    expect(env.allowedOrigins).toContain('https://finance-abc123-household.vercel.app');
  });

  it('prefers PUBLIC_BASE_URL and still allows the Vercel URLs', () => {
    const env = parseServerEnv({ ...base(), VERCEL_URL: 'finance-abc123-household.vercel.app' });
    expect(env.publicOrigin).toBe('https://finance.example.test');
    expect(env.allowedOrigins).toEqual([
      'https://finance.example.test',
      'https://finance-abc123-household.vercel.app',
    ]);
  });

  it('uses http://localhost under `vercel dev`', () => {
    const env = parseServerEnv({
      ...base(),
      PUBLIC_BASE_URL: undefined,
      VERCEL_ENV: 'development',
      VERCEL_URL: 'localhost:3000',
    });
    expect(env.publicOrigin).toBe('http://localhost:3000');
    expect(env.allowedOrigins).toEqual(['http://localhost:3000']);
  });

  it('does not accept a localhost URL outside development', () => {
    expect(() =>
      parseServerEnv({
        ...base(),
        PUBLIC_BASE_URL: undefined,
        VERCEL_ENV: 'production',
        VERCEL_URL: 'localhost:3000',
      }),
    ).toThrow(/PUBLIC_BASE_URL/);
  });

  it('ignores a malformed Vercel host instead of trusting it', () => {
    const env = parseServerEnv({ ...base(), VERCEL_URL: 'evil.example/path' });
    expect(env.allowedOrigins).toEqual(['https://finance.example.test']);
  });

  it('fails when no public URL can be determined', () => {
    expect(() => parseServerEnv({ ...base(), PUBLIC_BASE_URL: undefined })).toThrow(
      /PUBLIC_BASE_URL/,
    );
  });

  it('names missing variables without echoing any values', () => {
    const env = base();
    let message = '';
    try {
      parseServerEnv({ ...env, MONGODB_URI: undefined, SESSION_SECRET: 'short' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/MONGODB_URI/);
    expect(message).toMatch(/SESSION_SECRET/);
    expect(message).not.toContain('short');
    expect(message).not.toContain(env.HOUSEHOLD_PASSWORD_HASH);
  });
});
