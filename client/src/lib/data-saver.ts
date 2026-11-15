/** Avoid speculative downloads when the browser reports a constrained connection. */
export function shouldSaveData(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return navigator.onLine === false || connection?.saveData === true || /^(slow-2g|2g)$/.test(connection?.effectiveType ?? '');
}
