/**
 * More > Sandbox test tools. Shown only while the app uses Plaid's Sandbox (test banks), for the
 * end-to-end check: ask Plaid to send each kind of webhook, or force a bank to need a new sign-in.
 */
import { useEffect, useRef, useState } from 'react';
import type { SandboxTest } from '../../lib/plaidSchemas';
import { api, ApiError } from '../../app/api';
import type { AppData as DataState } from '../../app/dataContext';
import { Button, GroupedList, Problem, Section } from '../../app/ui';

const TESTS: { test: SandboxTest; label: string; done: string }[] = [
  {
    test: 'sync-webhook',
    label: 'Send a new-transactions webhook',
    done: 'Plaid is sending the webhook. The bank syncs when it arrives.',
  },
  {
    test: 'new-accounts-webhook',
    label: 'Send a new-accounts webhook',
    done: 'Plaid is sending the webhook. "Add accounts" appears when it arrives.',
  },
  {
    test: 'reset-login',
    label: 'Make it need sign-in again',
    done: 'Done. The bank now asks you to reconnect.',
  },
];

export function SandboxTools({ data }: { data: DataState }) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const followUp = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(followUp.current);
    },
    [],
  );
  if (!data.data?.sandbox || data.data.banks.length === 0) return null;

  async function run(itemId: string, test: (typeof TESTS)[number]) {
    setBusy(true);
    try {
      await api('/api/plaid-link/sandbox', { body: { itemId, test: test.test } });
      setMessage({ ok: true, text: test.done });
      // Webhooks and the forced sync land within seconds; look again then.
      clearTimeout(followUp.current);
      followUp.current = setTimeout(data.reload, 5000);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof ApiError ? e.message : 'That test failed.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="sandbox-heading" title="Sandbox test tools">
      <p className="text-ink-2">
        For testing with Plaid&apos;s Sandbox banks only. These disappear once the app uses real
        banks.
      </p>
      <div role="status" aria-live="polite">
        {message &&
          (message.ok ? (
            <p className="text-pine">{message.text}</p>
          ) : (
            <Problem>{message.text}</Problem>
          ))}
      </div>
      <GroupedList label="Sandbox tests">
        {data.data.banks.map((bank) => (
          <li key={bank.id} className="flex flex-col gap-1 p-4">
            <p className="font-semibold">{bank.name}</p>
            {TESTS.map((t) => (
              <Button
                key={t.test}
                kind="quiet"
                className="self-start text-left"
                disabled={busy}
                aria-label={`${t.label} for ${bank.name}`}
                onClick={() => void run(bank.id, t)}
              >
                {t.label}
              </Button>
            ))}
          </li>
        ))}
      </GroupedList>
    </Section>
  );
}
