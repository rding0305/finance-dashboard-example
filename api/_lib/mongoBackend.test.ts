import { Binary } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { fromDoc } from './mongoBackend.js';

describe('fromDoc', () => {
  it('reads only the content of a Binary whose buffer is larger than its data', () => {
    // A Binary built by writing into it allocates a padded buffer; position marks the end.
    const padded = () => {
      const b = new Binary();
      b.write(new Uint8Array([1, 2, 3]), 0);
      return b;
    };
    expect(padded().buffer.length).toBeGreaterThan(3);
    const raw = fromDoc({
      _id: 'x',
      kind: 'txn',
      k: 1,
      iv: padded(),
      ct: padded(),
      tag: padded(),
      updatedAt: new Date(0),
    });
    expect([...raw.iv]).toEqual([1, 2, 3]);
    expect([...raw.ct]).toEqual([1, 2, 3]);
    expect([...raw.tag]).toEqual([1, 2, 3]);
  });
});
