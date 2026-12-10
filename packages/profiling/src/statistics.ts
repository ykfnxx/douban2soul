import type { Lift, MovieCatalogItem, MovieEssenceProfile, StatsSnapshot, UserRecord } from "@douban2soul/contracts";

import { regionLabels } from "./regions.js";

export function movieDimensions(movie: MovieCatalogItem, profile?: MovieEssenceProfile): Record<string, string[]> {
  const { genres, countries, year, duration } = movie;
  const dims: Record<string, string[]> = { genre: genres, country: countries };
  dims.region = regionLabels(countries);
  if (year !== null) dims.decade = [Math.floor(year / 10) * 10 + "s"];
  if (duration !== null && duration > 0) {
    dims.duration = [duration <= 90 ? "up_to_90" : duration <= 120 ? "91_to_120" : duration <= 150 ? "121_to_150" : "over_150"];
  }
  if (profile) Object.assign(dims, profileTags(profile));
  return dims;
}

export interface Observation {
  record: UserRecord;
  movie: MovieCatalogItem;
  rating: number;
  publicRating: number;
  gap: number;
  profile?: MovieEssenceProfile;
}

export function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function lift(rows: Observation[], globalGap: number, m: number): Lift {
  const rating = mean(rows.map(row => row.rating));
  const rawGap = mean(rows.map(row => row.gap));
  return {
    n: rows.length, mean_rating: rating, mean_public: mean(rows.map(row => row.publicRating)),
    raw_gap: rawGap, raw_lift: rawGap - globalGap,
    shrunk_lift: (rawGap - globalGap) * rows.length / (rows.length + m),
    rating_sd: Math.sqrt(mean(rows.map(row => (row.rating - rating) ** 2))),
  };
}

export function correlation(rows: Observation[]): number | null {
  if (rows.length < 2) return null;
  const x = mean(rows.map(row => row.rating));
  const y = mean(rows.map(row => row.publicRating));
  let xy = 0, xx = 0, yy = 0;
  for (const row of rows) {
    const dx = row.rating - x, dy = row.publicRating - y;
    xy += dx * dy;
    xx += dx * dx;
    yy += dy * dy;
  }
  return xx && yy ? xy / Math.sqrt(xx * yy) : null;
}

export function ratingShape(ratings: number[]): Pick<StatsSnapshot,
  "rating_distribution" | "skewness" | "bimodality" | "rating_shape"> {
  const bins = Object.fromEntries([2, 4, 6, 8, 10].map(r => [r, 0]));
  for (const r of ratings) bins[r]++;
  const n = ratings.length;
  const center = mean(ratings);
  const moment = (power: number) => mean(ratings.map(r => (r - center) ** power));
  const variance = moment(2);
  const skew = variance > 0 ? moment(3) / variance ** 1.5 : null;
  // Adjusted Fisher-Pearson skewness and unbiased excess kurtosis for finite-sample Sarle BC.
  let bc: number | null = null;
  if (skew !== null && n >= 4) {
    const adjustedSkew = skew * Math.sqrt(n * (n - 1)) / (n - 2);
    const excess = (n - 1) * ((n + 1) * (moment(4) / variance ** 2 - 3) + 6) / ((n - 2) * (n - 3));
    bc = (adjustedSkew ** 2 + 1) / (excess + 3 * (n - 1) ** 2 / ((n - 2) * (n - 3)));
  }
  let shape: StatsSnapshot["rating_shape"] = null;
  if (n >= 4) {
    const counts = [2, 4, 6, 8, 10].map(r => bins[r]);
    if (bc !== null && bc > 5 / 9 && bins[2] > bins[4] && bins[10] > bins[8] && bins[6] < Math.min(bins[2], bins[10])) {
      shape = "polarized";
    } else if (counts.every((c, i) => i === 0 || c >= counts[i - 1]) && bins[10] > bins[2]) {
      shape = "high_scores";
    } else if (counts.every((c, i) => i === 0 || c <= counts[i - 1]) && bins[2] > bins[10]) {
      shape = "low_scores";
    } else {
      shape = bins[6] > n / 2 ? "central" : "mixed";
    }
  }
  return { rating_distribution: bins, skewness: skew, bimodality: bc, rating_shape: shape };
}

export function profileTags(p: MovieEssenceProfile): Record<string, string[]> {
  const tags = {
    production: [p.production], narrative: [p.narrative], tone: [p.tone],
    expression: [p.expression.restraint, ...p.expression.themes.map(t => "theme:" + t)],
    pacing: [p.pacing.tempo, "density:" + p.pacing.information_density], ending: [p.ending],
  };
  return Object.fromEntries(Object.entries(tags).map(([key, values]) => [key, values.filter(v => v !== "unclear" && v !== "density:unclear")]));
}

export function tagCounts(rows: Observation[]): Record<string, Record<string, number>> {
  const counts = new Map<string, Map<string, number>>();
  for (const { profile } of rows) {
    if (!profile) continue;
    for (const [dim, tags] of Object.entries(profileTags(profile))) {
      if (!tags.length) continue;
      const bins = counts.get(dim) ?? new Map<string, number>();
      counts.set(dim, bins);
      for (const tag of new Set(tags)) bins.set(tag, (bins.get(tag) ?? 0) + 1);
    }
  }
  return Object.fromEntries([...counts].map(([dim, bins]) => [dim, Object.fromEntries(bins)]));
}

export function score(row: Observation) {
  return { movie_id: row.movie.movie_id, title: row.movie.title, rating: row.rating };
}
