/**
 * The frame around every signed-in page: bottom tabs on a phone, a left rail from 768 px.
 * The selected tab is Cobalt with a bar on its edge, so it doesn't rely on color alone.
 */
import { useLayoutEffect, useRef, type ComponentType, type SVGProps } from 'react';
import { NavigationType, NavLink, Outlet, useLocation, useNavigationType } from 'react-router';
import { InsightsIcon, MonthIcon, MoreIcon, PlansIcon, ReviewIcon, SharesIcon } from './icons';
import { ViewSwitch } from './ViewSwitch';

interface Tab {
  to: string;
  label: string;
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** Other paths that belong to this tab (the Month tab's Transactions subtab). */
  also?: readonly string[];
}

const TABS: readonly Tab[] = [
  { to: '/', label: 'Month', Icon: MonthIcon, also: ['/transactions', '/log'] },
  { to: '/insights', label: 'Insights', Icon: InsightsIcon },
  { to: '/plans', label: 'Plans', Icon: PlansIcon },
  { to: '/shares', label: 'Shares', Icon: SharesIcon },
  { to: '/review', label: 'Review', Icon: ReviewIcon },
  { to: '/more', label: 'More', Icon: MoreIcon },
];

function TabLink({ tab }: { tab: Tab }) {
  const { pathname } = useLocation();
  const inSubtab = tab.also?.includes(pathname) ?? false;
  return (
    <NavLink
      to={tab.to}
      end={tab.to === '/'}
      aria-current={inSubtab ? 'page' : undefined}
      className={({ isActive: exact }) => {
        const isActive = exact || inSubtab;
        return [
          'relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-small',
          'md:flex-none md:flex-row md:justify-start md:gap-3 md:rounded-lg md:px-3 md:text-body',
          isActive
            ? 'font-semibold text-cobalt before:absolute before:inset-x-3 before:top-0 before:h-0.5 before:rounded-full before:bg-cobalt md:before:inset-x-auto md:before:inset-y-2 md:before:left-0 md:before:h-auto md:before:w-0.5'
            : 'text-ink-2',
        ].join(' ');
      }}
    >
      <tab.Icon className="size-6" />
      <span>{tab.label}</span>
    </NavLink>
  );
}

/**
 * A page opened by a link starts at its top; Back and Forward return to where you were (the
 * browser restores that), and a change within a page (a filter in the address) stays put.
 */
function useTopOnOpen() {
  const { pathname } = useLocation();
  const type = useNavigationType();
  const last = useRef(pathname);
  useLayoutEffect(() => {
    // Only when the page itself changed: the same page with a new month or filter stays put.
    if (last.current === pathname) return;
    last.current = pathname;
    if (type === NavigationType.Push) document.documentElement.scrollTop = 0;
  }, [pathname, type]);
}

export function AppShell() {
  useTopOnOpen();
  return (
    <div className="min-h-dvh md:flex">
      <nav
        aria-label="Main"
        className={[
          'fixed inset-x-0 bottom-0 z-10 flex border-t border-hairline bg-surface pb-[env(safe-area-inset-bottom)]',
          'md:sticky md:top-0 md:h-dvh md:w-56 md:flex-col md:gap-1 md:border-t-0 md:border-r md:p-3 md:pb-3',
        ].join(' ')}
      >
        <p className="hidden px-3 pt-2 pb-4 text-lead font-semibold md:block">Household finance</p>
        {TABS.map((tab) => (
          <TabLink key={tab.to} tab={tab} />
        ))}
      </nav>
      <main className="flex-1 pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0">
        <div className="mx-auto w-full max-w-160 px-4 pt-4 empty:hidden">
          <ViewSwitch />
        </div>
        <Outlet />
      </main>
    </div>
  );
}
