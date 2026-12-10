import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { UserRecord } from "@douban2soul/contracts";
import { IngestionStore } from "./store.js";
import { sync } from "./sync.js";
import { OpencliSource } from "./opencli.js";

const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: {
  db: { type: "string" }, uid: { type: "string" }, file: { type: "string" }, head: { type: "string" },
  profile: { type: "string", default: "default" }, status: { type: "string", default: "collect" },
  limit: { type: "string", default: "0" },
} });
if (!values.db || !values.uid) throw new Error("Usage: ingest import|sync|backfill --db PATH --uid ID [--file JSON] [--limit N]");
const store = new IngestionStore(values.db);
try {
  if (command === "import") {
    if (!values.file) throw new Error("Missing --file for offline import");
    console.log(JSON.stringify({ changed: store.importRecords(values.uid, JSON.parse(readFileSync(values.file, "utf8")), values.head) }));
  } else if (command === "sync" || command === "backfill") {
    const result = await sync(store, new OpencliSource(values.profile!), {
      uid: values.uid, profile: values.profile!, status: UserRecord.shape.my_status.parse(values.status),
      mode: command, limit: Number(values.limit),
    });
    console.log(JSON.stringify(result));
    if (result.state !== "done") process.exitCode = result.state === "needs_auth" ? 77 : 1;
  } else throw new Error("Unknown ingestion command");
} finally {
  store.close();
}
