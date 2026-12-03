/**
 * Pure planning logic for `npm run setup-env`. Decides which Vercel env vars to add, keep or
 * replace, and validates what the person types. The interactive CLI is scripts/setup-env.ts.
 */
import { randomBytes } from 'node:crypto';

export type Group = 'dev' | 'production';
export type Environment = 'development' | 'preview' | 'production';

export interface Target {
  environment: Environment;
  /** Sensitive values can't be read back from Vercel. Development values must stay readable. */
  sensitive: boolean;
}

export type Source = 'generated' | 'prompted' | 'fixed';
export type Action = 'add' | 'keep' | 'replace' | 'ask';

export interface PlanItem {
  name: string;
  source: Source;
  action: Action;
  /** Only for fixed values, which are not secret. */
  value?: string;
}

/** Encryption keys: replacing one makes every stored record unreadable, so never overwrite. */
const PERMANENT_KEYS = ['DATA_KEY_V1', 'ID_HMAC_KEY'] as const;
/** Rotating these signs everyone out (session) or needs Vercel to pick up the new cron secret. */
const ROTATABLE_SECRETS = ['SESSION_SECRET', 'CRON_SECRET'] as const;
const PROMPTED = [
  'HOUSEHOLD_USERNAME',
  'HOUSEHOLD_PASSWORD_HASH',
  'MONGODB_URI',
  'PLAID_CLIENT_ID',
  'PLAID_SECRET',
] as const;
const FIXED: Record<string, string> = { MONGODB_DB: 'finance', PLAID_ENV: 'sandbox' };

export function targetsFor(group: Group): Target[] {
  return group === 'dev'
    ? [
        { environment: 'development', sensitive: false },
        { environment: 'preview', sensitive: true },
      ]
    : [{ environment: 'production', sensitive: true }];
}

/** Decide what to do with each variable, given the names that already exist in the targets. */
export function planVariables(
  existing: ReadonlySet<string>,
  group: Group,
  options: { rotateSessionSecrets: boolean },
): PlanItem[] {
  const plan: PlanItem[] = [];
  for (const name of PERMANENT_KEYS) {
    plan.push({ name, source: 'generated', action: existing.has(name) ? 'keep' : 'add' });
  }
  for (const name of ROTATABLE_SECRETS) {
    const action = !existing.has(name) ? 'add' : options.rotateSessionSecrets ? 'replace' : 'keep';
    plan.push({ name, source: 'generated', action });
  }
  const prompted: string[] = [...PROMPTED];
  // Previews get their own URL from Vercel; only production needs a fixed public URL.
  if (group === 'production') prompted.push('PUBLIC_BASE_URL');
  for (const name of prompted) {
    plan.push({ name, source: 'prompted', action: existing.has(name) ? 'ask' : 'add' });
  }
  for (const [name, value] of Object.entries(FIXED)) {
    plan.push({ name, source: 'fixed', action: existing.has(name) ? 'keep' : 'add', value });
  }
  return plan;
}

/**
 * Generated secrets present in some targets but not others. Adding a fresh value to the missing
 * target would give dev and preview different keys for the same database (or a target with no
 * session secret at all), so the script stops instead.
 */
export function checkGeneratedConsistency(
  lists: ReadonlyMap<string, ReadonlySet<string>>,
  environments: readonly Environment[],
): string[] {
  return [...PERMANENT_KEYS, ...ROTATABLE_SECRETS].filter((name) => {
    const present = environments.filter((env) => lists.get(env)?.has(name) ?? false).length;
    return present > 0 && present < environments.length;
  });
}

/** Names set in any of the given environments. */
export function existingAcross(
  lists: ReadonlyMap<string, ReadonlySet<string>>,
  environments: readonly Environment[],
): Set<string> {
  const out = new Set<string>();
  for (const env of environments) for (const name of lists.get(env) ?? []) out.add(name);
  return out;
}

/** Null if acceptable: same rule as the server (https only). */
export function validatePublicUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname) return null;
  } catch {
    // fall through
  }
  return 'Enter a full https:// URL, e.g. https://your-app.vercel.app';
}

/** Null if acceptable, otherwise a message for the person. */
export function validatePassword(password: string): string | null {
  if (password.length < 12) return 'Use at least 12 characters. A few random words works well.';
  if (new TextEncoder().encode(password).length > 72) {
    return 'Keep it under 72 bytes; bcrypt ignores anything longer.';
  }
  return null;
}

