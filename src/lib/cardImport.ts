/**
 * Importing a card's transactions from its own export, for cards Plaid can't reach (Apple Card:
 * Wallet or card.apple.com > Export Transactions > CSV). Pure: parses and maps rows; the server
 * gives each row its id and stores it on the hand-added card account. Amounts become signed cents
 * with money in positive, like every other transaction: a purchase is negative, a payment or a
 * refund positive. Apple's categories map onto the app's (Plaid's) keys; payments and interest get
 * Plaid's detailed codes so card activity (cards.ts) reads them the same as a linked card's.
 */
import { isIsoDate } from './dates.js';

export interface ImportedRow {
  date: string;
  /** The bank's own description. */
  name: string;
  merchant: string | null;
  cents: number;
  category: string;
  categoryDetailed: string | null;
}

/** Most transactions one import takes: years of a household card. */
export const MAX_IMPORT_ROWS = 5000;

const APPLE_CATEGORIES: Record<string, [string, string | null]> = {
  grocery: ['FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES'],
  restaurants: ['FOOD_AND_DRINK', 'FOOD_AND_DRINK_RESTAURANT'],
  alcohol: ['FOOD_AND_DRINK', null],
  shopping: ['GENERAL_MERCHANDISE', null],
  gas: ['TRANSPORTATION', 'TRANSPORTATION_GAS'],
  transportation: ['TRANSPORTATION', null],
  travel: ['TRAVEL', null],
  airlines: ['TRAVEL', 'TRAVEL_FLIGHTS'],
  hotels: ['TRAVEL', 'TRAVEL_LODGING'],
  entertainment: ['ENTERTAINMENT', null],
  health: ['MEDICAL', null],
  medical: ['MEDICAL', null],
  utilities: ['RENT_AND_UTILITIES', null],
  services: ['GENERAL_SERVICES', null],
  insurance: ['GENERAL_SERVICES', 'GENERAL_SERVICES_INSURANCE'],
  'home improvement': ['HOME_IMPROVEMENT', null],
  government: ['GOVERNMENT_AND_NON_PROFIT', null],
  'personal care': ['PERSONAL_CARE', null],
  installment: ['GENERAL_MERCHANDISE', null],
  payment: ['LOAN_PAYMENTS', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'],
  interest: ['BANK_FEES', 'BANK_FEES_INTEREST_CHARGE'],
  'other fees': ['BANK_FEES', null],
  'govt-services-parking': ['TRANSPORTATION', 'TRANSPORTATION_PARKING'],
  // Apple files most stores (Amazon, Target, pet and craft stores) as Other: shopping, unless
  // the merchant says otherwise (OTHER_BY_MERCHANT).
  other: ['GENERAL_MERCHANDISE', null],
};
/** Within Apple's Other: pharmacies and hotels, filed the way Plaid files a linked card's. */
const OTHER_BY_MERCHANT: [RegExp, [string, string | null]][] = [
  [/\b(cvs|walgreens|rite ?aid|pharmacy)\b/i, ['MEDICAL', 'MEDICAL_PHARMACIES_AND_SUPPLEMENTS']],
  [/\b(hotel|inn|hilton|marriott|hyatt|airbnb)\b/i, ['TRAVEL', 'TRAVEL_LODGING']],
];
/** The row's Type decides before its Category: a payment is a payment whatever it's filed as. */
const APPLE_TYPES: Record<string, [string, string | null]> = {
  payment: ['LOAN_PAYMENTS', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'],
  interest: ['BANK_FEES', 'BANK_FEES_INTEREST_CHARGE'],
  // Returns and disputes (Credit), and Daily Cash taken back on a return (Debit): nearly always
  // a store's, so they net against Shopping.
  credit: ['GENERAL_MERCHANDISE', null],
  debit: ['GENERAL_MERCHANDISE', null],
};

/** RFC 4180 lines: quoted fields may hold commas, doubled quotes and line breaks. */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** MM/DD/YYYY (Apple's export) to YYYY-MM-DD, or null. */
function usDate(s: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const iso = `${m[3] ?? ''}-${(m[1] ?? '').padStart(2, '0')}-${(m[2] ?? '').padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : null;
}

/** "1,435.64" or "-12.00" to signed cents, or null. */
function amountCents(s: string): number | null {
  const t = s.trim().replace(/[$,]/g, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return null;
  const cents = Math.round(Number(t) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

export type ParseResult = { ok: true; rows: ImportedRow[] } | { ok: false; error: string };

export function parseAppleCardCsv(text: string): ParseResult {
  const rows = csvRows(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).filter((r) =>
    r.some((f) => f.trim() !== ''),
  );
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const at = { date: col('transaction date'), amount: col('amount (usd)') };
  const optional = {
    description: col('description'),
    merchant: col('merchant'),
    category: col('category'),
    type: col('type'),
  };
  if (at.date < 0 || at.amount < 0 || (optional.description < 0 && optional.merchant < 0)) {
    return {
      ok: false,
      error:
        "That file isn't an Apple Card transactions export (CSV). Its first line should start with Transaction Date.",
    };
  }
  const body = rows.slice(1);
  if (body.length === 0) return { ok: false, error: 'That export has no transactions in it.' };
  if (body.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `That export has more than ${String(MAX_IMPORT_ROWS)} transactions. Export fewer months at a time.`,
    };
  }

  const out: ImportedRow[] = [];
  for (const [i, r] of body.entries()) {
    const line = i + 2;
    const cell = (index: number) => (index >= 0 ? (r[index] ?? '').trim() : '');
    const date = usDate(cell(at.date));
    if (!date) {
      return {
        ok: false,
        error: `Line ${String(line)} has a date that isn't valid: "${cell(at.date)}".`,
      };
    }
    const amount = amountCents(cell(at.amount));
    if (amount === null) {
      return {
        ok: false,
        error: `Line ${String(line)} has an amount that isn't valid: "${cell(at.amount)}".`,
      };
    }
    const description = cell(optional.description);
    const merchant = cell(optional.merchant);
    const appleCategory = cell(optional.category).toLowerCase();
    const byMerchant =
      appleCategory === 'other'
        ? OTHER_BY_MERCHANT.find(([re]) => re.test(`${merchant} ${description}`))?.[1]
        : undefined;
    const [category, categoryDetailed] = APPLE_TYPES[cell(optional.type).toLowerCase()] ??
      byMerchant ??
      APPLE_CATEGORIES[appleCategory] ?? ['OTHER', null];
    out.push({
      date,
      name: (description || merchant).slice(0, 200),
      merchant: merchant ? merchant.slice(0, 200) : null,
      // Apple lists a purchase as a positive amount; the app's money in is positive.
      cents: -amount,
      category,
      categoryDetailed,
    });
  }
  return { ok: true, rows: out };
}
