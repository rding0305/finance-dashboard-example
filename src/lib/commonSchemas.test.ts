import { describe, expect, it } from 'vitest';
import { centsSchema, isoDateSchema, monthSchema, notesSchema } from './commonSchemas.js';

describe('centsSchema', () => {
  it('accepts safe integers', () => {
    expect(centsSchema.parse(-8412)).toBe(-8412);
  });

  it('rejects floats, which would mean a dollars/cents mix-up', () => {
    expect(centsSchema.safeParse(84.12).success).toBe(false);
  });

  it('rejects numbers beyond the safe integer range', () => {
    expect(centsSchema.safeParse(2 ** 53).success).toBe(false);
  });
});

describe('isoDateSchema and monthSchema', () => {
  it('accept real dates and months', () => {
    expect(isoDateSchema.parse('2026-11-23')).toBe('2026-11-23');
    expect(monthSchema.parse('2026-11')).toBe('2026-11');
  });

  it('reject impossible ones', () => {
    expect(isoDateSchema.safeParse('2026-02-30').success).toBe(false);
    expect(monthSchema.safeParse('2026-13').success).toBe(false);
  });
});

describe('notesSchema', () => {
  it('trims and accepts up to 500 characters', () => {
    expect(notesSchema.parse('  for the party  ')).toBe('for the party');
    expect(notesSchema.safeParse('x'.repeat(500)).success).toBe(true);
  });

  it('rejects longer notes', () => {
    expect(notesSchema.safeParse('x'.repeat(501)).success).toBe(false);
  });

  it('rejects control characters that could forge log lines', () => {
    expect(notesSchema.safeParse('line one\nline two').success).toBe(true);
    expect(notesSchema.safeParse('bell\u0007').success).toBe(false);
  });
});
