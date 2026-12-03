/**
 * Appearance: System (default), Light or Dark. A per-device preference kept in localStorage,
 * never synced. /theme.js applies it before first paint; this module changes it at runtime.
 */
export type Appearance = 'system' | 'light' | 'dark';

/** Must match the key in public/theme.js. */
export const APPEARANCE_KEY = 'appearance';

export function readAppearance(): Appearance {
  try {
    const saved = window.localStorage.getItem(APPEARANCE_KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch {
    return 'system';
  }
}

/** Apply now and remember on this device. "System" removes the override. */
export function setAppearance(appearance: Appearance): void {
  const root = document.documentElement;
  if (appearance === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', appearance);
  try {
    if (appearance === 'system') window.localStorage.removeItem(APPEARANCE_KEY);
    else window.localStorage.setItem(APPEARANCE_KEY, appearance);
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}
