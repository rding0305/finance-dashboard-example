import { describe, expect, it } from 'vitest';
import { SECTORS, SIC_RANGES, sectorOf } from './sectors';

describe('sectorOf', () => {
  it('places well-known companies by their SEC industry code', () => {
    expect(sectorOf(3571)).toBe('Technology'); // electronic computers
    expect(sectorOf(3674)).toBe('Technology'); // semiconductors
    expect(sectorOf(7372)).toBe('Technology'); // prepackaged software
    expect(sectorOf(2834)).toBe('Health care'); // pharmaceutical preparations
    expect(sectorOf(2840)).toBe('Consumer staples'); // soap and detergents, not chemicals
    expect(sectorOf(2911)).toBe('Energy'); // petroleum refining
    expect(sectorOf(4931)).toBe('Utilities');
    expect(sectorOf(6021)).toBe('Financials'); // national commercial banks
    expect(sectorOf(6798)).toBe('Financials'); // property trusts
    expect(sectorOf(5331)).toBe('Consumer staples'); // variety stores
    expect(sectorOf(5961)).toBe('Consumer discretionary'); // mail-order retail
    expect(sectorOf(7841)).toBe('Communication'); // video rental and streaming
    expect(sectorOf(7389)).toBe('Industrials'); // business services
    expect(sectorOf(3711)).toBe('Consumer discretionary'); // motor vehicles
    expect(sectorOf(3728)).toBe('Industrials'); // aircraft parts
  });

  it('is Other for a code no range covers, and blank when there is no code', () => {
    expect(sectorOf(9995)).toBe('Other');
    expect(sectorOf(null)).toBeNull();
    expect(sectorOf(undefined)).toBeNull();
  });

  it('only names known sectors, in ranges that run forwards', () => {
    for (const [a, b, s] of SIC_RANGES) {
      expect(a).toBeLessThanOrEqual(b);
      expect(SECTORS).toContain(s);
    }
  });
});
