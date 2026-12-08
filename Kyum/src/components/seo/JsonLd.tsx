/**
 * Server-safe JSON-LD block. The root layout renders the site-wide graph once
 * into the static HTML; entity views inject their own graph client-side under
 * a different id (see `@/lib/seo-client`).
 */
export function JsonLd({
  data,
  id,
}: {
  data: Record<string, unknown> | Record<string, unknown>[];
  id?: string;
}) {
  const graph = Array.isArray(data) ? data : [data];
  const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c");
  return <script id={id} type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
