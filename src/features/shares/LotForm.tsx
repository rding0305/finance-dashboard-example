/**
 * Add or edit a lot: the stock, whose, the day bought, shares and the price paid per share (as
 * a brokerage lists them), and whether it came through the stock purchase plan. An existing lot
 * also records sales: shares sold, the day and the price per share.
 */
import { useId, useState } from 'react';
import type { People } from '../../lib/commonSchemas';
import { todayIn } from '../../lib/dates';
import { parseDollarsInput } from '../../lib/money';
import {
  ACCOUNT_NAMES,
  accountOf,
  formatShares,
  LOT_ACCOUNTS,
  parseSharesInput,
  SHARE_SCALE,
  sharesLeft,
  tickerSchema,
  valueOf,
  type LotAccount,
  type LotInput,
  type LotRecord,
  type Sale,
} from '../../lib/shares';
import { api, ApiError } from '../../app/api';
import { Button, Problem } from '../../app/ui';
import { exact, shortDate } from './format';

const field = 'min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 text-ink';
const label = 'flex flex-col gap-1 font-semibold';

/** Price per share in cents, as the brokerage shows it: cost ÷ shares. */
const pricePerShare = (cents: number, sharesE4: number) =>
  Math.round((cents * SHARE_SCALE) / sharesE4);

const dollars = (cents: number) => (cents / 100).toFixed(2);

/**
 * The lot's total cost: shares × price, except that an unchanged lot keeps its exact cost (the
 * price shown is rounded, so working it out again could move it by a cent).
 */
function workOutCost(
  existing: LotRecord | undefined,
  sharesE4: number | null,
  priceCents: number | null,
): number | null {
  if (sharesE4 === null || priceCents === null) return null;
  if (existing !== undefined) {
    const same =
      existing.sharesE4 === sharesE4 &&
      pricePerShare(existing.costCents, existing.sharesE4) === priceCents;
    if (same) return existing.costCents;
  }
  return valueOf(sharesE4, priceCents);
}

