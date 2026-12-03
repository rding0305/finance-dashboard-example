/**
 * More > Categories: add, rename and delete, and say how each spending category sits in the
 * budget (flexible, a set-aside or bills). Deleting asks where its charges, split parts, rules
 * and limits should go (a category of the same kind); Other can't be deleted.
 */
import { useId, useState } from 'react';
import {
  BUDGET_KINDS,
  budgetKindOf,
  OTHER,
  type BudgetKind,
  type Category,
  type CategoryKind,
} from '../../lib/categories';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { Button, GroupedList, Problem, Section } from '../../app/ui';

const KIND_LABEL: Record<CategoryKind, string> = {
  spending: 'Spending',
  income: 'Income (never counted as spending)',
  transfer: 'Transfer (never counted as spending)',
};

/** How a spending category sits in the budget (docs/BUDGET_SPEC.md section 3). */
const BUDGET_KIND_LABEL: Record<BudgetKind, string> = {
  flexible: 'Flexible: a monthly limit',
  setAside: 'Set-aside: counted over the year',
  bills: 'Bills: much the same each month',
};

const field = 'mt-1 block min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 text-ink';

function CategoryItem({ category, all }: { category: Category; all: Category[] }) {
  const { reload } = useAppData();
  const [mode, setMode] = useState<'view' | 'rename' | 'delete'>('view');
  const [name, setName] = useState(category.name);
  const sameKind = all.filter((c) => c.kind === category.kind && c.key !== category.key);
  const [moveTo, setMoveTo] = useState(sameKind[0]?.key ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = { name: useId(), moveTo: useId(), budgetKind: useId() };

  async function run(action: string, body: object) {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/api/edit/${action}`, { body });
      setMode('view');
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'That change failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-2 p-4">
      <p className="font-semibold">{category.name}</p>
      <p className="text-small text-ink-2">{KIND_LABEL[category.kind]}</p>
      {category.kind === 'spending' && mode === 'view' && (
        <div>
          <label htmlFor={ids.budgetKind} className="text-small">
            In the budget, {category.name} is
          </label>
          <select
            id={ids.budgetKind}
            className={field}
            disabled={busy}
            value={budgetKindOf(category)}
            onChange={(e) =>
              void run('category-budget-kind', { key: category.key, budgetKind: e.target.value })
            }
          >
            {BUDGET_KINDS.map((k) => (
              <option key={k} value={k}>
                {BUDGET_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
      )}
      {mode === 'rename' && (
        <div>
          <label htmlFor={ids.name}>New name</label>
          <input
            id={ids.name}
            className={field}
            maxLength={40}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
          <div className="mt-2 flex gap-3">
            <Button
              disabled={busy || !name.trim()}
              onClick={() => void run('category-rename', { key: category.key, name })}
            >
              Save name
            </Button>
            <Button
              kind="quiet"
              onClick={() => {
                setMode('view');
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {mode === 'delete' && (
        <div className="rounded-lg border border-mulberry p-3">
          {sameKind.length === 0 ? (
            <p>There&apos;s no other {category.kind} category to move its charges to.</p>
          ) : (
            <>
              <label htmlFor={ids.moveTo}>Move its charges, rules and limits to</label>
              <select
                id={ids.moveTo}
                className={field}
                value={moveTo}
                onChange={(e) => {
                  setMoveTo(e.target.value);
                }}
              >
                {sameKind.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
              </select>
              <div className="mt-3 flex gap-3">
                <Button
                  kind="danger"
                  disabled={busy}
                  onClick={() => void run('category-delete', { key: category.key, moveTo })}
                >
                  {busy ? 'Deleting…' : `Delete ${category.name}`}
                </Button>
                <Button
                  kind="quiet"
                  onClick={() => {
                    setMode('view');
                  }}
                >
                  Keep it
                </Button>
              </div>
            </>
          )}
        </div>
      )}
      {mode === 'view' && (
        <div className="flex gap-x-2">
          <Button
            kind="quiet"
            aria-label={`Rename ${category.name}`}
            onClick={() => {
              setMode('rename');
            }}
          >
            Rename
          </Button>
          {category.key !== OTHER && (
            <Button
              kind="subtle"
              aria-label={`Delete ${category.name}`}
              onClick={() => {
                setMode('delete');
              }}
            >
              Delete
            </Button>
          )}
        </div>
      )}
      {problem && <Problem>{problem}</Problem>}
    </li>
  );
}

export function CategoriesSection() {
  const { data, reload } = useAppData();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<CategoryKind>('spending');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = { name: useId(), kind: useId() };
  if (!data) return null;

  async function add() {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/edit/category-create', { body: { name: name.trim(), kind } });
      setName('');
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Adding failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="categories-heading" title="Categories">
      <GroupedList label="Categories">
        {data.categories.map((c) => (
          <CategoryItem key={c.key} category={c} all={data.categories} />
        ))}
      </GroupedList>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <div>
          <label htmlFor={ids.name} className="font-semibold">
            New category
          </label>
          <input
            id={ids.name}
            className={field}
            maxLength={40}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor={ids.kind} className="font-semibold">
            Kind
          </label>
          <select
            id={ids.kind}
            className={field}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as CategoryKind);
            }}
          >
            {(Object.keys(KIND_LABEL) as CategoryKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        {problem && <Problem>{problem}</Problem>}
        <Button type="submit" className="self-start" disabled={busy || !name.trim()}>
          Add category
        </Button>
      </form>
    </Section>
  );
}
