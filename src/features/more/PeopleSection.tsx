/**
 * More > People: the two names for the person switcher. Once both are saved, every screen gets
 * a switcher (one person, the other, or Combined), and Accounts asks whose each account is.
 */
import { useId, useState } from 'react';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { Button, Problem, Section } from '../../app/ui';

export function PeopleSection() {
  const { data, reload } = useAppData();
  const people = data?.people ?? null;
  const [names, setNames] = useState({ p1: people?.p1 ?? '', p2: people?.p2 ?? '' });
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const ids = { p1: useId(), p2: useId() };

  async function save() {
    const p1 = names.p1.trim();
    const p2 = names.p2.trim();
    if (!p1 || !p2) {
      setMessage({ ok: false, text: 'Enter both names.' });
      return;
    }
    setSaving(true);
    try {
      await api('/api/edit/settings', { body: { people: { p1, p2 } } });
      setMessage({
        ok: true,
        text: people
          ? 'Saved.'
          : 'Saved. Now choose whose each account is on Accounts, then use the switcher at the top.',
      });
      reload();
    } catch (e) {
      setMessage({
        ok: false,
        text: e instanceof ApiError ? e.message : 'Saving failed. Try again.',
      });
    } finally {
      setSaving(false);
    }
  }

  const field = (key: 'p1' | 'p2', label: string) => (
    <label htmlFor={ids[key]} className="flex flex-col gap-1">
      {label}
      <input
        id={ids[key]}
        className="min-h-11 w-full max-w-72 rounded-lg border border-ink-2 bg-surface px-3 text-ink"
        maxLength={40}
        autoComplete="off"
        value={names[key]}
        onChange={(e) => {
          setNames({ ...names, [key]: e.target.value });
        }}
      />
    </label>
  );

  return (
    <Section id="people-heading" title="People">
      <p className="text-ink-2">
        See each person&apos;s own accounts and spending, or everything together. Joint accounts
        show in Combined.
      </p>
      <div className="flex flex-wrap gap-4">
        {field('p1', 'First person')}
        {field('p2', 'Second person')}
      </div>
      <Button
        kind="quiet"
        className="self-start px-4"
        disabled={saving}
        onClick={() => void save()}
      >
        Save names
      </Button>
      <div role="status" aria-live="polite">
        {message &&
          (message.ok ? (
            <p className="text-pine">{message.text}</p>
          ) : (
            <Problem>{message.text}</Problem>
          ))}
      </div>
    </Section>
  );
}
