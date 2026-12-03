import { describe, expect, it } from 'vitest';
import { leftToAssign, splitProblem, toStoredSplit } from './split.js';

const charge = -8412; // $84.12 out

describe('splits', () => {
  it('shows what is left to assign as parts are typed', () => {
    expect(
      leftToAssign(charge, [
        { category: 'A', cents: 6412 },
        { category: 'B', cents: null },
      ]),
    ).toBe(2000);
  });

  it('accepts parts that add up exactly, to the cent', () => {
    expect(
      splitProblem(charge, [
        { category: 'A', cents: 6412 },
        { category: 'B', cents: 2000 },
      ]),
    ).toBeNull();
  });

  it('rejects being one cent short or over', () => {
    expect(
      splitProblem(charge, [
        { category: 'A', cents: 6412 },
        { category: 'B', cents: 1999 },
      ]),
    ).toBe('Some of the amount is still unassigned.');
    expect(
      splitProblem(charge, [
        { category: 'A', cents: 6412 },
        { category: 'B', cents: 2001 },
      ]),
    ).toBe('The parts add up to more than the charge.');
  });

  it('needs two parts, each above zero', () => {
    expect(splitProblem(charge, [{ category: 'A', cents: 8412 }])).toMatch(/two parts/);
    expect(
      splitProblem(charge, [
        { category: 'A', cents: 8412 },
        { category: 'B', cents: 0 },
      ]),
    ).toMatch(/above \$0/);
    expect(
      splitProblem(charge, [
        { category: 'A', cents: 8412 },
        { category: 'B', cents: null },
      ]),
    ).toMatch(/above \$0/);
  });

  it('stores parts with the transaction’s sign', () => {
    expect(
      toStoredSplit(charge, [
        { category: 'A', cents: 6412 },
        { category: 'B', cents: 2000 },
      ]),
    ).toEqual([
      { category: 'A', cents: -6412 },
      { category: 'B', cents: -2000 },
    ]);
    expect(
      toStoredSplit(500, [
        { category: 'A', cents: 300 },
        { category: 'B', cents: 200 },
      ]),
    ).toEqual([
      { category: 'A', cents: 300 },
      { category: 'B', cents: 200 },
    ]);
  });
});
