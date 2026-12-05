import type { StaticRouteMeta } from './seoMeta';
import { buildStaticJsonLd } from './seoMeta';
import { ClientEntry } from './ClientEntry';

export function StaticRouteShell({ meta }: { meta: StaticRouteMeta }) {
  const jsonLd = JSON.stringify(buildStaticJsonLd(meta)).replace(/</g, '\\u003c');
  return (
    <>
      <script
        id="site-metadata"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd }}
      />
      <ClientEntry />
    </>
  );
}
