import { afterEach } from 'vitest';

// Every test file starts from a clean browser-like world.
afterEach(async () => {
  if (typeof document !== 'undefined') {
    const { cleanup } = await import('@testing-library/react');
    cleanup();
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('style');
  }
  if (typeof localStorage !== 'undefined') localStorage.clear();
  if (typeof sessionStorage !== 'undefined') sessionStorage.clear();
});
