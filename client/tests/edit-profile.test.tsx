// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EditProfileModal from '../src/modals/content/EditProfileModal';
import Profile from '../src/screens/Profile';
import { useAccount } from '../src/stores/account';
import { fakeNetwork, json } from './fake-network';

const SEED = 'a'.repeat(64);
const USER = {
  id: 'u_ada',
  email: 'ada@example.com',
  display_name: 'ada',
  avatar_url: `/api/v1/avatar/${SEED}.svg`,
  created_at: 1_700_000_000,
};

function renderWithRouter(element: React.ReactElement, initialPath = '/profile') {
  const router = createMemoryRouter([{ path: '*', element }], { initialEntries: [initialPath] });
  return { router, ...render(<RouterProvider router={router} />) };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  useAccount.setState({ user: null, stats: null, status: 'out', hydrated: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Profile edit entry point', () => {
  it('shows an Edit profile button when signed in and opens the URL-backed modal', async () => {
    useAccount.setState({ user: USER, stats: { plays: 4, listened_minutes: 10, likes: 2 }, status: 'in' });
    const user = userEvent.setup();
    const { router } = renderWithRouter(<Profile />);

    const editBtn = screen.getByRole('button', { name: /edit profile/i });
    expect(editBtn).toBeTruthy();
    await user.click(editBtn);

    expect(router.state.location.search).toContain('modal=edit-profile');
  });

  it('does not show Edit profile when signed out', () => {
    renderWithRouter(<Profile />);
    expect(screen.queryByRole('button', { name: /edit profile/i })).toBeNull();
  });
});

describe('EditProfileModal', () => {
  it('updates display name and avatar via PATCH /api/v1/me', async () => {
    const net = fakeNetwork();
    useAccount.setState({ user: USER, status: 'in' });
    const user = userEvent.setup();

    renderWithRouter(<EditProfileModal args={[]} />, '/profile?modal=edit-profile');

    const input = screen.getByLabelText(/display name/i) as HTMLInputElement;
    expect(input.value).toBe('ada');

    const saveBtn = screen.getByRole('button', { name: /save changes/i }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true); // disabled until something changes

    await user.clear(input);
    await user.type(input, 'Ada Lovelace');

    // Pick one of the generated avatar options as well.
    const avatarOption = screen.getByRole('button', { name: 'Avatar option 1' });
    await user.click(avatarOption);
    expect(avatarOption.getAttribute('aria-pressed')).toBe('true');

    const newSeed = 'f'.repeat(64);
    net.set('PATCH /api/v1/me', json({ ...USER, display_name: 'Ada Lovelace', avatar_url: `/api/v1/avatar/${newSeed}.svg` }));

    expect(saveBtn.disabled).toBe(false);
    await user.click(saveBtn);

    await waitFor(() => {
      expect(useAccount.getState().user?.display_name).toBe('Ada Lovelace');
    });
    const sent = net.to('/api/v1/me').filter((r) => r.method === 'PATCH')[0]!.body as { display_name?: string; avatar_seed?: string };
    expect(sent.display_name).toBe('Ada Lovelace');
    expect(sent.avatar_seed).toMatch(/^[0-9a-f]{64}$/);
  });

  it('shuffles avatar choices when Shuffle is tapped', async () => {
    useAccount.setState({ user: USER, status: 'in' });
    const user = userEvent.setup();
    renderWithRouter(<EditProfileModal args={[]} />, '/profile?modal=edit-profile');

    await user.click(screen.getByRole('button', { name: /shuffle/i }));
    const saveBtn = screen.getByRole('button', { name: /save changes/i }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
  });

  it('asks the visitor to sign in when opened signed out', () => {
    renderWithRouter(<EditProfileModal args={[]} />, '/profile?modal=edit-profile');
    expect(screen.getByText(/sign in to edit your display name and avatar/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /sign in/i })).toBeTruthy();
  });
});
