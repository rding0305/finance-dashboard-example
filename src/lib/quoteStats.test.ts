import designMFixture from './designM.fixture.json';
import type { FilingFacts } from './fundamentals.js';
import type { MarketFactors } from './marketFactors.js';
import { describe, expect, it } from 'vitest';
import {
  closeOnOrBefore,
  quarterlyEps,
  quoteStats,
  sinceMarks,
  ttmEpsOn,
  type DailyBar,
  type EpsFact,
} from './quoteStats.js';
import { addDays } from './shares.js';

/** One bar a day (weekends included, which is fine for the arithmetic). */
function bars(
  from: string,
  days: number,
  price: (i: number) => number,
  extra: Partial<Record<number, Partial<DailyBar>>> = {},
) {
  return Array.from({ length: days }, (_, i): DailyBar => ({
    date: addDays(from, i),
    close: price(i),
    adjClose: price(i),
    divCash: 0,
    splitFactor: 1,
    ...extra[i],
  }));
}

describe('quarterlyEps', () => {
  it('derives the fourth quarter from the year less its first nine months', () => {
    const facts: EpsFact[] = [
      { start: '2025-01-01', end: '2025-03-31', val: 1, filed: '2025-04-20' },
      { start: '2025-04-01', end: '2025-06-30', val: 1.1, filed: '2025-07-20' },
      { start: '2025-07-01', end: '2025-09-30', val: 1.2, filed: '2025-10-20' },
      { start: '2025-01-01', end: '2025-09-30', val: 3.3, filed: '2025-10-20' },
      { start: '2025-01-01', end: '2025-12-31', val: 4.6, filed: '2026-02-15' },
    ];
    const q = quarterlyEps(facts, []);
    expect(q.map((x) => [x.end, Math.round(x.eps * 100) / 100])).toEqual([
      ['2025-03-31', 1],
      ['2025-06-30', 1.1],
      ['2025-09-30', 1.2],
      ['2025-12-31', 1.3],
    ]);
    expect(ttmEpsOn(q, '2026-02-14')).toBeNull();
    expect(ttmEpsOn(q, '2026-03-01')).toBeCloseTo(4.6);
  });

  it('uses the latest filing of a period, and brings older filings to today’s shares after a split', () => {
    const facts: EpsFact[] = [
      { start: '2025-01-01', end: '2025-03-31', val: 10, filed: '2025-04-20' },
      { start: '2025-01-01', end: '2025-03-31', val: 12, filed: '2025-05-01' },
    ];
    const history = bars('2025-01-01', 400, () => 100, { 200: { splitFactor: 10 } });
    expect(quarterlyEps(facts, history)[0]?.eps).toBeCloseTo(1.2);
  });
});

describe('quarterlyEps and restatements', () => {
  it('counts a quarter as known from its first filing, using the latest figure', () => {
    const facts: EpsFact[] = [
      { start: '2024-01-01', end: '2024-03-31', val: 2, filed: '2024-04-25' },
      // Repeated as last year's comparison in the next year's first-quarter filing.
      { start: '2024-01-01', end: '2024-03-31', val: 2.1, filed: '2025-04-25' },
    ];
    const [q] = quarterlyEps(facts, []);
    expect(q).toEqual({ end: '2024-03-31', eps: 2.1, filed: '2024-04-25' });
  });
});

describe('ttmEpsOn', () => {
  const q = (end: string, eps = 1) => ({ end, eps, filed: end });
  it('needs four consecutive, recent quarters', () => {
    expect(ttmEpsOn([q('2025-03-31'), q('2025-06-30'), q('2025-09-30')], '2025-12-01')).toBeNull();
    // A gap: the fourth-newest quarter is a year before the newest.
    expect(
      ttmEpsOn([q('2024-09-30'), q('2025-03-31'), q('2025-06-30'), q('2025-09-30')], '2025-12-01'),
    ).toBeNull();
    const four = [q('2024-12-31'), q('2025-03-31'), q('2025-06-30'), q('2025-09-30')];
    expect(ttmEpsOn(four, '2025-12-01')).toBe(4);
    expect(ttmEpsOn(four, '2026-06-01')).toBeNull();
  });
});

