import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { CardFeedback, Essence, type AnalysisRun, type RunComparison } from "@douban2soul/contracts";
import { OfflineLibrary } from "@douban2soul/ingestion";
import {
  AnalysisStore,
  DecisionClient,
  compatibleLLM,
  jevTransport,
  mockSynthesis,
  mockTransport,
} from "@douban2soul/profiling";
import { Jobs, type Progress } from "./jobs.js";

export type SyncRunner = (
  uid: string,
  action: "sync" | "backfill",
  progress: Progress,
  jobId: string,
) => Promise<{ state: "done" | "partial" | "needs_auth"; detail?: string }>;
export const Correction = Essence.partial()
  .strict()
  .refine((p) => Object.keys(p).length > 0);
export function providers(env: NodeJS.ProcessEnv) {
  const values = [env.TYPESAFE_API_KEY, env.LLM_API_KEY, env.LLM_BASE_URL, env.LLM_MODEL];
  if (values.every((v) => !v))
    return { decision: new DecisionClient("mock", "offline-mock", mockTransport), llm: mockSynthesis };
  if (!values.every(Boolean))
    throw new Error("Live mode requires TYPESAFE_API_KEY, LLM_API_KEY, LLM_BASE_URL and LLM_MODEL");
  return {
    decision: new DecisionClient("live", env.TYPESAFE_DEFAULT_MODEL || "jev-latest", jevTransport()),
    llm: compatibleLLM({ baseURL: env.LLM_BASE_URL!, apiKey: env.LLM_API_KEY!, model: env.LLM_MODEL! }),
  };
}

export class Runtime {
  readonly library: OfflineLibrary;
  readonly reports: AnalysisStore;
  readonly jobs: Jobs;
  private db: DatabaseSync;
  private lock: DatabaseSync;
  constructor(
    path: string,
    readonly model: ReturnType<typeof providers>,
    readonly syncRunner?: SyncRunner,
  ) {
    this.lock = new DatabaseSync(path + ".web-lock");
    try {
      this.lock.exec("BEGIN IMMEDIATE");
    } catch (err) {
      this.lock.close();
      throw err;
    }
    this.library = new OfflineLibrary(path);
    this.reports = new AnalysisStore(path);
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS card_feedback (
        run_id TEXT NOT NULL REFERENCES analysis_runs,card INTEGER NOT NULL,value TEXT NOT NULL,PRIMARY KEY(run_id,card)
      ) STRICT;
      UPDATE card_feedback SET value='neutral' WHERE value='mixed';
      CREATE TABLE IF NOT EXISTS profile_corrections (
        user_id TEXT NOT NULL REFERENCES users,movie_id TEXT NOT NULL,patch TEXT NOT NULL CHECK(json_valid(patch)),
        PRIMARY KEY(user_id,movie_id)
      ) STRICT;`);
    this.jobs = new Jobs(this.db);
  }
  feedback(id: string): Record<string, CardFeedback> {
    return Object.fromEntries(
      this.db
        .prepare("SELECT card,value FROM card_feedback WHERE run_id=?")
        .all(id)
        .map((r) => [r.card, CardFeedback.parse(r.value)]),
    );
  }
  saveFeedback(id: string, card: number, value: CardFeedback) {
    this.db
      .prepare(
        "INSERT INTO card_feedback VALUES (?,?,?) ON CONFLICT(run_id,card) DO UPDATE SET value=excluded.value",
      )
      .run(id, card, value);
  }
  corrections(uid: string): Map<string, z.infer<typeof Correction>> {
    return new Map(
      this.db
        .prepare("SELECT movie_id,patch FROM profile_corrections WHERE user_id=?")
        .all(uid)
        .map((r) => [String(r.movie_id), Correction.parse(JSON.parse(String(r.patch)))]),
    );
  }
  correct(uid: string, id: string, patch: z.infer<typeof Correction>) {
    this.db
      .prepare(
        `INSERT INTO profile_corrections VALUES (?,?,?) ON CONFLICT(user_id,movie_id)
      DO UPDATE SET patch=json_patch(profile_corrections.patch,excluded.patch)`,
      )
      .run(uid, id, JSON.stringify(patch));
  }
  close() {
    this.db.close();
    this.reports.close();
    this.library.close();
    this.lock.close();
  }
}

export function compare(before: AnalysisRun, after: AnalysisRun): RunComparison {
  const version = ({ id, created_at, dataset_version }: AnalysisRun) => ({ id, created_at, dataset_version });
  const metrics = (["watched", "rated", "comparable", "global_gap", "pearson_r", "profile_n"] as const).map(
    (metric) => ({ metric, before: before.stats[metric], after: after.stats[metric] }),
  );
  const claims = (r: AnalysisRun) => r.report.insights.map((c) => c.text);
  const left = claims(before),
    right = claims(after);
  return {
    before: version(before),
    after: version(after),
    metrics,
    added_insights: right.filter((c) => !left.includes(c)),
    removed_insights: left.filter((c) => !right.includes(c)),
  };
}
