/**
 * public/sw.js, run in a stand-in service worker scope: what it keeps on the device, and what it
 * must never touch (API answers, other sites).
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORIGIN = 'https://app.test';
const code = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

interface Req {
  url: string;
  method: string;
  mode: string;
}
type Handler = (event: unknown) => void;

class FakeCache {
  readonly entries = new Map<string, Response>();
  keys() {
    return Promise.resolve([...this.entries.keys()].map((url) => ({ url })));
  }
  match(req: string | { url: string }) {
    const url = typeof req === 'string' ? new URL(req, ORIGIN).href : req.url;
    return Promise.resolve(this.entries.get(url)?.clone());
  }
  put(req: { url: string }, res: Response) {
    this.entries.set(req.url, res);
    return Promise.resolve();
  }
  delete(req: { url: string }) {
    return Promise.resolve(this.entries.delete(req.url));
  }
  async addAll(urls: string[]) {
    for (const u of urls) {
      const href = new URL(u, ORIGIN).href;
      this.entries.set(href, await network(href));
    }
  }
}

let stores: Map<string, FakeCache>;
let listeners: Map<string, Handler>;
let online: boolean;
let network: (url: string) => Promise<Response>;
let fetchSpy: ReturnType<typeof vi.fn>;
let scope: { skipWaiting: ReturnType<typeof vi.fn>; claim: ReturnType<typeof vi.fn> };

const caches = {
  open: (name: string) => {
    if (!stores.has(name)) stores.set(name, new FakeCache());
    return Promise.resolve(stores.get(name));
  },
  keys: () => Promise.resolve([...stores.keys()]),
  delete: (name: string) => Promise.resolve(stores.delete(name)),
  match: async (req: string) => {
    for (const c of stores.values()) {
      const hit = await c.match(req);
      if (hit) return hit;
    }
    return undefined;
  },
};

function load() {
  stores = new Map();
  listeners = new Map();
  online = true;
  network = (url) =>
    online
      ? Promise.resolve(
          new Response(`body of ${new URL(url).pathname}`, {
            status: url.endsWith('/missing.js') ? 404 : 200,
          }),
        )
      : Promise.reject(new TypeError('offline'));
  fetchSpy = vi.fn((req: string | Req) => network(typeof req === 'string' ? req : req.url));
  scope = { skipWaiting: vi.fn(() => Promise.resolve()), claim: vi.fn(() => Promise.resolve()) };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Handler) => listeners.set(type, fn),
    skipWaiting: scope.skipWaiting,
    clients: { claim: scope.claim },
  };
  runInNewContext(code, { self, caches, fetch: fetchSpy, URL, Response, Promise });
}

async function lifecycle(type: 'install' | 'activate') {
  let wait: Promise<unknown> = Promise.resolve();
  listeners.get(type)?.({ waitUntil: (p: Promise<unknown>) => (wait = p) });
  await wait;
}

/** Dispatch a fetch: the response the worker gave, or null when it let the browser handle it. */
async function request(path: string, init: Partial<Req> = {}) {
  const given: { answer: Promise<Response> | null } = { answer: null };
  const req: Req = { url: new URL(path, ORIGIN).href, method: 'GET', mode: 'cors', ...init };
  listeners.get('fetch')?.({
    request: req,
    respondWith: (p: Promise<Response>) => (given.answer = p),
  });
  return given.answer ? await given.answer : null;
}

const cached = () => [...(stores.get('finance-v1')?.entries.keys() ?? [])];

beforeEach(load);

describe('the service worker', () => {
  it('keeps the offline page and theme script at install, and takes over at once', async () => {
    await lifecycle('install');
    expect(cached()).toEqual([`${ORIGIN}/offline.html`, `${ORIGIN}/theme.js`]);
    expect(scope.skipWaiting).toHaveBeenCalled();
  });

  it("deletes an older version's cache when it activates", async () => {
    stores.set('finance-v0', new FakeCache());
    await lifecycle('install');
    await lifecycle('activate');
    expect([...stores.keys()]).toEqual(['finance-v1']);
    expect(scope.claim).toHaveBeenCalled();
  });

  it('never handles API answers, other sites or anything but GET', async () => {
    expect(await request('/api/data?months=2026-11')).toBeNull();
    expect(await request('/api/data', { mode: 'navigate' })).toBeNull();
    expect(await request('https://cdn.plaid.com/link/v2/stable/link-initialize.js')).toBeNull();
    expect(await request('/assets/index-abc.js', { method: 'POST' })).toBeNull();
    expect(await request('/icons/icon-192.png')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(cached()).toEqual([]);
  });

  it('opens the app page from the network, and the offline page without one', async () => {
    await lifecycle('install');
    const live = await request('/review', { mode: 'navigate' });
    expect(await live?.text()).toBe('body of /review');
    online = false;
    const offline = await request('/review', { mode: 'navigate' });
    expect(await offline?.text()).toBe('body of /offline.html');
    // The page itself is never stored: a deploy shows up on the next open.
    expect(cached()).not.toContain(`${ORIGIN}/review`);
  });

  it('keeps built files after the first load, but not a failed one', async () => {
    expect(await (await request('/assets/index-abc.js'))?.text()).toBe(
      'body of /assets/index-abc.js',
    );
    online = false;
    expect(await (await request('/assets/index-abc.js'))?.text()).toBe(
      'body of /assets/index-abc.js',
    );
    online = true;
    expect((await request('/assets/missing.js'))?.status).toBe(404);
    expect(cached()).toEqual([`${ORIGIN}/assets/index-abc.js`]);
  });

  it('keeps only the newest 40 built files, and never trims the offline page', async () => {
    await lifecycle('install');
    for (let i = 0; i < 45; i++) await request(`/assets/chunk-${String(i)}.js`);
    const kept = cached();
    expect(kept.filter((u) => u.includes('/assets/'))).toHaveLength(40);
    expect(kept).not.toContain(`${ORIGIN}/assets/chunk-0.js`);
    expect(kept).toContain(`${ORIGIN}/assets/chunk-44.js`);
    expect(kept).toContain(`${ORIGIN}/offline.html`);
  });
});
