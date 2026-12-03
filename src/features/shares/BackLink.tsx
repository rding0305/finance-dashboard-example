/** The way back from a page reached from a list: a stock's page, the score settings. */
import { Link, useLocation, useNavigate } from 'react-router';
import { ChevronLeftIcon } from '../../app/icons';

/** Back to wherever you came from inside the app; the Watchlist when the page was opened cold. */
export function BackLink() {
  const navigate = useNavigate();
  const { key } = useLocation();
  const className = 'inline-flex min-h-11 items-center gap-1 self-start font-semibold text-cobalt';
  return key === 'default' ? (
    <Link to="/shares/watchlist" className={className}>
      <ChevronLeftIcon className="size-5" />
      Watchlist
    </Link>
  ) : (
    <button
      type="button"
      className={className}
      onClick={() => {
        void navigate(-1);
      }}
    >
      <ChevronLeftIcon className="size-5" />
      Back
    </button>
  );
}
