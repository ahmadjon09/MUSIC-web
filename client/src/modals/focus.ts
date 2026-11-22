/** Capture before navigation makes the app inert (which can blur the opener). */
const openers = new Map<string, HTMLElement>();
export function rememberOpener(token: string): void {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement) || element === document.body) return;
  openers.delete(token);
  openers.set(token, element);
  if (openers.size > 32) openers.delete(openers.keys().next().value!);
}
export function takeOpener(token: string): HTMLElement | undefined {
  const element = openers.get(token);
  openers.delete(token);
  return element;
}
