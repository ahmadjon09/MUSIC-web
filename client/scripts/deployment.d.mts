export const SITE_ORIGIN: string;
export const SPACE_ORIGIN: string;
export interface Deployment {
  /** Public origin of the site. */
  site: string;
  /** Origin the browser calls for the API; '' means its own origin. */
  publicApi: string;
  /** Origin the dev server forwards /api/* to. */
  internalApi: string;
}
export function deployment(env?: Record<string, string | undefined>, cloudflare?: boolean): Deployment;
/** The origins a deployment needs: the API address has to be named. */
export function requirePublicApi(env?: Record<string, string | undefined>): Deployment;
/** The origins a build is made against: the local build may use the proxy. */
export function buildOrigins(env?: Record<string, string | undefined>): Deployment;
