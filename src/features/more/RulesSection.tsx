/** More > Rules: the categorization rules in the order they run; move or delete each. */
import { useState } from 'react';
import { categoryIndex } from '../../lib/categories';
import { describeRule } from '../../lib/rules';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { Button, GroupedList, Problem, Section } from '../../app/ui';

export function RulesSection() {
  const { data, reload } = useAppData();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const cats = categoryIndex(data.categories);

  async function run(action: string, body: object) {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/api/edit/${action}`, { body });
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'That change failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="rules-heading" title="Rules">
      <p className="text-ink-2">
        The first matching rule sets the category of newly synced charges. Rules never change a
        charge you edited. Make one from any transaction&apos;s edit sheet.
      </p>
      {data.rules.length === 0 ? (
        <p>No rules yet.</p>
      ) : (
        <GroupedList label="Rules, in the order they run">
          {data.rules.map((rule, i) => {
            const text = describeRule(rule, cats.get(rule.category).name);
            return (
              <li key={rule.id} className="flex flex-col gap-1 p-4">
                <p>{text}</p>
                <div className="flex flex-wrap gap-x-2">
                  <Button
                    kind="quiet"
                    disabled={busy || i === 0}
                    aria-label={`Move up: ${text}`}
                    onClick={() => void run('rule-move', { id: rule.id, direction: 'up' })}
                  >
                    Move up
                  </Button>
                  <Button
                    kind="quiet"
                    disabled={busy || i === data.rules.length - 1}
                    aria-label={`Move down: ${text}`}
                    onClick={() => void run('rule-move', { id: rule.id, direction: 'down' })}
                  >
                    Move down
                  </Button>
                  <Button
                    kind="subtle"
                    disabled={busy}
                    aria-label={`Delete: ${text}`}
                    onClick={() => void run('rule-delete', { id: rule.id })}
                  >
                    Delete
                  </Button>
                </div>
              </li>
            );
          })}
        </GroupedList>
      )}
      {problem && <Problem>{problem}</Problem>}
    </Section>
  );
}
