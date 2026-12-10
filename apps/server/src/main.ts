import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { localSyncRunner } from "./ingestion.js";
import { api } from "./routes.js";
import { Runtime, providers } from "./runtime.js";

const dbPath = resolve(process.env.D2S_DB ?? "data/console.sqlite");
mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
const runtime = new Runtime(dbPath, providers(process.env), localSyncRunner(dbPath));
const app = api(runtime);
const webRoot = fileURLToPath(new URL("../../../web/dist/", import.meta.url));
app.use("*", serveStatic({ root: webRoot }));
const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: Number(process.env.PORT ?? 4173) }, (info) =>
  console.log("Douban2Soul listening on http://127.0.0.1:" + info.port),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () =>
    server.close(() => {
      runtime.close();
      process.exit(0);
    }),
  );
