import { IngestionStore } from "./store.js";
import { NeedsAuth, type Status, type SyncSource } from "./sync-types.js";

export interface SyncOptions {
  uid: string; profile: string; status: Status; mode: "sync" | "backfill"; limit: number; queuedJobId?: string;
}

export async function sync(store: IngestionStore, source: SyncSource, options: SyncOptions) {
  const { uid, profile, status, mode, limit } = options;
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("Expected a nonnegative backfill limit");
  return store.withJob(uid, profile, status, async job_id => {
    let stage = "preflight", completed = 0, total: number | null = null;
    const failed: string[] = [];
    try {
      let ids = mode === "backfill" ? store.missing(uid, limit) : [];
      if (mode === "sync" || ids.length > 0) await source.preflight();
      if (mode === "sync") {
        stage = "marks";
        let cp = store.checkpoint(uid, status);
        if (cp.offset > 0) {
          // An insertion/deletion since interruption shifts offsets. Verify both
          // the old head and the preceding item before continuing at the saved offset.
          const head = await source.marks(uid, status, 0, null);
          const anchor = await source.marks(uid, status, cp.offset - 1, null);
          if (head.marks[0]?.movieId !== cp.pending_head || anchor.marks[0]?.movieId !== cp.last_id) {
            store.resetCursor(uid, status);
            cp = store.checkpoint(uid, status);
          }
        }
        for (;;) {
          store.progress(job_id, "running", stage, cp.offset, null);
          const page = await source.marks(uid, status, cp.offset, cp.head_id);
          store.applyPage(uid, status, cp, page);
          completed = cp.offset + page.marks.length;
          if (page.next_offset === null) break;
          cp = store.checkpoint(uid, status);
        }
        ids = store.missing(uid, limit);
      }
      stage = "backfill";
      total = ids.length;
      completed = 0;
      store.progress(job_id, "running", stage, completed, total);
      for (let start = 0; start < ids.length; start += 8) {
        const batch = ids.slice(start, start + 8);
        let index = 0;
        for await (const event of source.subjects(batch)) {
          const id = event.kind === "movie" ? event.patch.movie_id : event.movie_id;
          if (id !== batch[index++]) throw new Error("Unexpected movie in backfill stream");
          if (event.kind === "movie") store.backfill(event.patch);
          else failed.push(id);
          store.progress(job_id, "running", stage, ++completed, total);
        }
        if (index !== batch.length) throw new Error("Incomplete backfill stream");
      }
      const state = failed.length ? "partial" : "done";
      store.progress(job_id, state, stage, completed, total, failed.length ? failed.join(",") : null);
      return { job_id, state, completed, failed } as const;
    } catch (error) {
      if (error instanceof NeedsAuth) {
        store.progress(job_id, "needs_auth", stage, completed, total);
        return { job_id, state: "needs_auth", completed, failed } as const;
      }
      store.progress(job_id, "failed", stage, completed, total, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }, options.queuedJobId);
}
