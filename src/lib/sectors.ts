/**
 * Sectors from the SEC's industry code (SIC), for ranking a stock against its own sector. The
 * SEC files every company under one four-digit code (on its EDGAR company page); these ranges
 * group the codes into eleven sectors, first match wins. The table is in docs/SHARES_SPEC.md so
 * any stock's sector can be checked by hand. Pure.
 */

export const SECTORS = [
  'Energy',
  'Materials',
  'Industrials',
  'Consumer discretionary',
  'Consumer staples',
  'Health care',
  'Financials',
  'Technology',
  'Communication',
  'Utilities',
  'Other',
] as const;
export type Sector = (typeof SECTORS)[number];

/** [first code, last code, sector], in the order they're checked. */
export const SIC_RANGES: readonly (readonly [number, number, Sector])[] = [
  // Specific codes first, where a wider range below would place them otherwise.
  [2830, 2836, 'Health care'], // drugs, biological products
  [2840, 2844, 'Consumer staples'], // soap, detergents, cosmetics
  [3570, 3579, 'Technology'], // computers and office machines
  [3630, 3639, 'Consumer discretionary'], // household appliances
  [3660, 3699, 'Technology'], // communications equipment, semiconductors, components
  [3710, 3716, 'Consumer discretionary'], // motor vehicles
  [3841, 3851, 'Health care'], // medical instruments and supplies
  [4610, 4619, 'Energy'], // pipelines
  [5122, 5122, 'Health care'], // drug wholesale
  [5140, 5149, 'Consumer staples'], // grocery wholesale
  [5311, 5399, 'Consumer staples'], // department, variety and warehouse stores
  [5400, 5499, 'Consumer staples'], // food stores
  [5912, 5912, 'Consumer staples'], // drug stores
  [7370, 7379, 'Technology'], // software and computer services
  [7810, 7841, 'Communication'], // film, television, video
  // Then the broad ranges.
  [100, 999, 'Consumer staples'], // agriculture
  [1000, 1299, 'Materials'], // metal and coal mining
  [1300, 1399, 'Energy'], // oil and gas
  [1400, 1499, 'Materials'], // quarrying
  [1500, 1799, 'Industrials'], // construction
  [2000, 2199, 'Consumer staples'], // food, drink, tobacco
  [2200, 2399, 'Consumer discretionary'], // textiles, clothing
  [2400, 2499, 'Materials'], // lumber
  [2500, 2599, 'Consumer discretionary'], // furniture
  [2600, 2699, 'Materials'], // paper
  [2700, 2799, 'Communication'], // publishing
  [2800, 2899, 'Materials'], // chemicals
  [2900, 2999, 'Energy'], // petroleum refining
  [3000, 3199, 'Consumer discretionary'], // rubber, plastics, leather goods
  [3200, 3399, 'Materials'], // stone, glass, metals
  [3400, 3999, 'Industrials'], // machinery, equipment, instruments
  [4000, 4799, 'Industrials'], // transport
  [4800, 4899, 'Communication'], // telecoms, broadcasting
  [4900, 4999, 'Utilities'], // electric, gas, water
  [5000, 5199, 'Industrials'], // wholesale
  [5200, 5999, 'Consumer discretionary'], // retail, restaurants
  [6000, 6799, 'Financials'], // banks, insurers, brokers, property trusts
  [7000, 7099, 'Consumer discretionary'], // hotels
  [7200, 7299, 'Consumer discretionary'], // personal services
  [7300, 7399, 'Industrials'], // business services
  [7500, 7599, 'Consumer discretionary'], // car services
  [7900, 7999, 'Consumer discretionary'], // amusement and recreation
  [8000, 8099, 'Health care'], // health services
  [8700, 8799, 'Industrials'], // engineering and management services
];

/** The sector for an SEC industry code; null when the code isn't known yet or the SEC has none. */
export function sectorOf(sic: number | null | undefined): Sector | null {
  if (sic === null || sic === undefined) return null;
  return SIC_RANGES.find(([a, b]) => sic >= a && sic <= b)?.[2] ?? 'Other';
}