export function LotForm({
  existing,
  people,
  defaultOwner,
  onDone,
}: {
  existing: { id: string; data: LotRecord } | null;
  people: People | null;
  defaultOwner: LotRecord['owner'];
  onDone: (saved: boolean) => void;
}) {
  const e = existing?.data;
  const [ticker, setTicker] = useState(e?.ticker ?? 'BNKA');
  const [owner, setOwner] = useState<LotRecord['owner']>(e?.owner ?? defaultOwner);
  const [date, setDate] = useState(e?.date ?? '');
  const [shares, setShares] = useState(e ? formatShares(e.sharesE4).replace(/,/g, '') : '');
  const [price, setPrice] = useState(e ? dollars(pricePerShare(e.costCents, e.sharesE4)) : '');
  const [aspp, setAspp] = useState(e?.aspp ?? true);
  const [account, setAccount] = useState<LotAccount>(e ? accountOf(e) : 'taxable');
  const [sales, setSales] = useState<Sale[]>(e?.sales ?? []);
  const [sale, setSale] = useState({ date: '', shares: '', price: '' });
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const id = useId();
  const today = todayIn(new Date());

  const sharesE4 = parseSharesInput(shares);
  const priceCents = parseDollarsInput(price);
  const costCents = workOutCost(e, sharesE4, priceCents);
  const salesChanged = JSON.stringify(sales) !== JSON.stringify(e?.sales ?? []);

  function addSale() {
    const s = parseSharesInput(sale.shares);
    const p = parseDollarsInput(sale.price);
    if (!sale.date || s === null || p === null) {
      setProblem('For a sale, enter the day, the shares sold and the price per share.');
      return;
    }
    const left = sharesE4 === null ? 0 : sharesLeft({ sharesE4, sales });
    if (s > left) {
      setProblem(`Only ${formatShares(left)} shares are left in this lot.`);
      return;
    }
    setSales([...sales, { date: sale.date, sharesE4: s, proceedsCents: valueOf(s, p) }]);
    setSale({ date: '', shares: '', price: '' });
    setProblem(null);
  }

  async function save() {
    const t = tickerSchema.safeParse(ticker);
    if (!t.success) {
      setProblem('Type a ticker like BNKA or BRK.B.');
      return;
    }
    if (!date) {
      setProblem('Enter the day the shares were bought.');
      return;
    }
    if (date > today) {
      setProblem("The day bought can't be later than today.");
      return;
    }
    if (sharesE4 === null) {
      setProblem('Enter the shares, up to 4 decimal places.');
      return;
    }
    if (priceCents === null || costCents === null) {
      setProblem('Enter the price paid per share, like 182.43.');
      return;
    }
    if (aspp && account === 'roth') {
      setProblem(
        "A stock purchase plan lot can't be in a Roth IRA. Untick the plan or pick the taxable account.",
      );
      return;
    }
    const lot: LotInput = {
      ticker: t.data,
      owner,
      date,
      sharesE4,
      costCents,
      aspp,
      // Left out for a taxable account, as lots saved before accounts were.
      ...(account === 'taxable' ? {} : { account }),
      sales,
    };
    setSaving(true);
    setProblem(null);
    try {
      await api('/api/edit/lot-save', { body: existing ? { id: existing.id, lot } : { lot } });
      onDone(true);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Saving failed. Try again.');
      setSaving(false);
    }
  }

  async function remove() {
    if (!existing) return;
    setSaving(true);
    try {
      await api('/api/edit/lot-delete', { body: { id: existing.id } });
      onDone(true);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Deleting failed. Try again.');
      setSaving(false);
    }
  }

  const heading = existing ? 'Edit lot' : 'Add a lot';
  return (
    <form
      aria-label={heading}
      className="flex flex-col gap-4 rounded-xl bg-surface p-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label htmlFor={`${id}-ticker`} className={label}>
          Stock ticker
          <input
            id={`${id}-ticker`}
            className={`${field} uppercase`}
            autoCapitalize="characters"
            maxLength={10}
            value={ticker}
            onChange={(ev) => {
              setTicker(ev.target.value);
            }}
          />
        </label>
        <label htmlFor={`${id}-date`} className={label}>
          Day bought
          <input
            id={`${id}-date`}
            type="date"
            max={today}
            className={field}
            value={date}
            onChange={(ev) => {
              setDate(ev.target.value);
            }}
          />
        </label>
        <label htmlFor={`${id}-shares`} className={label}>
          Shares
          <input
            id={`${id}-shares`}
            inputMode="decimal"
            className={field}
            placeholder="7.928"
            value={shares}
            onChange={(ev) => {
              setShares(ev.target.value);
            }}
          />
        </label>
        <label htmlFor={`${id}-price`} className={label}>
          Price paid per share
          <input
            id={`${id}-price`}
            inputMode="decimal"
            className={field}
            placeholder="182.43"
            value={price}
            onChange={(ev) => {
              setPrice(ev.target.value);
            }}
          />
        </label>
      </div>
      {costCents !== null && (
        <p className="text-small text-ink-2">
          <span className="tabular">{exact(costCents)}</span> in all.
        </p>
      )}
      {people && (
        <label htmlFor={`${id}-owner`} className={label}>
          Whose
          <select
            id={`${id}-owner`}
            className={field}
            value={owner}
            onChange={(ev) => {
              setOwner(ev.target.value as LotRecord['owner']);
            }}
          >
            <option value="p1">{people.p1}</option>
            <option value="p2">{people.p2}</option>
            <option value="joint">Both of us</option>
          </select>
        </label>
      )}
      <label htmlFor={`${id}-aspp`} className="flex min-h-11 items-center gap-3">
        <input
          id={`${id}-aspp`}
          type="checkbox"
          className="size-5 accent-cobalt"
          checked={aspp}
          onChange={(ev) => {
            setAspp(ev.target.checked);
          }}
        />
        Bought through the employee stock purchase plan
      </label>
      <label htmlFor={`${id}-account`} className={label}>
        Held in
        <select
          id={`${id}-account`}
          className={field}
          aria-describedby={`${id}-account-help`}
          value={account}
          onChange={(ev) => {
            setAccount(ev.target.value as LotAccount);
          }}
        >
          {LOT_ACCOUNTS.map((a) => (
            <option key={a} value={a}>
              {ACCOUNT_NAMES[a]}
            </option>
          ))}
        </select>
        <span id={`${id}-account-help`} className="text-small text-ink-2">
          A sale inside a Roth IRA isn't taxed, so the one-year wait and the tax figures leave its
          lots out.
        </span>
      </label>

      {existing && (
        <fieldset className="flex flex-col gap-3">
          <legend className="font-semibold">Sales from this lot</legend>
          {sales.length === 0 ? (
            <p className="text-small text-ink-2">None recorded.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {sales.map((s, i) => (
                <li
                  key={`${s.date}-${String(i)}`}
                  className="flex items-center justify-between gap-3"
                >
                  <span>
                    {formatShares(s.sharesE4)} shares on {shortDate(s.date)} for{' '}
                    <span className="tabular">{exact(s.proceedsCents)}</span>
                  </span>
                  <Button
                    kind="subtle"
                    aria-label={`Remove the sale on ${shortDate(s.date)}`}
                    onClick={() => {
                      setSales(sales.filter((_, j) => j !== i));
                    }}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <label htmlFor={`${id}-sale-date`} className={label}>
              Day sold
              <input
                id={`${id}-sale-date`}
                type="date"
                min={date || undefined}
                max={today}
                className={field}
                value={sale.date}
                onChange={(ev) => {
                  setSale({ ...sale, date: ev.target.value });
                }}
              />
            </label>
            <label htmlFor={`${id}-sale-shares`} className={label}>
              Shares sold
              <input
                id={`${id}-sale-shares`}
                inputMode="decimal"
                className={field}
                value={sale.shares}
                onChange={(ev) => {
                  setSale({ ...sale, shares: ev.target.value });
                }}
              />
            </label>
            <label htmlFor={`${id}-sale-price`} className={label}>
              Price per share
              <input
                id={`${id}-sale-price`}
                inputMode="decimal"
                className={field}
                value={sale.price}
                onChange={(ev) => {
                  setSale({ ...sale, price: ev.target.value });
                }}
              />
            </label>
          </div>
          <Button kind="quiet" className="self-start" onClick={addSale}>
            Add this sale
          </Button>
          {salesChanged && (
            <p role="status" className="text-small font-semibold">
              Save to keep the changes to this lot's sales.
            </p>
          )}
        </fieldset>
      )}

      {problem && <Problem>{problem}</Problem>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={saving}>
          {existing ? 'Save' : 'Add lot'}
        </Button>
        <Button
          kind="quiet"
          className="px-4"
          disabled={saving}
          onClick={() => {
            onDone(false);
          }}
        >
          Cancel
        </Button>
        {existing &&
          (confirmDelete ? (
            <Button kind="danger" disabled={saving} onClick={() => void remove()}>
              Delete for good
            </Button>
          ) : (
            <Button
              kind="subtle"
              className="px-4"
              onClick={() => {
                setConfirmDelete(true);
              }}
            >
              Delete
            </Button>
          ))}
      </div>
    </form>
  );
}
