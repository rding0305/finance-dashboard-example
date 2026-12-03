/**
 * Every text color must meet WCAG AA (4.5:1) on both backgrounds it can sit on, in both themes.
 * Reads tokens.css itself, so a palette change that breaks contrast fails the build.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

/** The variable values inside the first block whose selector matches. */
function block(selectorPattern: RegExp): Record<string, string> {
  const match = selectorPattern.exec(css);
  if (!match) throw new Error(`No block for ${String(selectorPattern)}`);
  const body = css.slice(match.index + match[0].length, css.indexOf('}', match.index));
  return Object.fromEntries(
    [...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1] ?? '', m[2] ?? '']),
  );
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const themes = {
  light: block(/:root\s*\{/),
  dark: block(/:root\[data-theme='dark'\]\s*\{/),
  'dark (system)': block(/:root:not\(\[data-theme='light'\]\)\s*\{/),
};

describe.each(Object.entries(themes))('%s theme', (_name, t) => {
  const texts = ['ink', 'ink-2', 'cobalt', 'pine', 'mulberry'];
  const backgrounds = ['mist', 'surface'];

  it.each(texts.flatMap((fg) => backgrounds.map((bg) => [fg, bg])))(
    '%s on %s meets AA',
    (fg, bg) => {
      expect(contrast(t[fg] ?? '', t[bg] ?? '')).toBeGreaterThanOrEqual(4.5);
    },
  );

  it('button text on Cobalt meets AA', () => {
    expect(contrast(t['on-cobalt'] ?? '', t['cobalt'] ?? '')).toBeGreaterThanOrEqual(4.5);
  });

  it('defines every token', () => {
    for (const name of [...texts, ...backgrounds, 'on-cobalt', 'hairline']) {
      expect(t[name], name).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe('dark definitions', () => {
  it('are identical whether chosen by the system or by the setting', () => {
    expect(themes['dark (system)']).toEqual(themes.dark);
  });
});
