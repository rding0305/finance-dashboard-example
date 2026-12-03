import { describe, expect, it } from 'vitest';
import { parseAppleCardCsv } from './cardImport.js';

const HEADER =
  'Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD),Purchased By';

describe('parseAppleCardCsv', () => {
  it('reads purchases as money out, payments and credits as money in, with categories', () => {
    const csv = [
      HEADER,
      '11/03/2026,11/04/2026,"TRADER JOE S #123 SPRINGFIELD IL",Trader Joe\'s,Grocery,Purchase,54.21,Sam Rivera',
      '11/05/2026,11/05/2026,"ACH DEPOSIT INTERNET TRANSFER","Payment, thank you",Payment,Payment,-1435.64,Sam Rivera',
      '11/07/2026,11/08/2026,"AMAZON MKTPL",Amazon,Shopping,Credit,-12.00,Sam Rivera',
      '11/30/2026,11/30/2026,"INTEREST CHARGE",Apple Card,Interest,Interest,3.10,Sam Rivera',
    ].join('\r\n');
    const r = parseAppleCardCsv(csv);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows).toEqual([
      {
        date: '2026-11-03',
        name: 'TRADER JOE S #123 SPRINGFIELD IL',
        merchant: "Trader Joe's",
        cents: -5421,
        category: 'FOOD_AND_DRINK',
        categoryDetailed: 'FOOD_AND_DRINK_GROCERIES',
      },
      {
        date: '2026-11-05',
        name: 'ACH DEPOSIT INTERNET TRANSFER',
        merchant: 'Payment, thank you',
        cents: 143_564,
        category: 'LOAN_PAYMENTS',
        categoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
      },
      {
        date: '2026-11-07',
        name: 'AMAZON MKTPL',
        merchant: 'Amazon',
        cents: 1_200,
        category: 'GENERAL_MERCHANDISE',
        categoryDetailed: null,
      },
      {
        date: '2026-11-30',
        name: 'INTEREST CHARGE',
        merchant: 'Apple Card',
        cents: -310,
        category: 'BANK_FEES',
        categoryDetailed: 'BANK_FEES_INTEREST_CHARGE',
      },
    ]);
  });

  it('finds the columns by name, so an export without "Purchased By" works too', () => {
    const csv = [
      'Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD)',
      '10/01/2026,10/02/2026,SHELL,Shell,Gas,Purchase,40.00',
    ].join('\n');
    const r = parseAppleCardCsv(csv);
    expect(r.ok && r.rows[0]).toMatchObject({ cents: -4_000, category: 'TRANSPORTATION' });
  });

  it('reads a file that starts with a byte-order mark', () => {
    const bom = String.fromCharCode(0xfeff);
    const r = parseAppleCardCsv(`${bom}${HEADER}
10/01/2026,10/01/2026,X,X,Other,Purchase,1.00,T`);
    expect(r.ok && r.rows).toHaveLength(1);
  });

  it("files Apple's Other as shopping, except pharmacies and hotels; returns net against shopping", () => {
    const csv = [
      HEADER,
      '11/01/2026,11/01/2026,TARGET,Target,Other,Purchase,40.00,T',
      '11/02/2026,11/02/2026,CVS 123,Cvs/pharmacy #11229,Other,Purchase,12.00,T',
      '11/03/2026,11/03/2026,HILTON,Hilton Garden Inn Atlanta Midtown,Other,Purchase,180.00,T',
      '11/04/2026,11/04/2026,AMAZON (return),Amazon,Credit,Credit,-33.33,T',
      '11/04/2026,11/04/2026,Daily Cash Adjustment,Daily Cash Adjustment,Debit,Debit,0.64,T',
      '11/05/2026,11/05/2026,LOT 4,Parking,Govt-services-parking,Purchase,8.00,T',
    ].join('\n');
    const r = parseAppleCardCsv(csv);
    if (!r.ok) throw new Error(r.error);
    expect(r.rows.map((x) => [x.category, x.cents])).toEqual([
      ['GENERAL_MERCHANDISE', -4_000],
      ['MEDICAL', -1_200],
      ['TRAVEL', -18_000],
      ['GENERAL_MERCHANDISE', 3_333],
      ['GENERAL_MERCHANDISE', -64],
      ['TRANSPORTATION', -800],
    ]);
  });

  it('files an Apple category it does not know under Other', () => {
    const r = parseAppleCardCsv(
      `${HEADER}\n10/01/2026,10/01/2026,X,X,Something New,Purchase,1.00,T`,
    );
    expect(r.ok && r.rows[0]?.category).toBe('OTHER');
  });

  it('refuses a file that is not an Apple Card export, naming what it expected', () => {
    const r = parseAppleCardCsv('Date,Amount\n2026-10-01,5');
    expect(r).toEqual({
      ok: false,
      error:
        "That file isn't an Apple Card transactions export (CSV). Its first line should start with Transaction Date.",
    });
  });

  it('refuses a row with a bad date or amount, naming the line', () => {
    const bad = parseAppleCardCsv(`${HEADER}\n13/45/2026,,X,X,Other,Purchase,1.00,T`);
    expect(bad).toEqual({ ok: false, error: 'Line 2 has a date that isn\'t valid: "13/45/2026".' });
    const amount = parseAppleCardCsv(`${HEADER}\n10/01/2026,,X,X,Other,Purchase,abc,T`);
    expect(amount).toEqual({ ok: false, error: 'Line 2 has an amount that isn\'t valid: "abc".' });
  });

  it('skips blank lines and refuses an empty export', () => {
    expect(parseAppleCardCsv(`${HEADER}\n\n`)).toEqual({
      ok: false,
      error: 'That export has no transactions in it.',
    });
  });
});
