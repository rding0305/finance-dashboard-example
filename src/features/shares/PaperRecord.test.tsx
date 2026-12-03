import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { PaperRecord } from '../../lib/paperRecord';
import { expectNoAxeViolations } from '../../test/axe';
import { PaperRecordView } from './PaperRecord';

const holding = (ticker: string, shareBps: number, growth: number, bought = '2026-11') => ({
  ticker,
  sector: 'Technology',
  bought,
  shareBps,
  growth,
});

/** As it stands on the day it starts: stocks bought, no month counted. */
const fresh: PaperRecord = {
  start: '2026-11',
  through: '2026-11',
  months: 0,
  settling: null,
  benchmark: { growth: 1, afterTax: 1 },
  designM: {
    growth: 1,
    afterTax: 1,
    holdings: [holding('AAA', 5000, 1), holding('BBB', 5000, 1)],
    cashBps: 0,
    reviews: [{ month: '2026-11', soldBps: 0, sold: [], bought: ['AAA', 'BBB'] }],
    asCash: [],
  },
  plan: {
    deposits: 1,
    value: 1,
    benchmark: 1,
    holdings: [holding('AAA', 10_000, 1)],
    cashBps: 0,
    soldLast12Bps: 0,
  },
  ic: { quarters: [], average: null },
  stop: { applies: false, gapPoints: 0, turnoverBps: null, broken: [] },
};

/** Five years in, behind VOO, with one rule broken. */
const later: PaperRecord = {
  ...fresh,
  through: '2031-11',
  months: 60,
  settling: '2031-12',
  benchmark: { growth: 1.9, afterTax: 1.78 },
  designM: {
    growth: 1.62,
    afterTax: 1.51,
    holdings: [holding('AAA', 6000, 1.8), holding('CCC', 3500, 0.92, '2031-09')],
    cashBps: 500,
    reviews: [
      { month: '2026-11', soldBps: 0, sold: [], bought: ['AAA', 'BBB'] },
      {
        month: '2031-09',
        soldBps: 4810,
        sold: [{ ticker: 'BBB', why: 'out of the top half' }],
        bought: ['CCC'],
      },
    ],
    asCash: [{ ticker: 'BBB', from: '2031-06' }],
  },
  plan: {
    deposits: 61,
    value: 78.5,
    benchmark: 81.25,
    holdings: [holding('AAA', 10_000, 1.29)],
    cashBps: 0,
    soldLast12Bps: 820,
  },
  ic: {
    quarters: [
      { month: '2026-12', ic: 0.04, stocks: 103 },
      { month: '2027-03', ic: null, stocks: 12 },
      { month: '2027-06', ic: -0.012, stocks: 101 },
    ],
    average: 0.014,
  },
  stop: { applies: true, gapPoints: -28, turnoverBps: 4810, broken: ['gap', 'turnover'] },
};

const show = (record: PaperRecord | null) =>
  render(
    <MemoryRouter>
      <PaperRecordView record={record} />
    </MemoryRouter>,
  );

