import { z } from "zod";
import { DoubanId } from "./catalog.js";

export const ReportLanguage = z.enum(["zh", "en"]);
export type ReportLanguage = z.infer<typeof ReportLanguage>;

export const Stance = z.enum(["positive", "negative", "mixed", "not_mentioned", "unclear"]);
export const Stances = z.object({
  narrative: Stance, visuals: Stance, acting: Stance, sound: Stance, pacing: Stance, themes: Stance,
});
export const ReviewSignal = z.object({
  relevance: z.enum(["film", "noise", "unclear"]), stances: Stances,
  expression: z.enum(["analytical", "emotional", "ironic", "comparative", "brief", "unclear"]),
  intensity: z.enum(["low", "medium", "high", "unclear"]),
  specificity: z.enum(["impression", "concrete", "technical", "unclear"]),
  cross_reference: z.enum(["present", "not_mentioned", "unclear"]),
});
export type ReviewSignal = z.infer<typeof ReviewSignal>;
export const MetricRef = z.object({ path: z.array(z.string()).min(1), value: z.number() });
export const Insight = z.object({
  dimension: z.enum(["taste", "crew", "scoring", "expression", "viewing_needs", "values", "personality"]),
  text: z.string().trim().min(1), evidence_movie_ids: z.array(DoubanId).min(1),
  counterexample_ids: z.array(DoubanId), metrics: z.array(MetricRef),
});
export const Narrative = z.object({
  insights: z.array(Insight), recommendations: z.array(z.object({ movie_id: DoubanId, reason: z.string().min(1) })).max(8),
});
export type Narrative = z.infer<typeof Narrative>;
export const SoulReport = Narrative.extend({
  insights: z.array(Insight.extend({ verification: z.enum(["supported", "weak", "simulated"]) })),
  tier: z.enum(["starter", "ratings", "full"]), review_count: z.int().nonnegative(),
  limited_dimensions: z.array(Insight.shape.dimension),
});
export type SoulReport = z.infer<typeof SoulReport>;
