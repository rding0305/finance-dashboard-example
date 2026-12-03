import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('api/ layout', () => {
  it('has no test files where Vercel would deploy them as functions', () => {
    // Every file directly in api/ (outside folders starting with "_") becomes a public function.
    const apiDir = fileURLToPath(new URL('..', import.meta.url));
    const deployed = readdirSync(apiDir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name);
    expect(deployed.filter((name) => name.endsWith('.test.ts'))).toEqual([]);
  });
});
