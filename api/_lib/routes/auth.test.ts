import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeAuthHandler } from './auth.js';
import { loadKeyring } from '../crypto.js';
import { MemoryBackend } from '../memoryBackend.js';
import { MemoryCounters } from '../rateLimit.js';
import { RecordStore } from '../store.js';

const ORIGIN = 'https://finance.example.test';
const PREVIEW = 'https://finance-git-main.vercel.app';
const PASSWORD = 'correct horse battery staple';
// Cost 4 keeps tests fast; production hashes use cost 12.
const HASH = bcrypt.hashSync(PASSWORD, 4);

function setup() {
  let now = new Date('2026-11-23T12:00:00Z');
  const ring = loadKeyring({
    DATA_KEY_V1: randomBytes(32).toString('base64'),
    ID_HMAC_KEY: randomBytes(32).toString('base64'),
  });
  const compare = vi.fn((pw: string, hash: string) => bcrypt.compare(pw, hash));
  const handler = makeAuthHandler({
    config: {
      username: 'household',
      passwordHash: HASH,
      sessionSecret: randomBytes(32),
      allowedOrigins: [ORIGIN, PREVIEW],
    },
    store: new RecordStore(new MemoryBackend(), ring, () => now),
    counters: new MemoryCounters(),
    ring,
    now: () => now,
    compare,
  });
  return {
    handler,
    compare,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
  };
}

function post(
  action: string,
  body?: unknown,
  init: { ip?: string | null; cookie?: string; origin?: string | null } = {},
) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (init.ip !== null) headers.set('x-real-ip', init.ip ?? '203.0.113.7');
  if (init.origin !== null) headers.set('origin', init.origin ?? ORIGIN);
  if (init.cookie) headers.set('cookie', init.cookie);
  return new Request(`${ORIGIN}/api/auth?action=${action}`, {
    method: 'POST',
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function get(action: string, cookie?: string) {
  return new Request(`${ORIGIN}/api/auth?action=${action}`, {
    headers: cookie ? { cookie } : {},
  });
}

function sessionCookie(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  const pair = set.split(';')[0] ?? '';
  if (!pair.startsWith('__Host-session=')) throw new Error('no session cookie');
  return pair;
}

const good = { username: 'household', password: PASSWORD };

describe('login', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('sets a hardened session cookie and never returns the token in the body', async () => {
    const res = await t.handler(post('login', good));
    expect(res.status).toBe(200);
    const set = res.headers.get('set-cookie') ?? '';
    expect(set).toMatch(/^__Host-session=/);
    expect(set).toMatch(/; HttpOnly/);
    expect(set).toMatch(/; Secure/);
    expect(set).toMatch(/; SameSite=Strict/);
    expect(set).toMatch(/; Path=\//);
    expect(set).not.toMatch(/Domain=/i);
    const token = sessionCookie(res).split('=')[1] ?? '';
    expect(await res.text()).not.toContain(token);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('rejects a wrong password with a generic message', async () => {
    const res = await t.handler(post('login', { ...good, password: 'nope' }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Wrong username or password.' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('logs whether the client address was known, never the address itself', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await t.handler(post('login', { ...good, password: 'nope' }, { ip: '198.51.100.23' }));
      await t.handler(post('login', { ...good, password: 'nope' }, { ip: null }));
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ event: 'login.failed', ipKnown: true });
      expect(JSON.parse(lines[1] ?? '{}')).toMatchObject({ event: 'login.failed', ipKnown: false });
      expect(lines.join('\n')).not.toContain('198.51.100.23');
    } finally {
      warn.mockRestore();
    }
  });

  it('treats an empty x-real-ip as unknown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await t.handler(post('login', { ...good, password: 'nope' }, { ip: '  ' }));
      expect(JSON.parse(String(warn.mock.calls[0]?.[0] ?? '{}'))).toMatchObject({
        event: 'login.failed',
        ipKnown: false,
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('records ipKnown on rate-limit log lines too', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (let i = 0; i < 6; i++) {
        await t.handler(post('login', { ...good, password: 'nope' }, { ip: null }));
      }
      const last = JSON.parse(String(warn.mock.calls.at(-1)?.[0] ?? '{}')) as unknown;
      expect(last).toMatchObject({ event: 'login.rate_limited', ipKnown: false });
    } finally {
      warn.mockRestore();
    }
  });

  it('still runs bcrypt for an unknown username, so timing does not reveal it', async () => {
    const res = await t.handler(post('login', { ...good, username: 'someone-else' }));
    expect(res.status).toBe(401);
    expect(t.compare).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ error: 'Wrong username or password.' });
  });

  it('blocks the 6th failed attempt from one address, even with the right password', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await t.handler(post('login', { ...good, password: 'x' }))).status).toBe(401);
    }
    const res = await t.handler(post('login', good));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('holds the limit when many attempts arrive at the same moment', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => t.handler(post('login', { ...good, password: 'x' }))),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(15);
    expect(t.compare).toHaveBeenCalledTimes(5);
  });

  it('does not count a successful login against the limit', async () => {
    for (let i = 0; i < 4; i++) await t.handler(post('login', { ...good, password: 'x' }));
    for (let i = 0; i < 3; i++) expect((await t.handler(post('login', good))).status).toBe(200);
    expect((await t.handler(post('login', { ...good, password: 'x' }))).status).toBe(401);
    expect((await t.handler(post('login', good))).status).toBe(429);
  });

  it('does not let one blocked address use up the shared limit', async () => {
    for (let i = 0; i < 30; i++) await t.handler(post('login', { ...good, password: 'x' }));
    const res = await t.handler(post('login', good, { ip: '192.0.2.50' }));
    expect(res.status).toBe(200);
  });

  it('ignores X-Forwarded-For, so a client cannot pick its own address', async () => {
    for (let i = 0; i < 5; i++) {
      const req = post('login', { ...good, password: 'x' });
      req.headers.set('x-forwarded-for', `198.51.100.${i}`);
      await t.handler(req);
    }
    const req = post('login', good);
    req.headers.set('x-forwarded-for', '198.51.100.99');
    expect((await t.handler(req)).status).toBe(429);
  });

  it('allows attempts again once the 15-minute window passes', async () => {
    for (let i = 0; i < 5; i++) await t.handler(post('login', { ...good, password: 'x' }));
    t.advance(15 * 60 * 1000 + 1);
    expect((await t.handler(post('login', good))).status).toBe(200);
  });

  it('blocks everyone after 20 failures from many addresses', async () => {
    for (let i = 0; i < 20; i++) {
      await t.handler(post('login', { ...good, password: 'x' }, { ip: `198.51.100.${i}` }));
    }
    const res = await t.handler(post('login', good, { ip: '192.0.2.1' }));
    expect(res.status).toBe(429);
  });

  it('rejects a request from another origin', async () => {
    const res = await t.handler(post('login', good, { origin: 'https://evil.example' }));
    expect(res.status).toBe(403);
  });

  it('accepts any of the allowed origins, such as a preview URL', async () => {
    const res = await t.handler(post('login', good, { origin: PREVIEW }));
    expect(res.status).toBe(200);
  });

  it('rejects a lookalike origin that only starts with an allowed one', async () => {
    const res = await t.handler(post('login', good, { origin: `${ORIGIN}.evil.example` }));
    expect(res.status).toBe(403);
  });

  it('rejects a write with no Origin header', async () => {
    const res = await t.handler(post('login', good, { origin: null }));
    expect(res.status).toBe(403);
  });

  it('rejects malformed input without echoing it', async () => {
    const res = await t.handler(post('login', { username: 'household', password: 42 }));
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain('42');
  });

  it('rejects an oversized body', async () => {
    const res = await t.handler(
      post('login', { username: 'household', password: 'x'.repeat(20_000) }),
    );
    expect(res.status).toBe(413);
  });

  it('only accepts POST', async () => {
    const res = await t.handler(get('login'));
    expect(res.status).toBe(405);
  });
});