describe('quoteStats', () => {
  const fetchedAt = '2026-11-28T08:00:00.000Z';

  it('works out the range, returns and dividends from the history', () => {
    // Six years of a price climbing from 100 by 0.01 a day, with a $1 dividend 30 days ago.
    const days = 6 * 366;
    const history = bars('2020-11-20', days, (i) => 100 + i * 0.01, {
      [days - 30]: { divCash: 1 },
    });
    const s = quoteStats({
      ticker: 'ABC',
      name: 'Abc Corp',
      bars: history,
      eps: null,
      earningsSetUp: false,
      fetchedAt,
    });
    const last = history[history.length - 1] ?? history[0];
    if (!last) throw new Error('no history');
    expect(s).toMatchObject({
      ticker: 'ABC',
      asOf: last.date,
      closeCents: Math.round(last.close * 100),
      dividend12mCents: 100,
      pe: { now: null, avg5y: null, note: 'not-set-up' },
    });
    expect(s?.yearHighCents).toBe(Math.round(last.close * 100));
    expect(s?.returnBps.y1).toBeGreaterThan(0);
    expect(s?.returnBps.y5).not.toBeNull();
  });

  it('has no 5-year return when the history is shorter', () => {
    const s = quoteStats({
      ticker: 'NEW',
      name: null,
      bars: bars('2025-01-01', 600, () => 10),
      eps: null,
      earningsSetUp: true,
      fetchedAt,
    });
    expect(s?.returnBps).toEqual({ y1: 0, y3: null, y5: null });
    expect(s?.pe.note).toBe('no-filings');
  });

  it('keeps the 52-week range in today’s share terms across a split', () => {
    // 200 until a 2-for-1 split, then 100.
    const history = bars('2025-11-01', 400, (i) => (i < 300 ? 200 : 100), {
      300: { splitFactor: 2 },
    });
    const s = quoteStats({
      ticker: 'SPL',
      name: null,
      bars: history,
      eps: null,
      earningsSetUp: true,
      fetchedAt,
    });
    expect(s).toMatchObject({ yearLowCents: 10_000, yearHighCents: 10_000 });
  });

  it('says when earnings are below zero', () => {
    const history = bars('2025-01-01', 700, () => 50);
    const eps: EpsFact[] = ['2026-03-31', '2026-06-30', '2026-09-30', '2025-12-31'].map((end) => ({
      start: addDays(end, -89),
      end,
      val: -0.5,
      filed: addDays(end, 20),
    }));
    const s = quoteStats({
      ticker: 'LOS',
      name: null,
      bars: history,
      eps,
      earningsSetUp: true,
      fetchedAt,
    });
    expect(s?.pe).toEqual({ now: null, avg5y: null, note: 'losses' });
  });

  it('works out price-to-earnings now', () => {
    const history = bars('2025-01-01', 700, () => 50);
    const eps: EpsFact[] = ['2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'].map((end) => ({
      start: addDays(end, -89),
      end,
      val: 0.5,
      filed: addDays(end, 20),
    }));
    const s = quoteStats({
      ticker: 'PE',
      name: null,
      bars: history,
      eps,
      earningsSetUp: true,
      fetchedAt,
    });
    expect(s?.pe.now).toBe(2500);
    expect(s?.pe.avg5y).toBeNull();
  });
});

describe('closeOnOrBefore', () => {
  it('uses the last trading day before a weekend date, but not one far away', () => {
    const history = [
      { date: '2026-02-27', close: 190.5, adjClose: 190.5, divCash: 0, splitFactor: 1 },
      { date: '2026-03-02', close: 195, adjClose: 195, divCash: 0, splitFactor: 1 },
    ];
    expect(closeOnOrBefore(history, '2026-03-01')).toBe(19_050);
    expect(closeOnOrBefore(history, '2026-03-02')).toBe(19_500);
    expect(closeOnOrBefore(history, '2026-04-01')).toBeNull();
    expect(closeOnOrBefore(history, '2026-01-01')).toBeNull();
  });
});

