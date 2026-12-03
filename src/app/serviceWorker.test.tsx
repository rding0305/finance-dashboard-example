import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from './serviceWorker';

describe('registerServiceWorker', () => {
  it('registers /sw.js in the built app', () => {
    const register = vi.fn(() => Promise.resolve());
    registerServiceWorker({ serviceWorker: { register } }, true);
    expect(register).toHaveBeenCalledWith('/sw.js');
  });

  it('leaves development alone, and a browser without service workers', () => {
    const register = vi.fn(() => Promise.resolve());
    registerServiceWorker({ serviceWorker: { register } }, false);
    expect(register).not.toHaveBeenCalled();
    expect(() => {
      registerServiceWorker({}, true);
    }).not.toThrow();
  });

  it('ignores a failed registration: the app works without it', async () => {
    const register = vi.fn(() => Promise.reject(new Error('blocked')));
    registerServiceWorker({ serviceWorker: { register } }, true);
    await Promise.resolve();
    expect(register).toHaveBeenCalledOnce();
  });
});
