import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { designMFigures, type Bar } from '../../lib/designM';
import fixture from '../../lib/designM.fixture.json';
import type { MarketFactors } from '../../lib/marketFactors';
import { expectNoAxeViolations } from '../../test/axe';
import { DesignMSection } from './DesignM';

const factors = fixture.factors as unknown as MarketFactors;
const through = (month: string): MarketFactors =>
  Object.fromEntries(Object.entries(factors).filter(([m]) => m <= month));

function figuresFor(index: number, published = '2026-09') {
  const c = fixture.cases[index];
  if (!c) throw new Error('fixture case missing');
  const bars: Bar[] = c.bars.map(([date, close, adjClose, divCash, splitFactor]) => ({
    date: String(date),
    close: Number(close),
    adjClose: Number(adjClose),
    divCash: Number(divCash),
    splitFactor: Number(splitFactor),
  }));
  const figures = designMFigures({
    t: fixture.date,
    bars,
    filings: c.filings,
    factors: through(published),
    market: fixture.market,
  });
  if (!figures) throw new Error('no figures');
  return figures;
}

describe('a stock’s design M figures', () => {
  it('shows the four figures and every line they come from', async () => {
    const { container } = render(<DesignMSection id="m" figures={figuresFor(0)} />);
    const section = screen.getByRole('region', { name: 'Design M figures' });
    const row = (term: string) => within(section).getAllByText(term)[0]?.closest('div');
    expect(section).toHaveTextContent(
      'The four figures the score ranks by, at the Sep 30, 2026 close.',
    );
    // A true minus sign, not a hyphen.
    expect(row('Residual momentum')).toHaveTextContent('−4.98');
    expect(row('Cash profitability')).toHaveTextContent('26.4%');
    expect(row('Cash value')).toHaveTextContent('33.0%');
    expect(row('Net payout yield')).toHaveTextContent('6.3%');
    expect(section).toHaveTextContent('Residual momentum: 36 months to September 2026.');

    // The sum, as filed: operating income plus R&D, less the year's accruals, over assets.
    expect(row('Operating income, 12 months')).toHaveTextContent('$1.08B');
    expect(row('R&D, added back')).toHaveTextContent('$220M');
    expect(row('Change in receivables over the year')).toHaveTextContent('+$60M');
    expect(row('Change in inventory')).toHaveTextContent('−$10M');
    expect(row('Cash profit')).toHaveTextContent('$1.32B');
    expect(row('Total assets on Jun 30, 2026')).toHaveTextContent('$5.00B');
    expect(row('Market value: the close × shares outstanding')).toHaveTextContent('$4.00B');
    expect(row('Dividends over 12 months, on a $40.00 close')).toHaveTextContent(
      '$1.00 a share, 2.5%',
    );
    expect(row('Change in the share count over the year')).toHaveTextContent('−3.8%');
    expect(section).toHaveTextContent('1 filed share count was set aside as a filing error');
    await expectNoAxeViolations(container);
  });

  it('says when the latest months of market factors were estimated', () => {
    render(<DesignMSection id="m" figures={figuresFor(0, '2026-07')} />);
    const section = screen.getByRole('region', { name: 'Design M figures' });
    expect(section).toHaveTextContent(
      'Residual momentum: 36 months to September 2026, the last 2 months estimated.',
    );
    expect(section).toHaveTextContent(
      "The market factors for the last 2 months weren't published yet, so those months are estimated from the market's own return. The test had every month.",
    );
  });

  it('says why a figure is blank', () => {
    const { unmount } = render(<DesignMSection id="m" figures={figuresFor(2)} />);
    let section = screen.getByRole('region', { name: 'Design M figures' });
    expect(section).toHaveTextContent('Gross profit, 12 months$320M');
    expect(section).toHaveTextContent(
      'Only a gross profit line could be read, so there is no cash value.',
    );
    unmount();
    render(<DesignMSection id="m" figures={figuresFor(3)} />);
    section = screen.getByRole('region', { name: 'Design M figures' });
    expect(section).toHaveTextContent(
      'No balance sheet filed in the last 200 days, or no profit line that can be used.',
    );
    expect(section).toHaveTextContent(
      'No share count filed under one label both now and a year ago.',
    );
  });
});
