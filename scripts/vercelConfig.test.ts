import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface HeaderRule {
  source: string;
  headers: { key: string; value: string }[];
}
interface VercelConfig {
  headers: HeaderRule[];
  rewrites: { source: string; destination: string }[];
  crons: { path: string; schedule: string }[];
}

const config = JSON.parse(
  readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'),
) as VercelConfig;

function header(name: string): string {
  const all = config.headers.find((r) => r.source === '/(.*)');
  const value = all?.headers.find((h) => h.key.toLowerCase() === name.toLowerCase())?.value;
  if (value === undefined) throw new Error(`missing header ${name}`);
  return value;
}

function directive(name: string): string[] {
  const csp = header('Content-Security-Policy');
  const found = csp
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .find(([n]) => n === name);
  if (!found) throw new Error(`missing CSP directive ${name}`);
  return found.slice(1);
}

describe('vercel.json security headers', () => {
  it('applies a CSP to every path', () => {
    expect(header('Content-Security-Policy')).toBeTruthy();
  });

  it('never allows inline or eval scripts', () => {
    expect(directive('script-src')).not.toContain("'unsafe-inline'");
    expect(directive('script-src')).not.toContain("'unsafe-eval'");
    expect(directive('script-src')).toEqual([
      "'self'",
      'https://cdn.plaid.com/link/v2/stable/link-initialize.js',
    ]);
  });

  it('locks down framing, base URI, objects and forms', () => {
    expect(directive('frame-ancestors')).toEqual(["'none'"]);
    expect(directive('base-uri')).toEqual(["'none'"]);
    expect(directive('object-src')).toEqual(["'none'"]);
    expect(directive('form-action')).toEqual(["'self'"]);
  });

  it('only lets Plaid Link be framed', () => {
    expect(directive('frame-src')).toEqual(['https://cdn.plaid.com/']);
  });

  it('sends the standard hardening headers', () => {
    expect(header('Strict-Transport-Security')).toMatch(/max-age=\d{8,}/);
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect(header('Referrer-Policy')).toBe('no-referrer');
    expect(header('X-Frame-Options')).toBe('DENY');
    expect(header('Permissions-Policy')).toContain('camera=()');
  });

  it('routes /api/auth/<action> to the auth function', () => {
    expect(config.rewrites).toContainEqual({
      source: '/api/plaid-link/:action',
      destination: '/api/plaid-link?action=:action',
    });
    expect(config.rewrites).toContainEqual({
      source: '/api/auth/:action',
      destination: '/api/auth?action=:action',
    });
  });

  it('runs the nightly sync once a day at 08:00 UTC (3-4 am Eastern)', () => {
    expect(config.crons).toEqual([{ path: '/api/cron-sync', schedule: '0 8 * * *' }]);
  });
});
