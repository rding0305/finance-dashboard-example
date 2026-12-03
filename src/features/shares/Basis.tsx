/**
 * What the ranks on screen are based on, in one line: the close the prices are from, how many
 * watched stocks have a score (a rank is among those), and the latest month-end saved (what the
 * Review rule reads).
 */
import { shortMonth } from '../../lib/reviewRule';
import { shortDate } from './format';
import type { SnapshotBasis } from '../../lib/snapshots';
import type { SharesModel } from './sharesModel';

/**
 * How much of the latest month-end is at the month's last close. Prices arrive for part of the
 * list each night, so a new month-end starts with some stocks a close or two behind and catches
 * up as they're fetched.
 */
function monthEndBasisText(basis: SnapshotBasis | null): string {
  if (!basis) return '';
  const close = shortDate(basis.latestClose);
  if (basis.atLatest === basis.total) return ` Every stock in it is at the ${close} close.`;
  return ` ${String(basis.atLatest)} of ${String(basis.total)} stocks in it are at the ${close} close; the rest are at earlier closes until their prices next refresh.`;
}

export function Basis({ model }: { model: SharesModel }) {
  const watched = model.watchlist.length;
  if (watched === 0) return null;
  return (
    <p className="text-small text-ink-2">
      {model.pricesAsOf ? `Prices from the ${shortDate(model.pricesAsOf)} close. ` : ''}
      <span className="tabular">{model.scored}</span> of <span className="tabular">{watched}</span>{' '}
      watched stocks have a score; ranks are among those.{' '}
      {model.latestMonthEnd
        ? `Month-ends saved through ${shortMonth(model.latestMonthEnd)}.${monthEndBasisText(model.latestMonthEndBasis)}`
        : 'No month-end saved yet.'}
    </p>
  );
}
