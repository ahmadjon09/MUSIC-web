import { describe, expect, it } from "vitest";
import { deployment } from "../deployment.mjs";
describe("Node deployment", () => {
  it("uses same-origin browser requests", () =>
    expect(deployment().publicApi).toBe(""));
  it("keeps the API on the server", () =>
    expect(
      deployment({ API_BASE_INTERNAL: "http://api:7861" }).internalApi,
    ).toBe("http://api:7861"));
  it("rejects non-HTTP origins", () =>
    expect(() =>
      deployment({ PUBLIC_SITE_URL: "file:///tmp/site" }),
    ).toThrow());
  it("rejects origins with credentials", () =>
    expect(() =>
      deployment({ API_BASE_INTERNAL: "https://user:pass@example.com" }),
    ).toThrow());
  it("rejects API paths", () =>
    expect(() =>
      deployment({ API_BASE_INTERNAL: "https://example.com/api" }),
    ).toThrow());
});
