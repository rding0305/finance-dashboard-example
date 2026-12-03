/**
 * Server configuration, validated once. Error messages name the variables that are wrong but
 * never include their values, because startup errors end up in logs.
 */
import { z } from 'zod';

const BCRYPT_HASH = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

const base64Key = (minBytes: number) =>
  z.string().refine((v) => Buffer.from(v, 'base64').length >= minBytes, {
    message: `must be at least ${minBytes} bytes, base64-encoded`,
  });

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

const envSchema = z.object({
  HOUSEHOLD_USERNAME: z.string().min(1).max(64),
  HOUSEHOLD_PASSWORD_HASH: z.string().regex(BCRYPT_HASH),
  SESSION_SECRET: base64Key(32),
  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//),
  MONGODB_DB: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,38}$/)
    .default('finance'),
  PUBLIC_BASE_URL: z
    .url()
    .refine((v) => {
      const u = new URL(v);
      return u.protocol === 'https:' || (u.protocol === 'http:' && isLocalHost(u.hostname));
    }, 'must be https (http only for localhost)')
    .optional(),
  // System variables Vercel sets on every deployment (hostnames, no scheme).
  VERCEL_ENV: z.string().optional(),
  VERCEL_URL: z.string().optional(),
  VERCEL_BRANCH_URL: z.string().optional(),
  VERCEL_PROJECT_PRODUCTION_URL: z.string().optional(),
});

export interface ServerEnv {
  username: string;
  passwordHash: string;
  sessionSecret: Uint8Array;
  mongoUri: string;
  mongoDb: string;
  /** The app's canonical origin (used to build the Plaid webhook URL). */
  publicOrigin: string;
  /** Every origin our own pages may be served from; writes must come from one of these. */
  allowedOrigins: string[];
}

const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/** https origin for a Vercel-provided hostname, or undefined if absent or malformed. */
function vercelOrigin(host: string | undefined): string | undefined {
  return host && HOSTNAME.test(host) ? `https://${host.toLowerCase()}` : undefined;
}

const LOCAL_DEV_HOST = /^localhost:\d{1,5}$/;

/** `vercel dev` sets VERCEL_URL to localhost:<port>; only honored in the development environment. */
function localDevOrigin(
  vercelEnv: string | undefined,
  host: string | undefined,
): string | undefined {
  return vercelEnv === 'development' && host && LOCAL_DEV_HOST.test(host)
    ? `http://${host}`
    : undefined;
}

function fail(names: string[]): never {
  throw new Error(`Invalid or missing environment variables: ${names.join(', ')}`);
}

/** Parse and normalize the server environment. Throws listing only the offending variable names. */
export function parseServerEnv(env: Readonly<Record<string, string | undefined>>): ServerEnv {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    fail([...new Set(parsed.error.issues.map((i) => String(i.path[0])))].sort());
  }
  const e = parsed.data;
  const deployment = vercelOrigin(e.VERCEL_URL) ?? localDevOrigin(e.VERCEL_ENV, e.VERCEL_URL);
  const branch = vercelOrigin(e.VERCEL_BRANCH_URL);
  const production = vercelOrigin(e.VERCEL_PROJECT_PRODUCTION_URL);

  const publicOrigin = e.PUBLIC_BASE_URL
    ? new URL(e.PUBLIC_BASE_URL).origin
    : e.VERCEL_ENV === 'production'
      ? (production ?? deployment)
      : (branch ?? deployment);
  if (!publicOrigin) fail(['PUBLIC_BASE_URL']);

  const allowedOrigins = [
    ...new Set(
      [publicOrigin, branch, deployment, production].filter((o): o is string => o !== undefined),
    ),
  ];

  return {
    username: e.HOUSEHOLD_USERNAME,
    passwordHash: e.HOUSEHOLD_PASSWORD_HASH,
    sessionSecret: Buffer.from(e.SESSION_SECRET, 'base64'),
    mongoUri: e.MONGODB_URI,
    mongoDb: e.MONGODB_DB,
    publicOrigin,
    allowedOrigins,
  };
}
