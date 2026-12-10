import { IngestionStore, OpencliSource, sync, type SyncSource } from "@douban2soul/ingestion";
import type { SyncRunner } from "./runtime.js";

export function localSyncRunner(path: string, source: SyncSource = new OpencliSource("default")): SyncRunner {
  return async (uid, mode, _progress, queuedJobId) => {
    const store = new IngestionStore(path);
    try {
      const result = await sync(store, source, { uid, profile: "default", status: "collect", mode, limit: 8, queuedJobId });
      return { state: result.state };
    } finally {
      store.close();
    }
  };
}
