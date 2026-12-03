/**
 * A fake `fetch` for screen tests: each "METHOD /path" maps to a handler returning a status and
 * JSON body. Records every call so tests can check what the app sent.
 */
import { vi } from 'vitest';

export interface FakeReply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

type Handler = (body: unknown, query: URLSearchParams) => FakeReply | Promise<FakeReply>;

export function fakeApi(routes: Record<string, Handler>) {
  const calls: { route: string; body: unknown; query: URLSearchParams }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(url, 'https://app.test');
    const route = `${init?.method ?? 'GET'} ${parsed.pathname}`;
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ route, body, query: parsed.searchParams });
    const handler = routes[route];
    if (!handler) throw new Error(`No fake for ${route}`);
    const reply = await handler(body, parsed.searchParams);
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json', ...reply.headers },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

/** A complete /api/data reply for screen tests; override only what a test cares about. */
export function dataBody(overrides: Record<string, unknown> = {}) {
  return {
    sandbox: false,
    banks: [],
    accounts: [],
    categories: [
      { key: 'FOOD_AND_DRINK', name: 'Food & drink', kind: 'spending' },
      { key: 'TRAVEL', name: 'Travel', kind: 'spending' },
      { key: 'OTHER', name: 'Other', kind: 'spending' },
      { key: 'INCOME', name: 'Income', kind: 'income' },
    ],
    rules: [],
    months: ['2026-10', '2026-11'],
    transactions: [],
    budgets: { '2026-10': {}, '2026-11': {} },
    budgetsByOwner: {},
    unusualThresholdCents: 20000,
    lastBackupAt: '2026-11-20T12:00:00.000Z',
    people: null,
    savingsOrders: { joint: [], p1: [], p2: [] },
    plans: [],
    log: [],
    reports: [],
    ...overrides,
  };
}