describe('quoteStats: figures as of the month before', () => {
  /** One bar per weekday from a start date, the close rising by a step each day. */
  function weekdays(from: string, count: number, close: (i: number) => number): DailyBar[] {
    const out: DailyBar[] = [];
    const d = new Date(`${from}T12:00:00Z`);
    while (out.length < count) {
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
        const c = close(out.length);
        out.push({
          date: d.toISOString().slice(0, 10),
          close: c,
          adjClose: c,
          divCash: 0,
          splitFactor: 1,
        });
      }
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  }
  const input = (bars: DailyBar[]) => ({
    ticker: 'AAA',
    name: null,
    bars,
    eps: null,
    earningsSetUp: true,
    fetchedAt: '2026-12-03T08:00:00.000Z',
  });

  it("works them out from the bars up to last month's final close", () => {
    // 300 weekdays ending Wednesday December 2, 2026: November's last trading day is the 30th.
    const all = weekdays('2025-10-09', 300, (i) => 100 + i);
    expect(all.at(-1)?.date).toBe('2026-12-02');
    const upToNovember = all.filter((b) => b.date <= '2026-11-30');
    const now = quoteStats(input(all));
    const then = quoteStats(input(upToNovember));
    expect(now?.monthEnd?.month).toBe('2026-11');
    expect(now?.monthEnd?.asOf).toBe('2026-11-30');
    // The same price figures a fetch on the night of November 30 would have stored.
    expect(now?.monthEnd?.history).toEqual(then?.history);
    expect(now?.monthEnd?.history).not.toEqual(now?.history);
  });

  it("keeps the stock's total return over that month", () => {
    const all = weekdays('2025-10-09', 300, (i) => 100 + i);
    const closeOn = (date: string) => all.find((b) => b.date === date)?.adjClose ?? Number.NaN;
    // From October's last close (Friday the 30th) to November's (Monday the 30th).
    const expected = closeOn('2026-11-30') / closeOn('2026-10-30') - 1;
    expect(expected).toBeGreaterThan(0);
    expect(quoteStats(input(all))?.monthEnd?.totalReturn).toBeCloseTo(expected, 6);
    // With no close in the month before, there is no return to give.
    const short = all.filter((b) => b.date >= '2026-11-02');
    expect(quoteStats(input(short))?.monthEnd?.totalReturn).toBeNull();
  });

  it('keeps the month on price alone beside it, reading a split as no change', () => {
    const plain = weekdays('2025-10-09', 300, (i) => 100 + i);
    const closeOn = (date: string) => plain.find((b) => b.date === date)?.close ?? Number.NaN;
    const price = closeOn('2026-11-30') / closeOn('2026-10-30') - 1;
    // A dividend in November: the adjusted closes before it sit 1% lower, so the total return
    // is higher than the price return. And a 2-for-1 split on November 16 halves the closes.
    const all = plain.map((b) => ({
      ...b,
      adjClose: b.date < '2026-11-10' ? b.close * 0.99 : b.close,
      close: b.date >= '2026-11-16' ? b.close / 2 : b.close,
      splitFactor: b.date === '2026-11-16' ? 2 : 1,
    }));
    const monthEnd = quoteStats(input(all))?.monthEnd;
    expect(monthEnd?.priceReturn).toBeCloseTo(price, 6);
    expect(monthEnd?.totalReturn).toBeCloseTo((1 + price) / 0.99 - 1, 6);
    const short = all.filter((b) => b.date >= '2026-11-02');
    expect(quoteStats(input(short))?.monthEnd?.priceReturn).toBeNull();
  });

  it('counts only filings filed by that close, at that close', () => {
    const all = weekdays('2025-10-09', 300, () => 50);
    const fact = (end: string, filed: string, val: number) => ({ end, filed, val, form: '10-Q' });
    const filings = {
      Assets: [fact('2026-06-30', '2026-08-03', 1000), fact('2026-09-30', '2026-12-01', 1200)],
      StockholdersEquity: [
        fact('2026-06-30', '2026-08-03', 400),
        fact('2026-09-30', '2026-12-01', 600),
      ],
      'dei:EntityCommonStockSharesOutstanding': [
        fact('2026-07-20', '2026-08-03', 10),
        fact('2026-11-20', '2026-12-01', 10),
      ],
    };
    const q = quoteStats({ ...input(all), filings });
    // Now: the September balance sheet, filed December 1. At November's end it wasn't filed yet.
    expect(q?.fundamentals.asOf).toBe('2026-09-30');
    expect(q?.fundamentals.bookToMarket).toBe(12_000); // 600 / (50 x 10)
    expect(q?.monthEnd?.fundamentals.asOf).toBe('2026-06-30');
    expect(q?.monthEnd?.fundamentals.bookToMarket).toBe(8_000); // 400 / (50 x 10)
  });

  it("has none when the prices don't reach back into last month", () => {
    const all = weekdays('2026-12-01', 2, () => 50);
    expect(quoteStats(input(all))?.monthEnd).toBeUndefined();
  });
});

