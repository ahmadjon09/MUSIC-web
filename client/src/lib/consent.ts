/** Consent survives reloads, with a memory fallback for blocked storage. */
export const CONSENT_KEY = 'auralis.guest-consent.v1';
let acceptedThisVisit = false;
export function guestAccepted(): boolean {
  if (acceptedThisVisit) return true;
  try { return Boolean(localStorage.getItem(CONSENT_KEY)); } catch { return false; }
}
export function acceptGuestTerms(): void {
  acceptedThisVisit = true;
  try { localStorage.setItem(CONSENT_KEY, JSON.stringify({ version: '2026-11', at: Date.now() })); } catch { /* Memory fallback. */ }
  try { sessionStorage.setItem(CONSENT_KEY, 'accepted'); } catch { /* Memory fallback. */ }
}
