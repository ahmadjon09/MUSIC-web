import type { APIRoute } from "astro";
const base = import.meta.env.API_BASE_INTERNAL || "http://127.0.0.1:7861";
export const proxy: APIRoute = async ({ request, url }) => {
  const headers = new Headers();
  for (const key of [
    "content-type",
    "cookie",
    "range",
    "origin",
    "authorization",
    "x-session-token",
  ]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  // Preserve the public host for the backend origin check; never trust visitor forwarding headers.
  headers.set("host", url.host);
  try {
    const response = await fetch(`${base}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      redirect: "manual",
      signal: request.signal,
      body: ["GET", "HEAD"].includes(request.method)
        ? undefined
        : await request.arrayBuffer(),
    });
    const out = new Headers();
    for (const key of [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
      "retry-after",
    ]) {
      const value = response.headers.get(key);
      if (value) out.set(key, value);
    }
    for (const value of response.headers.getSetCookie())
      out.append("set-cookie", value);
    out.set("cache-control", "no-store");
    return new Response(response.body, {
      status: response.status,
      headers: out,
    });
  } catch {
    return Response.json(
      {
        error: {
          code: "temporarily_unavailable",
          message: "Service temporarily unavailable",
        },
      },
      { status: 503 },
    );
  }
};
