import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseJsonBody } from './http.js';

const schema = z.object({ a: z.string() });

function streamed(text: string): Request {
  // A streamed body carries no Content-Length, like a chunked upload.
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  return new Request('https://x.test/', { method: 'POST', body, duplex: 'half' });
}

describe('parseJsonBody', () => {
  it('parses a valid body', async () => {
    const result = await parseJsonBody(streamed('{"a":"b"}'), schema);
    expect(result).toEqual({ ok: true, data: { a: 'b' } });
  });

  it('rejects an oversized streamed body with no Content-Length', async () => {
    const result = await parseJsonBody(
      streamed(JSON.stringify({ a: 'x'.repeat(200) })),
      schema,
      64,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(413);
  });

  it('rejects invalid JSON with 422', async () => {
    const result = await parseJsonBody(streamed('{nope'), schema);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(422);
  });
});
