import { z } from "zod";
import { MovieEssenceProfile, StatsSnapshot } from "./profiling.js";
import { ReviewSignal, SoulReport } from "./report.js";

export const AnalysisRun = z.object({
  id: z.uuid(),
  created_at: z.iso.datetime(),
  user_id: z.string(),
  dataset_version: z.int().nonnegative(),
  pipeline_version: z.string(),
  mode: z.enum(["mock", "live"]),
  stats: StatsSnapshot,
  report: SoulReport,
  movie_profiles: z.array(MovieEssenceProfile),
  review_signals: z.array(z.object({ movie_id: z.string(), signal: ReviewSignal })),
  source_films: z
    .array(
      z.object({
        movie_id: z.string(),
        title: z.string().nullable(),
        rating: z.number().nullable(),
        comment: z.string().nullable(),
        long_review: z.string().nullable(),
      }),
    )
    .optional(),
  models: z.array(z.string()),
  usage: z.object({
    jev_calls: z.int(),
    input_tokens: z.int().nullable(),
    output_tokens: z.int().nullable(),
    estimated_jev_usd: z.number().nullable(),
    synthesis_input_tokens: z.int().nullable(),
    synthesis_output_tokens: z.int().nullable(),
    elapsed_ms: z.int(),
  }),
});
export type AnalysisRun = z.infer<typeof AnalysisRun>;

export const CardFeedback = z.enum(["accurate", "off", "neutral"]);
export type CardFeedback = z.infer<typeof CardFeedback>;
export const JobState = z.enum(["queued", "running", "done", "needs_auth", "failed", "interrupted", "partial"]);
export type ConsoleJob = {
  job_id: string;
  user_id: string;
  domain: "ingestion" | "profiling";
  state: z.infer<typeof JobState>;
  stage: string;
  completed: number;
  total: number | null;
  detail: string | null;
  updated_at: string;
};
export type RunVersion = Pick<AnalysisRun, "id" | "created_at" | "dataset_version">;
export type Coverage = { records: number; catalogued: number; complete: number; dataset_version: number };
export type ConsoleStatus = {
  coverage: Coverage;
  sync_available: boolean;
  mode: AnalysisRun["mode"];
  jobs: ConsoleJob[];
};
export type RunComparison = {
  before: RunVersion;
  after: RunVersion;
  metrics: {
    metric: string;
    before: number | null;
    after: number | null;
  }[];
  added_insights: string[];
  removed_insights: string[];
};
