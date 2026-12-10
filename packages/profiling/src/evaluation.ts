import { isDeepStrictEqual } from "node:util";
import { randomInt, randomUUID } from "node:crypto";
import { Essence, ReviewSignal, Stances, type Dataset, type MovieCatalogItem } from "@douban2soul/contracts";
import { z } from "zod";
import type { AnalysisRun } from "./analysis-store.js";
import { verifyNarrative } from "./narrative.js";
import { computeStats, type SeriesCatalog } from "./index.js";
import { movieFacts } from "./signals.js";

export function auditRun(run: AnalysisRun, dataset: Dataset, catalog: readonly MovieCatalogItem[], series?: SeriesCatalog) {
  if (dataset.user_id !== run.user_id || dataset.dataset_version !== run.dataset_version) throw new Error("Wrong reference dataset");
  const expected = computeStats(dataset, { movie_profiles: new Map(run.movie_profiles.map(p => [p.movie_id,p])), series });
  if (!isDeepStrictEqual(expected, run.stats)) throw new Error("Statistical snapshot differs from source");
  verifyNarrative(run.report,expected,dataset,catalog.map(m => m.movie_id),run.report.tier);
}

function shuffle<T>(input: T[]): T[] {
  const rows = [...input];
  for (let i = rows.length - 1; i > 0; i--) {
    const j = randomInt(i+1);
    [rows[i],rows[j]] = [rows[j],rows[i]];
  }
  return rows;
}

function sample<T>(items: T[], stratum: (item: T) => string, count: number): T[] {
  const bins = new Map<string,T[]>();
  for (const item of items) {
    const key = stratum(item), bin = bins.get(key) ?? [];
    bin.push(item);
    bins.set(key,bin);
  }
  const output: T[] = [];
  for (let i=0; output.length < count; i++) {
    const previous = output.length;
    for (const bin of bins.values()) {
      if (bin[i] !== undefined && output.length < count) output.push(bin[i]);
    }
    if (output.length === previous) break;
  }
  return output;
}

export function evaluationPacket(runs: [AnalysisRun,AnalysisRun], datasets: [Dataset,Dataset], catalog: MovieCatalogItem[]) {
  if (runs[0].user_id === runs[1].user_id) throw new Error("Swap requires two distinct users");
  runs.forEach((run,i) => auditRun(run,datasets[i],catalog));
  const names = new Set([...runs.map(r => r.user_id), ...catalog.flatMap(m => [
    m.title,m.original_title,...m.credits.map(c => c.name),
  ].filter((s): s is string => !!s))]);
  const literals = [...names].sort((a,b) => b.length-a.length);
  const redact = (value: string) => literals.reduce((text,name) => text.replaceAll(name,"[…]"),value);
  const cases = runs.map(run => ({
    report: { code: randomUUID(), claims: run.report.insights.map(c => redact(c.text)) },
    stats: { code: randomUUID(), distribution: run.stats.rating_distribution, pearson_r: run.stats.pearson_r,
      genres: run.stats.groups.genre ?? {}, duration: run.stats.groups.duration ?? {} },
  }));
  const rows = datasets.flatMap(d => d.rows.filter(r => r.record.my_status === "collect"));
  const watched = new Set(rows.map(r => r.record.movie_id));
  const sampledMovies = sample(catalog.filter(m => watched.has(m.movie_id)),m => (m.genres[0] ?? "?") + "/" + Math.floor((m.year ?? 0)/10),40);
  const sampledReviews = sample(rows.filter(r => /\p{Script=Han}/u.test(r.record.my_comment ?? "")),
    r => r.record.user_id + "/" + r.record.my_rating + "/" + (r.movie?.genres[0] ?? "?"),40);
  const movieRows = sampledMovies.map(m => ({ code: randomUUID(), movie_id:m.movie_id,facts: movieFacts(m) }));
  const reviewRows = sampledReviews.map(r => ({ code: randomUUID(),user_id:r.record.user_id,movie_id:r.record.movie_id,text:r.record.my_comment! }));
  return {
    worksheet: { reports: shuffle(cases.map(c => c.report)), statistics: shuffle(cases.map(c => c.stats)),
      movies: movieRows.map(r => ({ code:r.code,facts:r.facts })),
      reviews: reviewRows.map(r => ({ code:r.code,text:r.text })),
    },
    key: { mode: runs.every(r => r.mode === "live") ? "live" : "mock",
      swap: Object.fromEntries(cases.map(c => [c.report.code,c.stats.code])),
      movies: Object.fromEntries(movieRows.map(r => [r.code,runs.flatMap(s => s.movie_profiles).find(p => p.movie_id === r.movie_id) ?? null])),
      reviews: Object.fromEntries(reviewRows.map(r => [r.code,runs.find(s => s.user_id === r.user_id)?.review_signals.find(v => v.movie_id === r.movie_id)?.signal ?? null])),
      verification: runs.flatMap(r => r.report.insights.map(c => c.verification)),
    },
  };
}

