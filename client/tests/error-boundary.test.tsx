// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../src/app/ErrorBoundary';

function BrokenApp(): never {
  throw new Error('render failed');
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('application error boundary', () => {
  it('replaces an app-level render crash with a recoverable screen', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <ErrorBoundary resetKey="root">
        <BrokenApp />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Off-beat')).toBeTruthy();
    expect(screen.getByText('Something went wrong showing this screen. The music is still playing.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
