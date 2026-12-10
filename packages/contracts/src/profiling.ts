import { z } from "zod";
import { DoubanId } from "./catalog.js";

export const Essence = z.object({
  production: z.enum(["arthouse", "auteur_blockbuster", "genre_film", "franchise_sequel", "independent_cult", "unclear"]),
  narrative: z.enum(["linear_plot", "nonlinear_puzzle", "character_study", "poetic", "experimental", "unclear"]),
  tone: z.enum(["epic", "restrained_realism", "dark_satire", "warm", "suspenseful", "light_entertainment", "unclear"]),
  expression: z.object({
    themes: z.array(z.string().trim().min(1)),
    restraint: z.enum(["restrained", "explicit", "didactic", "unclear"]),
  }),
  pacing: z.object({
    tempo: z.enum(["slow", "steady", "brisk", "unclear"]),
    information_density: z.enum(["low", "medium", "high", "unclear"]),
  }),
  ending: z.enum(["uplifting", "bittersweet", "open", "tragic", "unclear"]),
});
export const MovieEssenceProfile = Essence.extend({
  movie_id: DoubanId,
  profile_schema_ver: z.int().positive(),
  corrected_fields: z.array(Essence.keyof()).optional(),
  evidence: z.array(z.string().trim().min(1)).min(1),
});
export type MovieEssenceProfile = z.infer<typeof MovieEssenceProfile>;

export const Lift = z.object({
  n: z.int().positive(), mean_rating: z.number(), mean_public: z.number(),
  raw_gap: z.number(), raw_lift: z.number(), shrunk_lift: z.number(), rating_sd: z.number(),
});
export type Lift = z.infer<typeof Lift>;

const FilmScore = z.object({ movie_id: DoubanId, title: z.string().nullable(), rating: z.number() });
const Counts = z.record(z.string(), z.int().nonnegative());
const TagCounts = z.record(z.string(), Counts);

export const CrewTrack = z.enum(["director", "writer", "writer_director", "lead", "voice"]);
export type CrewTrack = z.infer<typeof CrewTrack>;
export const CrewPreference = Lift.extend({
  person_id: DoubanId.nullable(), name: z.string(), track: CrewTrack,
  classification: z.enum(["consistent_favorite", "divided", "high_exposure", "confounded"]).nullable(),
  movie_ids: z.array(DoubanId),
  series: z.array(z.object({ label: z.string(), n: z.int().positive(), share: z.number() })),
  known_projects: z.int().nonnegative(), unclassified_projects: z.int().nonnegative(),
  counterexamples: z.array(FilmScore),
  profile_n: z.int().nonnegative(),
  profile_concentration: z.array(z.object({ dimension: z.string(), value: z.string(), share: z.number() })),
});
export type CrewPreference = z.infer<typeof CrewPreference>;

const ContrastSide = z.object({
  films: z.array(FilmScore.extend({ comment: z.string() })), profile_n: z.int().nonnegative(), tags: TagCounts,
});
export const ContrastPair = z.object({
  genre: z.string(), n: z.int().positive(), rating_sd: z.number(), high: ContrastSide, low: ContrastSide,
});
export type ContrastPair = z.infer<typeof ContrastPair>;

export const StatsSnapshot = z.object({
  user_id: z.string(), dataset_version: z.int().nonnegative(),
  watched: z.int().nonnegative(), rated: z.int().nonnegative(), comparable: z.int().nonnegative(),
  profile_n: z.int().nonnegative(), global_gap: z.number().nullable(), pearson_r: z.number().nullable(),
  rating_distribution: Counts, skewness: z.number().nullable(), bimodality: z.number().nullable(),
  rating_shape: z.enum(["high_scores", "low_scores", "central", "polarized", "mixed"]).nullable(),
  groups: z.record(z.string(), z.record(z.string(), Lift)),
  contrarian: z.object({
    higher: z.array(FilmScore.extend({ public_rating: z.number(), gap: z.number() })),
    lower: z.array(FilmScore.extend({ public_rating: z.number(), gap: z.number() })),
  }),
  contrasts: z.array(ContrastPair), crew: z.array(CrewPreference),
  partnerships: z.array(Lift.extend({
    director_key: z.string(), director_name: z.string(), collaborator_key: z.string(),
    collaborator_name: z.string(), role: z.enum(["writer", "lead", "voice"]), movie_ids: z.array(DoubanId),
  })),
});
export type StatsSnapshot = z.infer<typeof StatsSnapshot>;
