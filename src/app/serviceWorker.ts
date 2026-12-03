/** Just what registering needs from `navigator` (absent in browsers without service workers). */
interface Registrar {
  serviceWorker?: { register: (url: string) => Promise<unknown> };
}

/**
 * Registers public/sw.js in the built app, which makes it installable (Add to Home Screen) and
 * quicker to open. Not in development, where it would hold on to old files between edits. The
 * app works the same without it, so a failure is ignored.
 */
export function registerServiceWorker(
  nav: Registrar = navigator,
  production: boolean = import.meta.env.PROD,
): void {
  if (!production || !nav.serviceWorker) return;
  nav.serviceWorker.register('/sw.js').catch(() => {
    // Not installable in this browser: nothing else changes.
  });
}
