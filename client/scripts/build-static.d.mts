export const PUBLIC_PAGES: string[];
export interface SitemapEntry {
  path: string;
  updated_at: number;
}
export function stripJsonc(text: string): string;
export function robotsFile(site: string): string;
export function sitemapXml(site: string, entries?: SitemapEntry[]): string;
export function sitemapEntries(apiOrigin: string): Promise<SitemapEntry[]>;
export function buildStatic(env?: Record<string, string | undefined>): Promise<{
  out: string;
  server: string;
  site: string;
  publicApi: string;
  tracks: number;
}>;
export function checkBuild(): { out: string; files: string[] };