/** The cluster host from a MongoDB URI, for confirmation. Never returns credentials. */
export function mongoHost(uri: string): string | null {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)/.exec(uri.trim());
  if (!match?.[1]) return null;
  // Credentials end at the LAST '@' (an unencoded '@' may appear inside the password).
  const authority = match[1];
  const host = authority.slice(authority.lastIndexOf('@') + 1).split(',')[0] ?? '';
  return /^[A-Za-z0-9.-]+(?::\d+)?$/.test(host) ? host : null;
}

/** Names per environment from `vercel env ls --json`. Values are ignored and never returned. */
export function parseEnvList(json: unknown): Map<string, Set<string>> {
  const items: unknown = Array.isArray(json) ? json : (json as { envs?: unknown } | null)?.envs;
  if (!Array.isArray(items)) {
    throw new Error('Could not read the Vercel env list. Stopping so nothing is overwritten.');
  }
  const lists = new Map<string, Set<string>>();
  for (const item of items as unknown[]) {
    const { key, target } = (item ?? {}) as { key?: unknown; target?: unknown };
    if (typeof key !== 'string') continue;
    const targets = Array.isArray(target) ? target : [target];
    for (const t of targets) {
      if (typeof t !== 'string') continue;
      let set = lists.get(t);
      if (!set) {
        set = new Set();
        lists.set(t, set);
      }
      set.add(key);
    }
  }
  return lists;
}

/** 32 random bytes, base64-encoded. */
export function generateKey(): string {
  return randomBytes(32).toString('base64');
}

/**
 * On Windows the Vercel CLI is a .cmd shim that must run through a shell, so every argument is
 * checked to be a plain token first. Values are never passed as arguments, only on stdin.
 */
export function assertSafeArgs(args: readonly string[]): void {
  for (const arg of args) {
    if (!/^[A-Za-z0-9_.,=-]+$/.test(arg)) throw new Error('Refusing to run an unsafe argument');
  }
}

export type PlaidEnvName = 'sandbox' | 'production';

/**
 * `--plaid=production|sandbox`: switch the Vercel Production environment between Plaid Sandbox
 * and Plaid Production (real banks). Null when the option is absent. It never touches dev or
 * preview, which stay on Sandbox so they can't use up the Trial plan's bank connections.
 */
export function parsePlaidSwitch(args: readonly string[]): PlaidEnvName | null | { error: string } {
  const values = args
    .filter((a) => a.startsWith('--plaid='))
    .map((a) => a.slice('--plaid='.length));
  if (values.length === 0) return null;
  const [value] = values;
  if (values.length > 1 || (value !== 'production' && value !== 'sandbox')) {
    return { error: 'Use --plaid=production or --plaid=sandbox, once.' };
  }
  if (args.some((a) => a.startsWith('--group=') && a !== '--group=production')) {
    return { error: 'The Plaid switch only changes production; dev and previews stay on Sandbox.' };
  }
  return value;
}

/**
 * What the switch writes, in order: the secret first, then PLAID_ENV. If the second write fails,
 * production is left with mismatched keys, which Plaid refuses (INVALID_API_KEYS): it fails
 * closed rather than talking to the wrong environment.
 */
export function plaidSwitchVariables(env: PlaidEnvName): { name: string; value?: string }[] {
  return [{ name: 'PLAID_SECRET' }, { name: 'PLAID_ENV', value: env }];
}

/** A Tiingo API token: letters and digits (Tiingo's are 40 hex characters). */
export function validateTiingoKey(value: string): string | null {
  return /^[A-Za-z0-9]{20,80}$/.test(value.trim())
    ? null
    : "That doesn't look like a Tiingo token (letters and digits, from tiingo.com > Account > API).";
}

/** The contact the SEC asks automated clients to send: an email address. */
export function validateContactEmail(value: string): string | null {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? null : 'Type an email address.';
}

/**
 * What `--shares` writes, production only: the Tiingo token (sensitive: it can't be read back)
 * and the SEC contact (not secret).
 */
export const SHARES_VARIABLES = [
  { name: 'TIINGO_API_KEY', sensitive: true },
  { name: 'SEC_CONTACT_EMAIL', sensitive: false },
] as const;
