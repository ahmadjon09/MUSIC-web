import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import staticFiles from "@fastify/static";

export async function registerWebsite(app, directory) {
  const dist = resolve(directory);
  const { handler } = await import(
    pathToFileURL(join(dist, "server/entry.mjs")).href
  );
  if (typeof handler !== "function")
    throw new Error("Website requires the Node middleware build");
  await app.register(staticFiles, {
    root: join(dist, "client"),
    wildcard: false,
    index: false,
    redirect: false,
    cacheControl: false,
  });
  // API/media/studio routes are more specific and never enter the page renderer.
  app.route({
    method: ["GET", "HEAD"],
    url: "/*",
    handler: async (request, reply) => {
      const path = decodeURIComponent(request.url.split("?")[0]);
      if (/^\/(api|media|studio)(\/|$)/.test(path)) {
        return reply
          .code(404)
          .send({ error: { code: "not_found", message: "Not available" } });
      }
      reply.hijack();
      await handler(request.raw, reply.raw, () => {
        if (!reply.raw.headersSent)
          reply.raw.writeHead(404, { "content-type": "text/plain" });
        reply.raw.end("Page not found");
      });
    },
  });
}
