/**
 * Routes. Until the session check finishes nothing is shown; signed out, every address shows
 * the sign-in screen (and returns to the same address after signing in).
 */
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { SignIn } from '../features/auth/SignIn';
import { MorePage } from '../features/more/MorePage';
import { RegressionExplorer } from '../features/more/RegressionExplorer';
import { AccountsPage } from '../features/accounts/AccountsPage';
import { InsightsPage } from '../features/insights/InsightsPage';
import { MonthTab } from '../features/month/MonthTab';
import { OAuthReturnPage } from '../features/banks/OAuthReturnPage';
import { PlansPage } from '../features/plans/PlansPage';
import { ScoreSettingsPage } from '../features/shares/ScoreSettings';
import { SharesPage } from '../features/shares/SharesPage';
import { StockPage } from '../features/shares/StockPage';
import { ReviewPage } from '../features/review/ReviewPage';
import { ComingSoon } from '../features/placeholder/ComingSoon';
import { SummaryPage } from '../features/summary/SummaryPage';
import { AppShell } from './AppShell';
import { DataProvider } from './DataProvider';
import { ViewProvider } from './ViewProvider';
import { SessionProvider } from './session';
import { useSession } from './sessionContext';

function Gate() {
  const { state } = useSession();
  if (state === 'checking') {
    return (
      <p className="sr-only" role="status">
        Loading
      </p>
    );
  }
  if (state === 'signed-out') return <SignIn />;
  return (
    <DataProvider>
      <ViewProvider>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<MonthTab view="budget" />} />
            <Route path="transactions" element={<MonthTab view="transactions" />} />
            <Route path="log" element={<MonthTab view="log" />} />
            <Route path="month" element={<ToMonth />} />
            <Route path="accounts" element={<AccountsPage />} />
            <Route path="insights" element={<InsightsPage />} />
            <Route path="plans" element={<PlansPage />} />
            <Route path="shares" element={<SharesPage view="check-in" />} />
            <Route path="shares/holdings" element={<SharesPage view="holdings" />} />
            <Route path="shares/watchlist" element={<SharesPage view="watchlist" />} />
            <Route path="shares/record" element={<SharesPage view="record" />} />
            <Route path="shares/settings" element={<ScoreSettingsPage />} />
            <Route path="shares/stock/:ticker" element={<StockPage />} />
            <Route path="review" element={<ReviewPage />} />
            <Route path="more" element={<MorePage />} />
            <Route path="more/regression" element={<RegressionExplorer />} />
            <Route path="summary/:month" element={<SummaryPage />} />
            <Route path="oauth-return" element={<OAuthReturnPage />} />
            <Route
              path="*"
              element={<ComingSoon title="Not found" later="There's nothing at this address." />}
            />
          </Route>
        </Routes>
      </ViewProvider>
    </DataProvider>
  );
}

/** /month is where people guess the Month tab lives; it's the home page (keeps ?month=). */
function ToMonth() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: '/', search }} replace />;
}

export function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <Gate />
      </SessionProvider>
    </BrowserRouter>
  );
}
