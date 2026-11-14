import { readdirSync, readFileSync } from "node:fs";
import { join, extname } from "node:path";
const banned = /dydki|sunproxy|soundcloud|cloudflare\s+worker/i;
const failures = [];
function scan(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (["node_modules", ".git", "dist", ".astro"].includes(entry.name))
      continue;
    const file = join(path, entry.name);
    if (entry.isDirectory()) scan(file);
    else if (
      [
        ".ts",
        ".tsx",
        ".astro",
        ".md",
        ".patch",
        ".json",
        ".webmanifest",
        ".css",
        ".html",
        ".svg",
      ].includes(extname(file)) &&
      banned.test(readFileSync(file, "utf8"))
    )
      failures.push(file);
  }
}
// Credentials and provider connection details are confined to server-side adapters.
scan("client/src");
scan("client/public");
scan("docs");
if (banned.test(readFileSync("README.md", "utf8"))) failures.push("README.md");
if (failures.length) {
  console.error("Source-neutral surface audit failed:", failures.join(", "));
  process.exitCode = 1;
} else
  console.log(
    "Source-neutral surface audit passed. Internal adapters and retired code are not public surfaces.",
  );
