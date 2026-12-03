/**
 * More: banks, people, your data (backup and export), rules, categories, tools (Regression
 * Explorer), appearance, sign out.
 */
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../../app/api';
import { useSession } from '../../app/sessionContext';
import { readAppearance, setAppearance, type Appearance } from '../../app/theme';
import { Button, Page, Problem, Section } from '../../app/ui';
import { viewName } from '../../lib/people';
import { useAppData } from '../../app/dataContext';
import { useView } from '../../app/viewContext';
import { BanksSection } from '../banks/BanksSection';
import { SandboxTools } from '../banks/SandboxTools';
import { CategoriesSection } from './CategoriesSection';
import { DataSection } from './DataSection';
import { PeopleSection } from './PeopleSection';
import { RulesSection } from './RulesSection';

const CHOICES: { value: Appearance; label: string }[] = [
  { value: 'system', label: 'Match this device' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

function AppearanceSection() {
  const [choice, setChoice] = useState<Appearance>(readAppearance);
  const name = useId();
  return (
    <Section id="appearance-heading" title="Appearance">
      <fieldset className="flex flex-col">
        <legend className="mb-1 text-ink-2">Saved on this device only.</legend>
        {CHOICES.map((c) => (
          <label key={c.value} className="flex min-h-11 items-center gap-3">
            <input
              type="radio"
              name={name}
              value={c.value}
              className="size-5 accent-cobalt"
              checked={choice === c.value}
              onChange={() => {
                setChoice(c.value);
                setAppearance(c.value);
              }}
            />
            {c.label}
          </label>
        ))}
      </fieldset>
    </Section>
  );
}

function ToolsSection() {
  return (
    <Section id="tools-heading" title="Tools">
      <div className="flex flex-col">
        <Link
          to="/more/regression"
          className="min-h-11 self-start content-center font-semibold text-cobalt"
        >
          Regression Explorer
        </Link>
        <p className="text-small text-ink-2">
          Fit a regression to any CSV or JSON table of numbers. The file stays in this browser.
        </p>
      </div>
    </Section>
  );
}

function SignOutSection() {
  const { signOut, signOutEverywhere } = useSession();
  const [error, setError] = useState<string | null>(null);
  return (
    <Section id="signout-heading" title="Sign out">
      <div className="flex flex-wrap gap-3">
        <Button kind="quiet" onClick={() => void signOut()}>
          Sign out
        </Button>
        <Button
          kind="quiet"
          onClick={() => {
            signOutEverywhere().catch((e: unknown) => {
              setError(
                e instanceof ApiError ? e.message : 'Signing out everywhere failed. Try again.',
              );
            });
          }}
        >
          Sign out on every device
        </Button>
      </div>
      {error && <Problem>{error}</Problem>}
    </Section>
  );
}

export function MorePage() {
  const data = useAppData();
  const { view, people } = useView();
  return (
    <Page title="More">
      {view !== 'combined' && (
        <p className="text-ink-2">
          Banks below follow the switcher and show {viewName(view, people)}&apos;s. Everything else
          on this page is shared by both of you.
        </p>
      )}
      <Link to="/accounts" className="min-h-11 self-start content-center font-semibold text-cobalt">
        Accounts and balances
      </Link>
      <BanksSection data={data} />
      <SandboxTools data={data} />
      <PeopleSection />
      <DataSection />
      <RulesSection />
      <CategoriesSection />
      <ToolsSection />
      <AppearanceSection />
      <SignOutSection />
    </Page>
  );
}
