/**
 * The browser's only way to call the API. Same-origin JSON requests (the session cookie rides
 * along automatically); responses are validated with the shared Zod schemas before use.
 */
import type { z } from 'zod';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Seconds to wait, from a 429's Retry-After header. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const FALLBACK: Record<number, string> = {
  401: 'Sign in to continue.',
  429: 'Too many attempts. Try again later.',
};

interface Options<T> {
  method?: 'GET' | 'POST';
  body?: unknown;
  /** Validates a successful response. Omit when the body doesn't matter. */
  schema?: z.ZodType<T>;
}

/** Called on any 401, so the app can return to the sign-in screen. */
let onUnauthorized: (() => void) | undefined;
export function setUnauthorizedHandler(handler: (() => void) | undefined): void {
  onUnauthorized = handler;
}

/** For requests made outside api() (file downloads): treat a 401 the same way. */
export function reportUnauthorized(): void {
  onUnauthorized?.();
}

export async function api<T = unknown>(path: string, options: Options<T> = {}): Promise<T> {
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: options.body === undefined ? {} : { 'content-type': 'application/json' },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
  } catch {
    throw new ApiError(0, "Can't reach the app. Check your connection and try again.");
  }

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const serverMessage =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof payload.error === 'string'
        ? payload.error
        : null;
    const retry = Number(res.headers.get('retry-after'));
    if (res.status === 401) onUnauthorized?.();
    throw new ApiError(
      res.status,
      serverMessage ?? FALLBACK[res.status] ?? 'Something went wrong. Try again.',
      Number.isFinite(retry) && retry > 0 ? retry : null,
    );
  }
  if (!options.schema) return payload as T;
  const parsed = options.schema.safeParse(payload);
  if (!parsed.success) throw new ApiError(res.status, 'The app got an answer it did not expect.');
  return parsed.data;
}
