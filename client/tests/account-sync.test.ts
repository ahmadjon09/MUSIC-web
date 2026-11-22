// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTrack } from './helpers';
import type { AccountUser } from '../src/lib/types';
import type { Documents } from '../src/lib/accountSync';

let stop: (() => void) | undefined;
beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); localStorage.clear(); });
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); vi.restoreAllMocks(); });
const user = (id: string) => ({ id } as AccountUser);

async function setup(remote: Documents = {}) {
  const { api } = await import('../src/lib/api');
  const { useAccount } = await import('../src/stores/account');
  const { useLibrary, claimLibrary } = await import('../src/stores/library');
  const { initAccountSync } = await import('../src/lib/accountSync');
  const { syncGuard } = await import('../src/lib/syncGuard');
  useLibrary.getState().hydrate();
  const read = vi.spyOn(api, 'accountState').mockImplementation(async () => structuredClone(remote));
  const patch = vi.spyOn(api, 'patchState').mockImplementation(async (changes) => {
    for (const [key, entry] of Object.entries(changes)) {
      if ((remote[key]?.revision ?? 0) === entry.revision) remote[key] = { value: entry.value, revision: entry.revision + 1 };
    }
    return structuredClone(remote);
  });
  const start = () => { useAccount.setState({ user: user('one') }); stop = initAccountSync(); };
  return { api, useAccount, useLibrary, claimLibrary, syncGuard, read, patch, remote, start };
}

async function settle() { await vi.advanceTimersByTimeAsync(10); }

describe('account document sync', () => {
  it('applies the first response even when subsequent reads have not changed', async () => {
    const track = makeTrack('saved');
    const m = await setup({ 'like:saved': { value: { track, at: 123 }, revision: 1 } });
    m.start(); await settle();
    expect(m.useLibrary.getState().liked.saved).toMatchObject({ id: 'saved' });
    expect(m.useLibrary.getState().likedAt.saved).toBe(123);
  });

  it('does not turn a device-only wipe and reload into cloud tombstones', async () => {
    const m = await setup({ 'like:saved': { value: { track: makeTrack('saved'), at: 123 }, revision: 1 } });
    m.start(); await settle();
    m.useLibrary.getState().wipe(); stop?.();
    stop = (await import('../src/lib/accountSync')).initAccountSync();
    await settle();
    expect(m.remote['like:saved']?.value).not.toBeNull();
    expect(m.useLibrary.getState().liked.saved).toBeTruthy();
  });

  it('polls remote deletions without resurrecting them', async () => {
    const m = await setup({ 'like:saved': { value: { track: makeTrack('saved'), at: 123 }, revision: 1 } });
    m.start(); await settle();
    m.remote['like:saved'] = { value: null, revision: 2 };
    await vi.advanceTimersByTimeAsync(2000);
    expect(m.useLibrary.getState().liked.saved).toBeUndefined();
    expect(m.syncGuard.tombstones.has('like:saved')).toBe(true);
    expect(m.remote['like:saved']?.value).toBeNull();
  });

  it('persists local edits and sends only changed documents', async () => {
    const m = await setup(); m.start(); await settle(); m.patch.mockClear();
    m.useLibrary.getState().createPlaylist('Road trip');
    await vi.advanceTimersByTimeAsync(600);
    expect(m.patch).toHaveBeenCalledTimes(1);
    expect(Object.keys(m.patch.mock.calls[0]![0])).toHaveLength(1);
    expect(Object.values(m.remote).some((entry) => (entry.value as { name?: string })?.name === 'Road trip')).toBe(true);
  });

  it('ignores a bootstrap response after signing out', async () => {
    const m = await setup();
    let resolve!: (value: Documents) => void;
    m.read.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    m.start();
    m.useAccount.setState({ user: null });
    resolve({ 'like:late': { value: { track: makeTrack('late'), at: 1 }, revision: 1 } });
    await settle();
    expect(m.useLibrary.getState().liked.late).toBeUndefined();
    expect(m.patch).not.toHaveBeenCalled();
  });

  it('keeps a different account from uploading the previous library', async () => {
    const m = await setup();
    m.useLibrary.getState().toggleLike(makeTrack('private'));
    m.claimLibrary('one');
    m.claimLibrary('two');
    expect(m.useLibrary.getState().liked.private).toBeUndefined();
    m.useLibrary.getState().toggleLike(makeTrack('other'));
    m.claimLibrary('one');
    expect(m.useLibrary.getState().liked.private).toBeTruthy();
    expect(m.useLibrary.getState().liked.other).toBeUndefined();
  });
});
