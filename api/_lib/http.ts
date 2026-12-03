/**
 * Small helpers shared by every route: JSON responses, origin checks, bounded body parsing,
 * and the session gate. Handlers use the Web-standard Request/Response types.
 */
import type { z } from 'zod';
import { errorFields, log } from './log.js';
import { readCookie, SESSION_COOKIE, verifySessionToken } from './session.js';
import { readSettings } from './settings.js';
import type { RecordStore } from './store.js';

export type Handler = (req: Request) => Promise<Response>;

const DEFAULT_MAX_BODY = 16 * 1024;

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  const h = new Headers(headers);
  h.set('content-type', 'application/json; charset=utf-8');
  h.set('cache-control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers: h });
}

export const errors = {
  badOrigin: () => json(403, { error: 'Request blocked.' }),
  unauthorized: () => json(401, { error: 'Sign in to continue.' }),
  notFound: () => json(404, { error: 'Not found.' }),
  method: (allowed: string) => json(405, { error: 'Method not allowed.' }, { allow: allowed }),
  tooLarge: () => json(413, { error: 'Request is too large.' }),
  invalid: () => json(422, { error: 'Some fields are missing or invalid.' }),
  internal: () => json(500, { error: 'Something went wrong. Try again.' }),
};

/**
 * Writes must come from our own page. SameSite=Strict already blocks cross-site cookies; this is
 * the second, independent check.
 */
export function hasAllowedOrigin(req: Request, allowedOrigins: readonly string[]): boolean {
  const origin = req.headers.get('origin');
  return origin !== null && allowedOrigins.includes(origin);
}

export type ParseResult<T> = { ok: true; data: T } | { ok: false; response: Response };

/**
 * True when parsing failed. Use `if (failed(body)) return body.response;` rather than
 * `if (!body.ok)`: a type guard narrows even without strictNullChecks, and Vercel's build-time
 * type check runs without it (CI's strict check accepts both forms).
 */
export function failed<T>(result: ParseResult<T>): result is { ok: false; response: Response } {
  return !result.ok;
}

/**
 * Read a request body's exact bytes, stopping as soon as it exceeds maxBytes (returns null).
 * Streams chunk by chunk, so a body without Content-Length is never buffered past the cap.
 * The webhook hashes these raw bytes, so nothing here may decode or re-encode them.
 */
export async function readBodyCapped(req: Request, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > maxBytes) return null;
  if (!req.body) return Buffer.alloc(0);
  const reader = (req.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Read and validate a JSON body, rejecting oversized or malformed input without echoing it. */
export async function parseJsonBody<T>(
  req: Request,
  schema: z.ZodType<T>,
  maxBytes: number = DEFAULT_MAX_BODY,
): Promise<ParseResult<T>> {
  const bytes = await readBodyCapped(req, maxBytes);
  if (bytes === null) return { ok: false, response: errors.tooLarge() };
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, response: errors.invalid() };
  }
  const parsed = schema.safeParse(value);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, response: errors.invalid() };
}

export interface SessionDeps {
  sessionSecret: Uint8Array;
  store: RecordStore;
  now: () => Date;
}

/** True if the request carries a valid session whose epoch matches the stored one. */
export async function hasValidSession(req: Request, deps: SessionDeps): Promise<boolean> {
  const token = readCookie(req.headers.get('cookie'), SESSION_COOKIE);
  if (!token) return false;
  const epoch = await verifySessionToken(deps.sessionSecret, token, deps.now());
  if (epoch === null) return false;
  const settings = await readSettings(deps.store);
  return epoch === settings.sessionEpoch;
}

/** Wrap a handler so unexpected errors become a generic 500 and a sanitized log line. */
export function withErrorHandling(route: string, handler: Handler): Handler {
  return async (req) => {
    try {
      return await handler(req);
    } catch (error) {
      log.error('request.failed', { route, method: req.method, ...errorFields(error) });
      return errors.internal();
    }
  };
}
