// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfflinePage } from '../src/app/OfflinePage';
import { shouldSaveData } from '../src/lib/data-saver';

afterEach(() => vi.unstubAllGlobals());

describe('offline and data saving', () => {
  it('offers the saved library without promising offline streaming', () => {
    render(<MemoryRouter><OfflinePage /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: /offline/i })).toBeTruthy();
    expect(screen.getByRole('link', { name: /open your library/i }).getAttribute('href')).toBe('/library');
    expect(screen.getByText(/aren.t downloaded for offline playback/i)).toBeTruthy();
  });
  it('disables speculative downloads on offline, 2g and data saver connections', () => {
    for (const navigator of [{ onLine: false }, { onLine: true, connection: { saveData: true } }, { onLine: true, connection: { effectiveType: '2g' } }]) {
      vi.stubGlobal('navigator', navigator);
      expect(shouldSaveData()).toBe(true);
    }
    vi.stubGlobal('navigator', { onLine: true, connection: { effectiveType: '4g' } });
    expect(shouldSaveData()).toBe(false);
  });
});
