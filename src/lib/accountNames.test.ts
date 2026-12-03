import { describe, expect, it } from 'vitest';
import { accountKindLabel, cleanAccountName } from './accountNames';

describe('cleanAccountName', () => {
  it('drops broken characters and a trailing copy of the last digits', () => {
    expect(cleanAccountName('WELLS FARGO REWARDS VISA�� CARD ...4321', '4321')).toBe(
      'WELLS FARGO REWARDS VISA CARD',
    );
    expect(cleanAccountName('Individual Brokerage -2468', '2468')).toBe('Individual Brokerage');
    expect(cleanAccountName('Credit Card ••••1357', '1357')).toBe('Credit Card');
  });

  it('leaves other names alone', () => {
    expect(cleanAccountName('Blue Cash Everyday®', '3000')).toBe('Blue Cash Everyday®');
    expect(cleanAccountName('360 Checking', '9753')).toBe('360 Checking');
    expect(cleanAccountName('Plan 1234', '1234')).toBe('Plan 1234');
    expect(cleanAccountName('Max1234', '1234')).toBe('Max1234');
    expect(cleanAccountName('Checking x1234', '1234')).toBe('Checking');
    expect(cleanAccountName('Personal Profile', null)).toBe('Personal Profile');
  });

  it('never returns an empty name', () => {
    expect(cleanAccountName('...4321', '4321')).toBe('...4321');
    expect(cleanAccountName('�', null)).toBe('�');
  });
});

describe('accountKindLabel', () => {
  it('spells out abbreviations and capitalizes the rest', () => {
    expect(accountKindLabel('cd', 'depository')).toBe('CD');
    expect(accountKindLabel('hsa', 'depository')).toBe('HSA');
    expect(accountKindLabel('401k', 'investment')).toBe('401(k)');
    expect(accountKindLabel('money market', 'depository')).toBe('Money market');
    expect(accountKindLabel(null, 'credit')).toBe('Credit');
  });
});
