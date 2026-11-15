/** Stands in for the module vite-plugin-pwa generates, which does not exist while testing. */
export function registerSW(): (reload?: boolean) => Promise<void> {
  return async () => undefined;
}
