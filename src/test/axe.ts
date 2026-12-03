/**
 * Runs axe-core on a rendered screen and fails with a readable list of violations.
 * Color contrast is skipped here because jsdom has no layout or computed colors; contrast is
 * covered by src/styles/tokens.test.ts (every text token on every background, both themes).
 */
import axe from 'axe-core';
import { expect } from 'vitest';

export async function expectNoAxeViolations(container: Element): Promise<void> {
  const results = await axe.run(container, {
    rules: { 'color-contrast': { enabled: false } },
  });
  const problems = results.violations.map(
    (v) => `${v.id}: ${v.help} (${String(v.nodes.length)}) e.g. ${v.nodes[0]?.html ?? ''}`,
  );
  expect(problems).toEqual([]);
}
