/**
 * The score's settings (your labels by rank), kept in this browser. Read by the
 * Watchlist and the Regression Explorer's watchlist table, so both use the same score.
 */
import {
  DEFAULT_FACTOR_SETTINGS,
  factorSettingsSchema,
  type FactorSettings,
} from '../../lib/factorScore';

export const FACTOR_SETTINGS_KEY = 'shares-factor-settings';

/** The settings saved in this browser, or the defaults. */
export function readFactorSettings(): FactorSettings {
  try {
    const raw = window.localStorage.getItem(FACTOR_SETTINGS_KEY);
    if (!raw) return DEFAULT_FACTOR_SETTINGS;
    const parsed = factorSettingsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_FACTOR_SETTINGS;
  } catch {
    return DEFAULT_FACTOR_SETTINGS;
  }
}

export function writeFactorSettings(settings: FactorSettings): boolean {
  try {
    window.localStorage.setItem(FACTOR_SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
