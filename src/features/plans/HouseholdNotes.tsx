/**
 * Household notes, on Plans: things that are always true about how you handle money ("we pay every
 * card in full on its due date", "my sister lives in Italy"). Every report reads them, whatever
 * its dates, and follows them over its own defaults. Stored as Log entries of the household kind,
 * kept off the Log's timeline. A "Not now" reason on Review can be saved as one too.
 */
import { useId, useState } from 'react';
import type { People } from '../../lib/commonSchemas';
import type { LogRecord } from '../../lib/log';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { Button, GroupedList, Problem, Section } from '../../app/ui';
import { saveHouseholdNote } from './saveHouseholdNote';

const field = 'min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 text-ink';

function NoteForm({
  existing,
  people,
  onDone,
}: {
  existing: { id: string; data: LogRecord } | null;
  people: People | null;
  onDone: (saved: boolean) => void;
}) {
  const [text, setText] = useState(existing?.data.text ?? '');
  const [owner, setOwner] = useState<'' | 'p1' | 'p2'>(
    existing?.data.owner === 'p1' || existing?.data.owner === 'p2' ? existing.data.owner : '',
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const id = useId();

  async function save() {
    if (!text.trim()) {
      setProblem('Write the note.');
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      await saveHouseholdNote(text, owner, existing ?? undefined);
      onDone(true);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
      setSaving(false);
    }
  }

  async function remove() {
    if (!existing) return;
    setSaving(true);
    try {
      await api('/api/edit/log-delete', { body: { id: existing.id } });
      onDone(true);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Deleting failed. Try again.');
      setSaving(false);
    }
  }

  const heading = existing ? 'Edit household note' : 'Add a household note';
  return (
    <form
      aria-label={heading}
      className="flex flex-col gap-4 rounded-xl bg-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label htmlFor={`${id}-text`} className="flex flex-col gap-1 font-semibold">
        What's always true
        <textarea
          id={`${id}-text`}
          className={`${field} min-h-24 py-2 font-normal`}
          maxLength={500}
          placeholder="My sister lives in Italy, and we visit her about once a year."
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
      </label>
      {people && (
        <label htmlFor={`${id}-owner`} className="flex flex-col gap-1 font-semibold">
          Whose
          <select
            id={`${id}-owner`}
            className={field}
            value={owner}
            onChange={(e) => {
              setOwner(e.target.value as '' | 'p1' | 'p2');
            }}
          >
            <option value="">Both of us</option>
            <option value="p1">{people.p1}</option>
            <option value="p2">{people.p2}</option>
          </select>
        </label>
      )}
      {problem && <Problem>{problem}</Problem>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className="px-4" disabled={saving}>
          {existing ? 'Save' : 'Add note'}
        </Button>
        <Button
          kind="quiet"
          className="px-4"
          disabled={saving}
          onClick={() => {
            onDone(false);
          }}
        >
          Cancel
        </Button>
        {existing &&
          (confirmDelete ? (
            <Button kind="danger" className="px-4" disabled={saving} onClick={() => void remove()}>
              Delete for good
            </Button>
          ) : (
            <Button
              kind="subtle"
              className="px-4"
              onClick={() => {
                setConfirmDelete(true);
              }}
            >
              Delete
            </Button>
          ))}
      </div>
    </form>
  );
}

export function HouseholdNotes({ people }: { people: People | null }) {
  const { data, reload } = useAppData();
  const [editing, setEditing] = useState<string | null>(null);
  const notes = (data?.log ?? [])
    .filter((l) => l.data.type === 'household')
    .sort((a, b) => a.data.createdAt.localeCompare(b.data.createdAt));
  const done = (saved: boolean) => {
    setEditing(null);
    if (saved) reload();
  };
  const whose = (owner: LogRecord['owner']) =>
    people && (owner === 'p1' || owner === 'p2') ? people[owner] : null;

  return (
    <Section id="household-notes-heading" title="Household notes">
      <p className="text-ink-2">
        How you handle money, and anything else that's always true. Every report reads these and
        follows them over its own defaults.
      </p>
      {notes.length > 0 && (
        <GroupedList label="Household notes">
          {notes.map((n) =>
            editing === n.id ? (
              <li key={n.id} className="p-2">
                <NoteForm existing={n} people={people} onDone={done} />
              </li>
            ) : (
              <li key={n.id} className="flex items-start justify-between gap-4 p-4">
                <span className="flex flex-col gap-1">
                  <span className="break-words">{n.data.text}</span>
                  {whose(n.data.owner) && (
                    <span className="text-small text-ink-2">{whose(n.data.owner)}</span>
                  )}
                </span>
                <Button
                  kind="subtle"
                  aria-label={`Edit the note: ${n.data.text.slice(0, 40)}`}
                  onClick={() => {
                    setEditing(n.id);
                  }}
                >
                  Edit
                </Button>
              </li>
            ),
          )}
        </GroupedList>
      )}
      {editing === 'new' ? (
        <NoteForm existing={null} people={people} onDone={done} />
      ) : (
        <Button
          kind="quiet"
          className="self-start"
          onClick={() => {
            setEditing('new');
          }}
        >
          Add a household note
        </Button>
      )}
    </Section>
  );
}
