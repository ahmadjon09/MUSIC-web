import { expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
const script = fileURLToPath(new URL("../build-redirect.mjs", import.meta.url));
it("publishes an assets-only redirect and preserves requested paths", () => {
  const folder = mkdtempSync(join(tmpdir(), "auralis-redirect-"));
  try {
    const result = spawnSync(process.execPath, [script], {
      cwd: folder,
      env: { ...process.env, APP_ORIGIN: "https://app.example.test" },
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    const config = JSON.parse(
      readFileSync(join(folder, "dist/server/wrangler.json"), "utf8"),
    );
    expect(config.main).toBeUndefined();
    expect(config.assets.directory).toBe("../client");
    expect(readFileSync(join(folder, "dist/client/_redirects"), "utf8")).toBe(
      "/* https://app.example.test/:splat 302\n",
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
it("rejects a redirect loop back to the old frontend host", () => {
  const result = spawnSync(process.execPath, [script], {
    env: {
      ...process.env,
      APP_ORIGIN: "https://auralis-client.example.workers.dev",
    },
    encoding: "utf8",
  });
  expect(result.status).not.toBe(0);
});
