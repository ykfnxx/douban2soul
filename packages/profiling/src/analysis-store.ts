import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { MovieEssenceProfile, ReviewSignal, SoulReport, StatsSnapshot } from "@douban2soul/contracts";

export const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export const AnalysisRun = z.object({
  id: z.uuid(), created_at: z.iso.datetime(), user_id: z.string(), dataset_version: z.int().nonnegative(),
  pipeline_version: z.string(), mode: z.enum(["mock", "live"]), stats: StatsSnapshot, report: SoulReport,
  movie_profiles: z.array(MovieEssenceProfile), review_signals: z.array(z.object({ movie_id: z.string(), signal: ReviewSignal })),
  models: z.array(z.string()), usage: z.object({
    jev_calls: z.int(), input_tokens: z.int().nullable(), output_tokens: z.int().nullable(), estimated_jev_usd: z.number().nullable(),
    synthesis_input_tokens: z.int().nullable(), synthesis_output_tokens: z.int().nullable(), elapsed_ms: z.int(),
  }),
});
export type AnalysisRun = z.infer<typeof AnalysisRun>;

export class AnalysisStore {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS movie_profiles (
        movie_id TEXT NOT NULL, schema_ver INTEGER NOT NULL, provider TEXT NOT NULL, facts_hash TEXT NOT NULL,
        result TEXT NOT NULL CHECK(json_valid(result)), PRIMARY KEY(movie_id,schema_ver,provider)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS review_signals (
        user_id TEXT NOT NULL, movie_id TEXT NOT NULL, comment_hash TEXT NOT NULL, schema_ver INTEGER NOT NULL,
        provider TEXT NOT NULL, result TEXT NOT NULL CHECK(json_valid(result)), PRIMARY KEY(user_id,movie_id,comment_hash,schema_ver,provider)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS analysis_runs (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, dataset_version INTEGER NOT NULL, created_at TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS runs_by_user ON analysis_runs(user_id, created_at);
    `);
  }
  close() { this.db.close(); }
  profile(id: string, namespace: string, factsHash: string) {
    const row = this.db.prepare("SELECT result FROM movie_profiles WHERE movie_id=? AND schema_ver=1 AND provider=? AND facts_hash=?").get(id,namespace,factsHash);
    return row ? MovieEssenceProfile.parse(JSON.parse(String(row.result))) : null;
  }
  putProfile(profile: MovieEssenceProfile, namespace: string, factsHash: string) {
    this.db.prepare(`INSERT INTO movie_profiles VALUES (?,1,?,?,?) ON CONFLICT(movie_id,schema_ver,provider)
      DO UPDATE SET facts_hash=excluded.facts_hash,result=excluded.result`).run(profile.movie_id,namespace,factsHash,JSON.stringify(profile));
  }
  review(uid: string,id: string,digest: string,namespace: string) {
    const row = this.db.prepare("SELECT result FROM review_signals WHERE user_id=? AND movie_id=? AND comment_hash=? AND schema_ver=1 AND provider=?").get(uid,id,digest,namespace);
    return row ? ReviewSignal.parse(JSON.parse(String(row.result))) : null;
  }
  putReview(uid: string,id: string,digest: string,namespace: string,signal: ReviewSignal) {
    this.db.prepare("INSERT OR IGNORE INTO review_signals VALUES (?,?,?,1,?,?)").run(uid,id,digest,namespace,JSON.stringify(signal));
  }
  archive(data: Omit<AnalysisRun,"id"|"created_at">): AnalysisRun {
    const run = AnalysisRun.parse({ ...data, id: randomUUID(), created_at: new Date().toISOString() });
    this.db.prepare("INSERT INTO analysis_runs VALUES (?,?,?,?,?)").run(run.id,run.user_id,run.dataset_version,run.created_at,JSON.stringify(run));
    return run;
  }
  history(uid: string) {
    return this.db.prepare("SELECT id,created_at,dataset_version FROM analysis_runs WHERE user_id=? ORDER BY created_at DESC,rowid DESC").all(uid);
  }
  get(uid: string,id: string) {
    const row = this.db.prepare("SELECT payload FROM analysis_runs WHERE user_id=? AND id=?").get(uid,id);
    return row ? AnalysisRun.parse(JSON.parse(String(row.payload))) : null;
  }
}
