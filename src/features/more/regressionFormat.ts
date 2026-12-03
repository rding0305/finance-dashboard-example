/** Number display and the alpha slider's scale for the Regression Explorer. */

/** Up to 4 significant digits, whole numbers from 1,000 up grouped: "0.0123", "14.27", "1,234". */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  const text =
    abs >= 1000
      ? Math.round(abs).toLocaleString('en-US')
      : abs.toLocaleString('en-US', { maximumSignificantDigits: 4 });
  return v < 0 && text !== '0' ? `−${text}` : text;
}

/*
 * Alpha slider: position 0 is no penalty, positions 1–60 run from 0.001 to 1,000 on a log scale
 * (a penalty matters by its order of magnitude). The number box beside it takes any value.
 */
export const ALPHA_TOP = 60;

export function alphaAt(position: number): number {
  if (position <= 0) return 0;
  return Number((10 ** (-3 + ((position - 1) * 6) / (ALPHA_TOP - 1))).toPrecision(2));
}

export function alphaPosition(alpha: number): number {
  if (!(alpha > 0)) return 0;
  const p = Math.round(((Math.log10(alpha) + 3) * (ALPHA_TOP - 1)) / 6) + 1;
  return Math.max(1, Math.min(ALPHA_TOP, p));
}

/** A typed decimal ("0.5", ".5", "1e-3"); NaN for anything else, hex and blanks included. */
export function parseDecimal(text: string): number {
  const t = text.trim();
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : Number.NaN;
}
