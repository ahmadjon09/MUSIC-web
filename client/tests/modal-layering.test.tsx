// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModalRoute } from '../src/modals/ModalRoute';

describe('modal stacking', () => {
  it('places a sheet opened from the fullscreen player above it', () => {
    const close = vi.fn();
    render(<>
      <ModalRoute label="Player" presentation="fullscreen" depth={0} isTop={false} covered closing={false} onClose={close}>Player</ModalRoute>
      <ModalRoute label="Queue" presentation="sheet" depth={1} isTop covered={false} closing={false} onClose={close}>Queue</ModalRoute>
    </>);
    const player = screen.getByRole('dialog', { name: 'Player', hidden: true }).parentElement!;
    const queue = screen.getByRole('dialog', { name: 'Queue' }).parentElement!;
    expect(Number(queue.style.zIndex)).toBeGreaterThan(Number(player.style.zIndex));
    expect(player.hasAttribute('inert')).toBe(true);
    expect(queue.hasAttribute('inert')).toBe(false);
  });
});
