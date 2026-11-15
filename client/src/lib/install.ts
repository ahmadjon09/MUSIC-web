/**
 * Installing the app to the home screen.
 *
 * Chromium browsers offer a one-shot install prompt as an event that must be caught
 * early and used later, on a tap. Safari on iOS has no prompt at all (it is Share, then
 * "Add to Home Screen"), so for that we only describe the steps. Both are exposed
 * through one hook.
 */
import { useSyncExternalStore } from 'react';

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

/** Call once at startup, before the browser decides the app is installable. */
export function captureInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferred = event as InstallEvent;
    version += 1;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    version += 1;
    emit();
  });
}

let version = 0;

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return installed || (typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches) || (navigator as { standalone?: boolean }).standalone === true;
}

export const isIos = (): boolean => typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent);

export interface InstallState {
  /** The browser has offered a one-tap install. */
  canPrompt: boolean;
  /** Already running as an installed app. */
  installed: boolean;
  ios: boolean;
  prompt: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
}

async function prompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferred) return 'unavailable';
  const event = deferred;
  deferred = null;
  version += 1;
  emit();
  await event.prompt();
  const { outcome } = await event.userChoice;
  return outcome;
}

export function useInstall(): InstallState {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
    () => 0,
  );
  return { canPrompt: deferred !== null, installed: isStandalone(), ios: isIos(), prompt };
}