describe('session, logout and log out everywhere', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('reports a valid session', async () => {
    const cookie = sessionCookie(await t.handler(post('login', good)));
    const res = await t.handler(get('session', cookie));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authenticated: true });
  });

  it('reports no session without a cookie', async () => {
    expect((await t.handler(get('session'))).status).toBe(401);
  });

  it('rejects a tampered token', async () => {
    const cookie = sessionCookie(await t.handler(post('login', good)));
    const tampered = cookie.slice(0, -2) + (cookie.endsWith('AA') ? 'BB' : 'AA');
    expect((await t.handler(get('session', tampered))).status).toBe(401);
  });

  it('expires sessions after 30 days', async () => {
    const cookie = sessionCookie(await t.handler(post('login', good)));
    t.advance(30 * 24 * 60 * 60 * 1000 + 1000);
    expect((await t.handler(get('session', cookie))).status).toBe(401);
  });

  it('logout clears the cookie', async () => {
    const res = await t.handler(post('logout'));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/^__Host-session=; .*Max-Age=0/);
  });

  it('log out everywhere ends every existing session', async () => {
    const phone = sessionCookie(await t.handler(post('login', good)));
    const laptop = sessionCookie(await t.handler(post('login', good)));
    const res = await t.handler(post('logout-all', undefined, { cookie: phone }));
    expect(res.status).toBe(200);
    expect((await t.handler(get('session', phone))).status).toBe(401);
    expect((await t.handler(get('session', laptop))).status).toBe(401);
    // A fresh login works again afterwards.
    const fresh = sessionCookie(await t.handler(post('login', good)));
    expect((await t.handler(get('session', fresh))).status).toBe(200);
  });

  it('log out everywhere requires a session', async () => {
    expect((await t.handler(post('logout-all'))).status).toBe(401);
  });

  it('returns 404 for an unknown action', async () => {
    expect((await t.handler(post('nope'))).status).toBe(404);
  });
});
