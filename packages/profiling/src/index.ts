import type { ContrastPair, Dataset, DatasetReader, MovieEssenceProfile, StatsSnapshot } from "@douban2soul/contracts";
import { crewStats } from "./crew.js";
import { correlation, lift, mean, profileTags, ratingShape, score, tagCounts, type Observation } from "./statistics.js";

import { regionLabels } from "./regions.js";

function dimensions(row: Observation): Record<string, string[]> {
  const { genres, countries, year, duration } = row.movie;
  const dims: Record<string, string[]> = { genre: genres, country: countries };
  dims.region = regionLabels(countries);
  if (year !== null) dims.decade = [Math.floor(year / 10) * 10 + "s"];
  if (duration !== null && duration > 0) {
    dims.duration = [duration <= 90 ? "up_to_90" : duration <= 120 ? "91_to_120" : duration <= 150 ? "121_to_150" : "over_150"];
  }
  if (row.profile) Object.assign(dims, profileTags(row.profile));
  return dims;
}

function contrastSide(rows: Observation[]): ContrastPair["high"] {
  return {
    films: rows.map(row => ({ ...score(row), comment: row.record.my_comment! })),
    profile_n: rows.filter(row => row.profile).length, tags: tagCounts(rows),
  };
}

export type SeriesCatalog = ReadonlyMap<string, string | null>;

export interface StatsInputs {
  movie_profiles?: ReadonlyMap<string, MovieEssenceProfile>;
  series?: SeriesCatalog;
}

export function computeStats(dataset: Dataset, inputs: StatsInputs = {}): StatsSnapshot {
  const watched = dataset.rows.filter(({ record }) => record.my_status === "collect");
  const ratings: number[] = [];
  const rows: Observation[] = [];
  for (const { record, movie } of watched) {
    if (record.my_rating === null) continue;
    ratings.push(record.my_rating);
    if (!movie || movie.douban_rating === null || movie.douban_rating <= 0 ||
      movie.rating_count === null || movie.rating_count < 100) continue;
    rows.push({
      record, movie, rating: record.my_rating, publicRating: movie.douban_rating,
      gap: record.my_rating - movie.douban_rating, profile: inputs.movie_profiles?.get(movie.movie_id),
    });
  }
  rows.sort((a, b) => a.movie.movie_id.localeCompare(b.movie.movie_id));
  const globalGap = rows.length ? mean(rows.map(row => row.gap)) : null;
  const grouped = new Map<string, Map<string, Observation[]>>();
  for (const row of rows) {
    for (const [dim, labels] of Object.entries(dimensions(row))) {
      const buckets = grouped.get(dim) ?? new Map<string, Observation[]>();
      grouped.set(dim, buckets);
      for (const value of new Set(labels)) {
        const bucket = buckets.get(value) ?? [];
        bucket.push(row);
        buckets.set(value, bucket);
      }
    }
  }
  const groups: StatsSnapshot["groups"] = Object.fromEntries([...grouped].map(([dim, buckets]) => [
    dim, Object.fromEntries([...buckets].map(([label, members]) => [label, lift(members, globalGap!, 10)])),
  ]));
  const contrasts: ContrastPair[] = [];
  for (const [genre, members] of grouped.get("genre") ?? []) {
    const { n, rating_sd } = groups.genre[genre];
    if (n < 10 || rating_sd < 2) continue;
    const reviewed = members.filter(row => row.record.my_comment?.trim());
    const high = reviewed.filter(row => row.rating >= 9), low = reviewed.filter(row => row.rating <= 4);
    if (high.length && low.length) contrasts.push({ genre, n, rating_sd, high: contrastSide(high), low: contrastSide(low) });
  }
  contrasts.sort((a, b) => b.rating_sd - a.rating_sd || a.genre.localeCompare(b.genre));
  const ranked = [...rows].sort((a, b) => b.gap - a.gap);
  const asOutlier = (row: Observation) => ({ ...score(row), public_rating: row.publicRating, gap: row.gap });
  return {
    user_id: dataset.user_id, dataset_version: dataset.dataset_version, watched: watched.length, rated: ratings.length,
    comparable: rows.length, profile_n: rows.filter(row => row.profile).length, global_gap: globalGap,
    pearson_r: correlation(rows), ...ratingShape(ratings), groups, contrasts,
    contrarian: {
      higher: ranked.filter(row => row.gap > 0).slice(0, 10).map(asOutlier),
      lower: ranked.filter(row => row.gap < 0).reverse().slice(0, 10).map(asOutlier),
    },
    ...crewStats(rows, globalGap ?? 0, inputs.series ?? new Map()),
  };
}

export function analyzeUser(reader: DatasetReader, userId: string, inputs?: StatsInputs): StatsSnapshot {
  return computeStats(reader.readDataset(userId), inputs);
}

export * from "./decision.js";
export * from "./analysis-store.js";
export * from "./narrative.js";
export * from "./analyze.js";
export * from "./evaluation.js";
