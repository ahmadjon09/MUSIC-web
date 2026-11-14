import { buildApp } from "./app.js";
const app = await buildApp();
await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT || 7861) });
// Probes use the same bounded, throttled adapters as catalog requests.
let probing = false;
const probe = async () => {
  if (probing) return;
  probing = true;
  try {
    await Promise.all(app.catalog.providers.map((p) => p.search("music", 5)));
  } finally {
    probing = false;
  }
};
const timer = setInterval(() => void probe(), 60000);
timer.unref();
void probe();
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    clearInterval(timer);
    await app.close();
    app.db.close();
    process.exit(0);
  });
