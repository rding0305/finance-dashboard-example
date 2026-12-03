/**
 * The app's filing figures against the shared cases in appAgreement.fixture.json. The offline
 * panel (scripts/build_historical_panel.py) is held to the same file by its own tests, so the
 * historical panel and a stock's page show the same numbers. The file's score cases are the
 * panel's alone now: the app ranks by design M's score (designM.fixture.json holds that one to
 * the research code).
 */
import { describe, expect, it } from 'vitest';
import fixture from './appAgreement.fixture.json';
import { fundamentals } from './fundamentals';

describe('the app agrees with the shared cases', () => {
  for (const c of fixture.fundamentals) {
    it(`filing figures: ${c.name}`, () => {
      const f = fundamentals(c.filings, {
        asOf: fixture.asOf,
        close: c.close,
        splitsAfter: () => c.split,
        sic: c.sic,
      });
      expect({
        earningsYield: f.earningsYield,
        bookToMarket: f.bookToMarket,
        fcfYield: f.fcfYield,
        grossProfitability: f.grossProfitability,
        assetGrowth: f.assetGrowth,
      }).toEqual(c.expected);
    });
  }
});
