export const SITE_ORIGIN: string;
export const SPACE_ORIGIN: string;
export interface Deployment {
  /** Public origin of the site. */
  site: string;
  /** Origin the browser calls for the API; '' means its own origin. */
  publicApi: string;
  /** Origin the dev server proxies /api/* to. */
  internalApi: string;
}
export function deployment(env?: Record<string, string | undefined>, production?: boolean): Deployment;
