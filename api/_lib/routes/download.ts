/**
 * GET /api/download/export and /api/download/backup (session required): the JSON export and the
 * encrypted backup, streamed so neither is limited by Vercel's 4.5 MB response cap.
 *
 * A failure part-way aborts the stream rather than ending it cleanly, so the browser reports a
 * failed download instead of saving a silently short file (and a short backup has no manifest,
 * which the restore refuses anyway).
 */
import { isoDateSchema } from '../../../src/lib/commonSchemas.js';
import { addDays } from '../../../src/lib/compare.js';
import { todayIn } from '../../../src/lib/dates.js';
import { backupLines } from '../backup.js';
import { exportChunks } from '../exportData.js';
import { gatherFacts } from '../reportData.js';
import { errors, hasValidSession, withErrorHandling, type Handler } from '../http.js';
import { errorFields, log } from '../log.js';
import { recordBackup } from '../settings.js';
import type { RecordStore } from '../store.js';

/** How far back a report can be rebuilt to update it: the bundle reads 13 months. */
const FACTS_AS_OF_MAX_DAYS = 400;

export interface DownloadDeps {
  config: { sessionSecret: Uint8Array };
  store: RecordStore;
  now: () => Date;
}

/** Send at most this much per chunk; small lines are gathered up to it. */
const CHUNK_BYTES = 64 * 1024;

/** A byte stream from text chunks. `onComplete` runs after the last chunk, before the stream ends. */
export function textStream(
  route: string,
  chunks: AsyncGenerator<string>,
  onComplete?: () => Promise<void>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        let text = '';
        for (;;) {
          const next = await chunks.next();
          if (next.done) {
            if (text) controller.enqueue(encoder.encode(text));
            if (onComplete) await onComplete();
            controller.close();
            return;
          }
          text += next.value;
          if (text.length >= CHUNK_BYTES) break;
        }
        controller.enqueue(encoder.encode(text));
      } catch (error) {
        log.error('download.failed', { route, ...errorFields(error) });
        controller.error(new Error('Download failed'));
      }
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}

function attachment(filename: string, contentType: string): Headers {
  return new Headers({
    'content-type': contentType,
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'no-store',
  });
}

export function makeDownloadHandler(deps: DownloadDeps): Handler {
  const session = { sessionSecret: deps.config.sessionSecret, store: deps.store, now: deps.now };
  return withErrorHandling('download', async (req) => {
    if (req.method !== 'GET') return errors.method('GET');
    if (!(await hasValidSession(req, session))) return errors.unauthorized();
    const action = new URL(req.url).searchParams.get('action');
    const now = deps.now();
    const day = todayIn(now);

    if (action === 'export') {
      log.info('export.started', {});
      return new Response(textStream('export', exportChunks(deps.store, now)), {
        status: 200,
        headers: attachment(
          `household-finance-export-${day}.json`,
          'application/json; charset=utf-8',
        ),
      });
    }

    if (action === 'report-facts') {
      const params = new URL(req.url).searchParams;
      const kind = params.get('kind');
      if (kind !== 'weekly' && kind !== 'monthly') return errors.invalid();
      // To update a report: rebuild its bundle as of the day it was written (within 13 months).
      const asOf = params.get('asOf') ?? undefined;
      if (
        asOf !== undefined &&
        (!isoDateSchema.safeParse(asOf).success ||
          asOf > day ||
          asOf < addDays(day, -FACTS_AS_OF_MAX_DAYS))
      ) {
        return errors.invalid();
      }
      const facts = await gatherFacts(deps.store, kind, now, asOf);
      log.info('report.facts', { kind, asOf: asOf !== undefined });
      return new Response(`${JSON.stringify(facts, null, 2)}\n`, {
        status: 200,
        headers: attachment(`report-data-${kind}-${day}.json`, 'application/json; charset=utf-8'),
      });
    }

    if (action === 'backup') {
      const recordDone = async () => {
        // Remember the backup for the 30-day reminder. A failure here mustn't fail the download.
        try {
          await recordBackup(deps.store, now);
          log.info('backup.completed', {});
        } catch (error) {
          log.error('backup.record_failed', errorFields(error));
        }
      };
      return new Response(textStream('backup', backupLines(deps.store, now), recordDone), {
        status: 200,
        headers: attachment(
          `household-finance-backup-${day}.jsonl`,
          'application/x-ndjson; charset=utf-8',
        ),
      });
    }

    return errors.notFound();
  });
}
