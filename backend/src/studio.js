import proxy from "@fastify/http-proxy";

// Only the optional local Gradio service is proxied here. Catalog and media routes stay in Node.
export async function registerStudio(
  app,
  upstream,
  { redirectRoot = true } = {},
) {
  const target = new URL(upstream);
  if (
    target.protocol !== "http:" ||
    target.hostname !== "127.0.0.1" ||
    target.username ||
    target.password ||
    target.pathname !== "/" ||
    target.search ||
    target.hash
  ) {
    throw new Error("Studio must use a loopback HTTP origin");
  }
  if (redirectRoot)
    app.get("/", async (_, reply) => reply.redirect("/studio/"));
  await app.register(proxy, {
    upstream: target.origin,
    prefix: "/studio",
    http2: false,
    websocket: false,
    internalRewriteLocationHeader: false,
    preHandler(request, reply, done) {
      if (Number(request.headers["content-length"] || 0) > 26 * 1024 * 1024) {
        reply.code(413).send({ error: { message: "Audio file is too large" } });
        return;
      }
      done();
    },
    // Gradio queue responses use SSE and can legitimately wait for GPU allocation.
    undici: { headersTimeout: 180000, bodyTimeout: 180000 },
    replyOptions: {
      rewriteRequestHeaders(request, headers) {
        const result = { ...headers };
        // The studio has no access to music-account credentials.
        delete result.cookie;
        delete result.authorization;
        delete result["x-session-token"];
        result["x-forwarded-host"] = request.headers.host;
        return result;
      },
    },
  });
}