describe('Shares: the record on paper', () => {
  it('says when it starts before any month-end has settled', () => {
    show(null);
    expect(screen.getByRole('region', { name: 'Design M on paper' })).toHaveTextContent(
      'Not started yet. It begins with the first month-end from November 2026 that has at least 15 ranked stocks',
    );
    expect(screen.queryByRole('heading', { name: 'Your plan on paper' })).not.toBeInTheDocument();
  });

  it('shows what it bought on the day it starts, with nothing counted yet', async () => {
    const { container } = show(fresh);
    const design = screen.getByRole('region', { name: 'Design M on paper' });
    expect(design).toHaveTextContent(
      'Not real money. This is design M run by the rules it was tested under, from the end of November 2026. It has bought its stocks; the first month counts once December 2026 is over and its prices are in.',
    );
    const fact = (term: string) => within(design).getByText(term).closest('div');
    expect(fact('Design M as tested')).toHaveTextContent('0.0%');
    expect(design).toHaveTextContent('After tax at 15%: design M 0.0%, VOO 0.0%.');
    expect(fact('Design M less VOO')).toHaveTextContent('0.0 points');
    expect(design).toHaveTextContent('No review has come yet.');
    expect(
      within(screen.getByRole('list', { name: 'Stocks it holds' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'AAA Technology, since November 202650.0% (0.0%)',
      'BBB Technology, since November 202650.0% (0.0%)',
    ]);
    expect(screen.getByRole('region', { name: 'Your plan on paper' })).toHaveTextContent(
      'One dollar at every month-end since November 2026, by your buying and yearly review rules: $1.00 in, worth $1.00. The same deposits in VOO: $1.00.',
    );
    const rules = screen.getByRole('region', { name: 'The ranking and the stop rules' });
    expect(rules).toHaveTextContent('No quarter has been measured yet.');
    expect(
      within(screen.getByRole('list', { name: 'Registered stop rules' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Average rank correlation at or below +0.010Now: No quarter measured yet.',
      'Trailing VOO by more than 15 points in totalNow: No month counted yet.',
      'More than 45% of the holdings sold in a yearNow: No review yet.',
    ]);
    expect(rules).toHaveTextContent(
      'The rules apply after five live years: 0 of 60 months so far. Until then these are only where things stand. The gap is measured before tax.',
    );
    await expectNoAxeViolations(container);
  });

  it('shows the figures, the reviews, each quarter and a broken rule', async () => {
    const { container } = show(later);
    const design = screen.getByRole('region', { name: 'Design M on paper' });
    expect(design).toHaveTextContent(
      'from the end of November 2026, 60 months counted, to the end of November 2031.',
    );
    const fact = (term: string) => within(design).getByText(term).closest('div');
    expect(fact('Design M as tested')).toHaveTextContent('+62.0%');
    expect(fact('VOO')).toHaveTextContent('+90.0%');
    expect(design).toHaveTextContent('After tax at 15%: design M +51.0%, VOO +78.0%.');
    expect(fact('Design M less VOO')).toHaveTextContent('−28.0 points');
    expect(design).toHaveTextContent(
      'December 2031 has ended, and is counted once all its prices are in.',
    );
    expect(design).toHaveTextContent('5.0% is waiting as cash.');
    expect(screen.getByRole('list', { name: 'September reviews' })).toHaveTextContent(
      'September 2031: 48.1% soldSold BBB (out of the top half).Bought CCC.',
    );
    expect(design).toHaveTextContent(
      'Counted as cash from the month its prices stopped, until the next review: BBB (June 2031).',
    );
    expect(screen.getByRole('region', { name: 'Your plan on paper' })).toHaveTextContent(
      '$61.00 in, worth $78.50. The same deposits in VOO: $81.25.',
    );
    expect(screen.getByRole('region', { name: 'Your plan on paper' })).toHaveTextContent(
      'Sold over the last 12 months: 8.2% of it.',
    );
    const rules = screen.getByRole('region', { name: 'The ranking and the stop rules' });
    expect(rules).toHaveTextContent(
      "Across every ranked stock, the score's rank correlation with the next quarter's return averages +0.014.",
    );
    expect(
      within(screen.getByRole('list', { name: 'Rank correlation by quarter' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'June 2027−0.012 (101 stocks)',
      'March 2027too few stocks (12 stocks)',
      'December 2026+0.040 (103 stocks)',
    ]);
    expect(
      within(screen.getByRole('list', { name: 'Registered stop rules' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Average rank correlation at or below +0.010Now: +0.014 over 2 quarters.',
      'Trailing VOO by more than 15 points in totalNow: −28.0 points. This rule is broken.',
      'More than 45% of the holdings sold in a yearNow: 48.1% at the last review. This rule is broken.',
    ]);
    expect(rules).toHaveTextContent('Five live years have passed, so the rules apply.');
    await expectNoAxeViolations(container);
  });
});
