// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { createBrowserRouter, Link, useLocation } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { structureModalHistory } from '../src/modals/history';
import { useModals } from '../src/modals/useModals';

const TRACK = 'p0123456789abcdef';

function Probe() {
  const modals = useModals();
  const location = useLocation();
  return (
    <div>
      <output data-testid="url">{location.pathname + location.search}</output>
      <output data-testid="stack">{modals.stack.map((m) => m.token).join(',')}</output>
      <button onClick={() => modals.open('player')}>open-player</button>
      <button onClick={() => modals.open('queue')}>open-queue</button>
      <button onClick={() => modals.open('track', TRACK)}>open-track</button>
      <button onClick={() => modals.open('track')}>open-bad</button>
      <button onClick={() => modals.replaceTop('auth', 'register')}>replace-auth</button>
      <button onClick={() => modals.open('auth', 'login')}>open-auth</button>
      <button
        onClick={() => {
          modals.close();
          modals.close(); // a double tap
        }}
      >
        close-twice
      </button>
      <button onClick={() => modals.close()}>close</button>
      <button onClick={() => modals.closeAll()}>close-all</button>
      <button onClick={() => modals.goTo('/artist/q1')}>go-artist</button>
      <Link to="/library">to-library</Link>
    </div>
  );
}

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const url = () => screen.getByTestId('url').textContent;
const stack = () => screen.getByTestId('stack').textContent;
const click = async (name: string) => {
  await act(async () => {
    screen.getByText(name).click();
    await sleep(5);
  });
};
const back = async () => {
  await act(async () => {
    window.history.back();
    await sleep(30);
  });
};

function mount(initial: string) {
  window.history.replaceState(null, '', initial);
  structureModalHistory(window.history, window.location); // what main.tsx does before the router starts
  const router = createBrowserRouter([{ path: '*', element: <Probe /> }]);
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
});

describe('Back closes the topmost modal and nothing else', () => {
  it('opening pushes an entry; the browser Back button closes it and stays on the page', async () => {
    mount('/library');
    await click('open-player');
    expect(url()).toBe('/library?modal=player');
    await back();
    expect(url()).toBe('/library');
    expect(stack()).toBe('');
  });

  it('stacked modals close one at a time, in reverse order', async () => {
    mount('/library');
    await click('open-player');
    await click('open-queue');
    await click('open-track');
    expect(stack()).toBe(`player,queue,track.${TRACK}`);
    await back();
    expect(stack()).toBe('player,queue');
    await back();
    expect(stack()).toBe('player');
    await back();
    expect(stack()).toBe('');
    expect(window.location.pathname).toBe('/library');
  });

  it('the on-screen close button does the same as Back, so history stays clean', async () => {
    mount('/library');
    const index = () => (window.history.state as { idx: number }).idx;
    const start = index();
    await click('open-player');
    expect(index()).toBe(start + 1); // opening pushed exactly one entry
    await click('close');
    await sleep(30);
    expect(url()).toBe('/library');
    // closing walked back over that entry; a push would have left the index one higher
    expect(index()).toBe(start);
  });

  it('a double tap on close pops one entry, never two (it must not leave the page)', async () => {
    mount('/start');
    await click('to-library');
    expect(url()).toBe('/library');
    await click('open-player');
    await click('close-twice');
    await sleep(50);
    expect(url()).toBe('/library'); // not /start
  });

  it('refuses to open something invalid, and does not open the same sheet twice in a row', async () => {
    mount('/library');
    await click('open-bad');
    expect(url()).toBe('/library');
    await click('open-queue');
    await click('open-queue');
    expect(stack()).toBe('queue');
    await back();
    expect(url()).toBe('/library'); // one Back was enough: no duplicate entry was pushed
  });

  it('replacing the top modal does not grow history (sign in ⇄ create account)', async () => {
    mount('/profile');
    await click('open-auth');
    const length = window.history.length;
    await click('replace-auth');
    expect(stack()).toBe('auth.register');
    expect(window.history.length).toBe(length);
    await back();
    expect(url()).toBe('/profile'); // a single Back still closes it
  });

  it('closeAll closes every modal in one step', async () => {
    mount('/library');
    await click('open-player');
    await click('open-queue');
    await click('close-all');
    await sleep(30);
    expect(url()).toBe('/library');
  });
});

describe('deep links and refreshes restore the modal, with a stack beneath it', () => {
  it('a link straight to a modal shows it over the page', () => {
    mount(`/library?tab=likes&modal=track.${TRACK}`);
    expect(url()).toBe(`/library?tab=likes&modal=track.${TRACK}`);
    expect(stack()).toBe(`track.${TRACK}`);
  });

  it('Back from a deep-linked modal closes it instead of leaving the app', async () => {
    mount('/library?modal=queue');
    expect(window.history.length).toBeGreaterThanOrEqual(2); // the page entry was put underneath
    await click('close');
    expect(url()).toBe('/library');
    expect(stack()).toBe('');
  });

  it('a deep link to stacked modals unwinds one at a time', async () => {
    mount('/library?modal=player&modal=queue');
    expect(stack()).toBe('player,queue');
    await back();
    expect(stack()).toBe('player');
    await back();
    expect(stack()).toBe('');
    expect(window.location.pathname).toBe('/library');
  });

  it('a refresh keeps the modal and does not rebuild (or double) the stack', async () => {
    mount('/library');
    await click('open-player');
    const length = window.history.length;
    cleanup();
    // "Refresh": the document reloads but the browser keeps the history entry and its state.
    structureModalHistory(window.history, window.location);
    const router = createBrowserRouter([{ path: '*', element: <Probe /> }]);
    render(<RouterProvider router={router} />);
    expect(stack()).toBe('player');
    expect(window.history.length).toBe(length);
    await back();
    expect(url()).toBe('/library');
  });

  it('an invalid modal in the link falls back to the plain page', () => {
    mount('/library?modal=nonsense&modal=track');
    expect(url()).toBe('/library');
    expect(stack()).toBe('');
  });
});

describe('leaving a page from inside a modal', () => {
  it('goes to the destination, and Back from there returns to the page, not to the modal', async () => {
    mount('/library');
    await click('open-player');
    await click('open-queue');
    await click('go-artist');
    await waitFor(() => expect(url()).toBe('/artist/q1'));
    expect(stack()).toBe('');
    await back();
    expect(url()).toBe('/library'); // not /library?modal=player
    expect(stack()).toBe('');
  });

  it('navigates directly when no modal is open', async () => {
    mount('/library');
    await click('go-artist');
    expect(url()).toBe('/artist/q1');
    await back();
    expect(url()).toBe('/library');
  });
});
