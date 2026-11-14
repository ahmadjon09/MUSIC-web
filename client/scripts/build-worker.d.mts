export function stripJsonc(text: string): string;
export function serverConfig(
  base: Record<string, any>,
  apiOrigin: string,
): Record<string, any> & { main: string; assets: Record<string, any>; vars: Record<string, string> };
export function buildWorker(env?: Record<string, string | undefined>): Promise<{ out: string; apiOrigin: string }>;
