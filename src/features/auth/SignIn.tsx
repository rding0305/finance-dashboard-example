/**
 * The sign-in screen. Keeps what was typed when sign-in fails, says exactly what went wrong,
 * and turns a rate-limit reply into how long to wait.
 */
import { useId, useState } from 'react';
import { ApiError } from '../../app/api';
import { useSession } from '../../app/sessionContext';
import { Button, Problem } from '../../app/ui';

function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.';
  if (error.status === 429 && error.retryAfter !== null) {
    const minutes = Math.ceil(error.retryAfter / 60);
    return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
  }
  return error.message;
}

export function SignIn() {
  const { signIn } = useSession();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = { user: useId(), pass: useId(), error: useId() };

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await signIn(username.trim(), password);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  }

  const field =
    'mt-1 block min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 text-body text-ink';

  return (
    <main className="mx-auto w-full max-w-100 px-4 pt-[16vh] pb-10">
      <h1 className="text-display font-semibold">Household finance</h1>
      <p className="mt-2 text-ink-2">Sign in to see where the month stands.</p>

      <form
        className="mt-8 flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        aria-describedby={error ? ids.error : undefined}
        noValidate
      >
        <div>
          <label htmlFor={ids.user} className="font-semibold">
            Username
          </label>
          <input
            id={ids.user}
            className={field}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor={ids.pass} className="font-semibold">
            Password
          </label>
          <div className="relative">
            <input
              id={ids.pass}
              className={`${field} pr-20`}
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
            <Button
              kind="quiet"
              className="absolute top-0 right-1"
              aria-pressed={showPassword}
              onClick={() => {
                setShowPassword((s) => !s);
              }}
            >
              {showPassword ? 'Hide' : 'Show'}
            </Button>
          </div>
        </div>

        <div id={ids.error} role="alert" aria-live="assertive">
          {error && <Problem>{error}</Problem>}
        </div>

        <Button type="submit" disabled={busy || !username.trim() || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </main>
  );
}