describe('quoteStats: design M figures', () => {
  const alder = designMFixture.cases[0];
  if (!alder) throw new Error('fixture case missing');
  const bars: DailyBar[] = alder.bars.map(([date, close, adjClose, divCash, splitFactor]) => ({
    date: String(date),
    close: Number(close),
    adjClose: Number(adjClose),
    divCash: Number(divCash),
    splitFactor: Number(splitFactor),
  }));
  const input = {
    ticker: 'ALDR',
    name: null,
    bars,
    eps: null,
    filings: alder.filings as FilingFacts,
    earningsSetUp: true,
    fetchedAt: '2026-11-02T08:00:00.000Z',
    factors: designMFixture.factors as unknown as MarketFactors,
    market: designMFixture.market,
  };

  it('works them out at the latest close, and for the month before at its last close', () => {
    // The bars run to the last business day of October 2026.
    const q = quoteStats(input);
    expect(q?.asOf).toBe('2026-10-30');
    // By the end of October the restated assets of $9,999M have been filed long enough to count.
    expect(q?.designM).toMatchObject({ asOf: '2026-10-30', cashProfitability: 0.132013 });
    expect(q?.designM?.workings.profit?.source).toBe('operating income');
    // September's month-end keeps the four figures, without the workings.
    const want = alder.expected['every month published'];
    expect(q?.monthEnd?.designM).toEqual({
      asOf: '2026-09-30',
      cashProfitability: want.cashProfitability,
      cashValue: want.cashValue,
      netPayoutYield: Number((want.netPayoutYield ?? 0).toFixed(6)),
      residualMomentum: Number(want.residualMomentum.toFixed(6)),
      momentumMonth: '2026-09',
      momentumEstimatedMonths: 0,
    });
  });

  it('leaves residual momentum blank until the market factors are stored', () => {
    const q = quoteStats({ ...input, factors: null, market: null });
    expect(q?.designM).toMatchObject({
      cashProfitability: 0.132013,
      residualMomentum: null,
      momentumMonth: null,
    });
  });

  it('has only residual momentum for a stock with no filings', () => {
    const q = quoteStats({ ...input, filings: null });
    expect(q?.designM?.cashProfitability).toBeNull();
    expect(q?.designM?.residualMomentum).not.toBeNull();
    expect(q?.designM?.workings.profit).toBeUndefined();
  });
});

describe('sinceMarks', () => {
  it('gives the growth since each day, with dividends and on price alone', () => {
    // $100 for ten days, a $2 dividend on the day it reaches $108 (so the adjusted closes
    // before it sit a little lower), then $110.
    const history = bars('2026-06-01', 12, (i) => (i < 10 ? 100 : i === 10 ? 108 : 110), {
      10: { divCash: 2 },
    }).map((b, i) => (i < 10 ? { ...b, adjClose: 98.18 } : b));
    const marks = sinceMarks(history, ['2026-06-01', '2026-06-11', '2026-06-12']);
    expect(marks['2026-06-01']).toEqual({ total: 1.120391, price: 1.1 });
    expect(marks['2026-06-11']).toEqual({ total: 1.018519, price: 1.018519 });
    // The latest close itself: nothing has happened since.
    expect(marks['2026-06-12']).toEqual({ total: 1, price: 1 });
  });

  it('takes the last close before a day with no trading, and reads a split as no change', () => {
    // No bar on June 6 or 7; a 2-for-1 split on June 9 halves the close.
    const history = bars('2026-06-01', 10, (i) => (i < 8 ? 200 : 100), {
      8: { splitFactor: 2 },
    })
      .map((b, i) => (i < 8 ? { ...b, adjClose: 100 } : b))
      .filter((b) => b.date !== '2026-06-06' && b.date !== '2026-06-07');
    expect(sinceMarks(history, ['2026-06-07'])).toEqual({
      '2026-06-07': { total: 1, price: 1 },
    });
  });

  it('leaves out a day after the latest close, and marks one before the history as null', () => {
    const history = bars('2026-06-01', 3, () => 50);
    expect(sinceMarks(history, ['2026-06-04', '2026-05-29', '2026-06-02', '2026-06-02'])).toEqual({
      '2026-05-29': null,
      '2026-06-02': { total: 1, price: 1 },
    });
    expect(sinceMarks([], ['2026-06-02'])).toEqual({});
  });

  it('goes on the quote only when lot days are asked for', () => {
    const input = {
      ticker: 'AAA',
      name: null,
      bars: bars('2026-06-01', 3, (i) => 50 + i),
      eps: null,
      earningsSetUp: false,
      fetchedAt: '2026-06-04T08:00:00.000Z',
    };
    expect(quoteStats(input)?.since).toBeUndefined();
    expect(quoteStats({ ...input, markDates: [] })?.since).toEqual({});
    expect(quoteStats({ ...input, markDates: ['2026-06-01'] })?.since).toEqual({
      '2026-06-01': { total: 1.04, price: 1.04 },
    });
  });
});