export const Judgments = z.object({
  swap: z.record(z.string(),z.string()), movies: z.record(z.string(),Essence), reviews: z.record(z.string(),ReviewSignal),
  generic_claims: z.int().nonnegative(), judged_claims: z.int().positive(),
  feedback: z.array(z.enum(["accurate","off","neutral"])),
});
function f1(pairs: [string,string][]): number {
  const labels = [...new Set(pairs.flat())];
  return labels.reduce((sum,label) => {
    const tp = pairs.filter(([a,b]) => a === label && b === label).length;
    const den = pairs.filter(([a]) => a === label).length + pairs.filter(([,b]) => b === label).length;
    return sum + 2*tp/den;
  },0)/labels.length;
}
export function gradeEvaluation(key: ReturnType<typeof evaluationPacket>["key"], raw: unknown) {
  const grades = Judgments.parse(raw);
  const ids = Object.keys(key.swap);
  const targets = new Set<string>(Object.values(key.swap));
  if (ids.some(id => !grades.swap[id]) || new Set(ids.map(id => grades.swap[id])).size !== 2 ||
    ids.some(id => !targets.has(grades.swap[id]))) throw new Error("Invalid blind matching");
  if (grades.generic_claims > grades.judged_claims || grades.judged_claims !== key.verification.length) {
    throw new Error("Judge every insight once");
  }
  const swap = ids.filter(id => grades.swap[id] === key.swap[id]).length/ids.length;
  const generic = grades.generic_claims/grades.judged_claims;
  const filmIds = Object.keys(key.movies), reviewIds = Object.keys(key.reviews);
  const filmsReady = filmIds.length === 40 && filmIds.every(id => key.movies[id] && grades.movies[id]);
  const reviewsReady = reviewIds.length === 40 && reviewIds.every(id => key.reviews[id] && grades.reviews[id]);
  const dims = Essence.keyof().options;
  const accuracy = filmsReady ? filmIds.reduce((sum,id) => sum + dims.filter(d => {
    const a = key.movies[id]![d], b = grades.movies[id][d];
    if (d === "expression") {
      const x = key.movies[id]!.expression,y = grades.movies[id].expression;
      return x.restraint === y.restraint && JSON.stringify([...new Set(x.themes)].sort()) === JSON.stringify([...new Set(y.themes)].sort());
    }
    return JSON.stringify(a) === JSON.stringify(b);
  }).length,0)/(40*dims.length) : null;
  const noiseF1 = reviewsReady ? f1(reviewIds.map(id => [grades.reviews[id].relevance,key.reviews[id]!.relevance])) : null;
  const stanceF1 = reviewsReady ? f1(reviewIds.flatMap(id => Stances.keyof().options.map(d =>
    [grades.reviews[id].stances[d],key.reviews[id]!.stances[d]] as [string,string]))) : null;
  const resonance = grades.feedback.length ? grades.feedback.filter(v => v === "accurate").length / grades.feedback.length : null;
  const verification = key.verification.length ? key.verification.filter(v => v === "supported").length/key.verification.length : null;
  return { mode:key.mode,swap,generic,essence_accuracy:accuracy,noise_macro_f1:noiseF1,stance_macro_f1:stanceF1,
    verification_rate:verification,resonance,passed:key.mode === "live" && swap >= 0.95 && generic < 0.15 &&
      accuracy !== null && accuracy >= 0.85 && noiseF1 !== null && noiseF1 >= 0.85 && resonance !== null && resonance >= 0.75 };
}
