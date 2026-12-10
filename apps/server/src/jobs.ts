import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { ConsoleJob } from "@douban2soul/contracts";

export type Progress = (stage: string, completed: number, total: number | null) => void;
type Result = { state?: "done" | "partial" | "needs_auth"; detail?: string };
type Work = (progress: Progress, jobId: string) => Promise<Result | void> | Result | void;

export class Jobs {
  private queues: Record<ConsoleJob["domain"], Array<() => Promise<void>>> = { ingestion: [], profiling: [] };
  private active = { ingestion: 0, profiling: 0 };
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS jobs (
      job_id TEXT PRIMARY KEY,domain TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users,state TEXT NOT NULL,
      stage TEXT NOT NULL,completed INTEGER NOT NULL DEFAULT 0,total INTEGER,detail TEXT,updated_at TEXT NOT NULL
    ) STRICT;`);
    db.prepare(
      "UPDATE jobs SET state='interrupted',updated_at=? WHERE job_id GLOB 'web-*' AND state IN ('queued','running')",
    ).run(new Date().toISOString());
  }
  get(id: string) {
    return this.db.prepare("SELECT * FROM jobs WHERE job_id=?").get(id) as ConsoleJob | undefined;
  }
  recent(uid: string) {
    return this.db
      .prepare("SELECT * FROM jobs WHERE user_id=? ORDER BY updated_at DESC,rowid DESC LIMIT 16")
      .all(uid) as ConsoleJob[];
  }
  submit(uid: string, domain: ConsoleJob["domain"], initial: string, work: Work): ConsoleJob {
    const id = "web-" + randomUUID();
    this.db.prepare("INSERT OR IGNORE INTO users(user_id) VALUES (?)").run(uid);
    this.db
      .prepare("INSERT INTO jobs(job_id,domain,user_id,state,stage,updated_at) VALUES (?,?,?,'queued',?,?)")
      .run(id, domain, uid, initial, new Date().toISOString());
    const queued = this.get(id)!;
    this.queues[domain].push(async () => {
      const update = this.db.prepare(
        "UPDATE jobs SET state=?,stage=?,completed=?,total=?,detail=?,updated_at=? WHERE job_id=? AND state IN ('queued','running')",
      );
      let stage = initial,
        completed = 0,
        total: number | null = null,
        last = 0;
      const save = (state: ConsoleJob["state"], detail: string | null = null) =>
        update.run(state, stage, completed, total, detail, new Date().toISOString(), id);
      const progress: Progress = (next, count, size) => {
        const changed = next !== stage;
        stage = next;
        completed = count;
        total = size;
        if (changed || completed === total || Date.now() - last >= 100) {
          save("running");
          last = Date.now();
        }
      };
      try {
        save("running");
        const result = await work(progress, id);
        save(result?.state ?? "done", result?.detail ?? null);
      } catch (err) {
        save("failed", err instanceof Error ? err.message : "Job failed");
      }
    });
    setImmediate(() => this.drain(domain));
    return queued;
  }
  private drain(domain: ConsoleJob["domain"]) {
    const slots = domain === "ingestion" ? 1 : 2;
    while (this.active[domain] < slots && this.queues[domain].length) {
      const work = this.queues[domain].shift()!;
      this.active[domain]++;
      void work().finally(() => {
        this.active[domain]--;
        this.drain(domain);
      });
    }
  }
}
