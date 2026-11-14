import { afterEach, expect, it, vi } from "vitest";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("loads public catalog without posting an unnecessary guest session", async () => {
  vi.resetModules();
  vi.stubEnv("API_BASE_INTERNAL", "http://127.0.0.1:7860");
  const upstream = vi
    .fn()
    .mockResolvedValue(Response.json({ items: [], next_cursor: null }));
  vi.stubGlobal("fetch", upstream);
  const { serverApi } = await import("../src/lib/server-api");
  await serverApi.charts();
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstream.mock.calls[0]![0]).toContain("/api/v1/charts");
});
it("forwards a signed-in search cookie without sharing the result cache", async () => {
  vi.resetModules();
  const upstream = vi
    .fn()
    .mockImplementation(() =>
      Promise.resolve(Response.json({ items: [], next_cursor: null })),
    );
  vi.stubGlobal("fetch", upstream);
  const { serverApi } = await import("../src/lib/server-api");
  await serverApi.searchTracks("jazz", 24, "auralis_auth=one");
  await serverApi.searchTracks("jazz", 24, "auralis_auth=two");
  expect(upstream).toHaveBeenCalledTimes(2);
  expect(upstream.mock.calls[0]![1].headers.Cookie).toBe("auralis_auth=one");
  expect(upstream.mock.calls[1]![1].headers.Cookie).toBe("auralis_auth=two");
});
