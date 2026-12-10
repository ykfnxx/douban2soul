import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { CreditRole, MovieFields, type Dataset } from "@douban2soul/contracts";
import type { MoviePatch } from "./catalog-cache.js";
import { OfflineLibrary } from "./offline.js";
import { Mark, type MarkPage, type Status } from "./sync-types.js";

type Checkpoint = { head_id: string | null; pending_head: string | null; offset: number; last_id: string | null };
const requirements = { schema_ver: 2, fields: MovieFields.keyof().options, credit_roles: CreditRole.options };

export class IngestionStore extends OfflineLibrary {
  constructor(private readonly path: string) {
    super(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_checkpoints (
        user_id TEXT NOT NULL REFERENCES users, status TEXT NOT NULL, head_id TEXT, pending_head TEXT,
        offset INTEGER NOT NULL DEFAULT 0, last_id TEXT, last_success TEXT, PRIMARY KEY(user_id, status)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS jobs (
        job_id TEXT PRIMARY KEY, domain TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users, state TEXT NOT NULL,
        stage TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, total INTEGER, detail TEXT, updated_at TEXT NOT NULL
      ) STRICT;
    `);
  }

  importRecords(uid: string, input: unknown, headId?: string): number {
    const marks = Mark.array().parse(input);
    return this.transaction(() => {
      const changed = this.saveMarks(uid, marks);
      if (headId) {
        const head = marks.find(mark => mark.movieId === headId);
        if (!head) throw new Error("Initial sync head must belong to the input export");
        this.db.prepare(`INSERT OR IGNORE INTO sync_checkpoints(user_id,status,head_id) VALUES (?,?,?)`)
          .run(uid, head.myStatus, headId);
      }
      return changed;
    });
  }

  override readDataset(uid: string): Dataset {
    if (!this.db.prepare("SELECT 1 FROM users WHERE user_id=?").get(uid)) throw new Error("Unknown dataset: " + uid);
    return super.readDataset(uid);
  }

  async withJob<T>(uid: string, profile: string, status: Status, run: (id: string) => Promise<T>, queuedJobId?: string): Promise<T> {
    // A separate SQLite writer lock serializes browser access across processes and
    // releases on process death. Main DB transactions can commit after every page/film.
    const lock = new DatabaseSync(this.path === ":memory:" ? ":memory:" : this.path + ".ingestion-lock");
    try {
      lock.exec("BEGIN IMMEDIATE");
      const id = queuedJobId ?? randomUUID();
      this.transaction(() => {
        this.db.prepare(`INSERT INTO users(user_id,opencli_profile) VALUES (?,?)
          ON CONFLICT(user_id) DO UPDATE SET opencli_profile=excluded.opencli_profile`).run(uid, profile);
        this.db.prepare("INSERT OR IGNORE INTO sync_checkpoints(user_id,status) VALUES (?,?)").run(uid,status);
        this.db.prepare("UPDATE jobs SET state='interrupted' WHERE domain='ingestion' AND state='running' AND job_id NOT GLOB 'web-*'").run();
        if (queuedJobId) {
          this.progress(id, "running", "preflight", 0, null);
        } else {
          this.db.prepare(`INSERT INTO jobs(job_id,domain,user_id,state,stage,updated_at)
            VALUES (?,'ingestion',?,'running','preflight',?)`).run(id, uid, new Date().toISOString());
        }
      });
      return await run(id);
    } finally {
      lock.close();
    }
  }

  progress(id: string, state: string, stage: string, completed: number, total: number | null, detail: string | null = null) {
    this.db.prepare(`UPDATE jobs SET state=?,stage=?,completed=?,total=?,detail=?,updated_at=? WHERE job_id=?`)
      .run(state,stage,completed,total,detail,new Date().toISOString(),id);
  }

  checkpoint(uid: string, status: Status): Checkpoint {
    return this.db.prepare("SELECT head_id,pending_head,offset,last_id FROM sync_checkpoints WHERE user_id=? AND status=?")
      .get(uid,status) as Checkpoint;
  }

  resetCursor(uid: string, status: Status): void {
    this.db.prepare("UPDATE sync_checkpoints SET offset=0,last_id=NULL,pending_head=NULL WHERE user_id=? AND status=?").run(uid,status);
  }

  applyPage(uid: string, status: Status, cp: Checkpoint, page: MarkPage): void {
    const input = page.boundary ? [...page.marks, page.boundary] : page.marks;
    if (input.some(m => m.myStatus !== status)) throw new Error("Unexpected status in marks response");
    this.transaction(() => {
      this.saveMarks(uid, input);
      const head = cp.pending_head ?? input[0]?.movieId ?? cp.head_id;
      if (page.next_offset === null) {
        this.db.prepare(`UPDATE sync_checkpoints SET head_id=?,pending_head=NULL,offset=0,last_id=NULL,last_success=?
          WHERE user_id=? AND status=?`).run(head,new Date().toISOString(),uid,status);
      } else {
        if (!page.marks.length || page.next_offset !== cp.offset + page.marks.length) throw new Error("Invalid marks cursor");
        this.db.prepare(`UPDATE sync_checkpoints SET pending_head=?,offset=?,last_id=? WHERE user_id=? AND status=?`)
          .run(head,page.next_offset,page.marks.at(-1)!.movieId,uid,status);
      }
    });
  }

  missing(uid: string, limit: number): string[] {
    const rows = this.db.prepare(`SELECT movie_id FROM user_records WHERE user_id=?
      ORDER BY (json_extract(facts,'$.my_comment') IS NOT NULL) DESC, json_extract(facts,'$.my_rating') DESC, movie_id`).iterate(uid);
    const missing: string[] = [];
    for (const row of rows) {
      const id = String(row.movie_id);
      if (!this.getIfComplete(id, requirements)) missing.push(id);
      if (limit > 0 && missing.length >= limit) break;
    }
    return missing;
  }

  backfill(patch: MoviePatch): void {
    this.transaction(() => {
      this.write(patch);
      this.db.prepare(`UPDATE users SET dataset_version=dataset_version+1
        WHERE user_id IN (SELECT user_id FROM user_records WHERE movie_id=?)`).run(patch.movie_id);
    });
  }
}
