import assert from "node:assert/strict";
import test from "node:test";
import { MovieEssenceProfile, StatsSnapshot, type Dataset, type UserRecord } from "@douban2soul/contracts";
import { analyzeUser, computeStats } from "../src/index.js";

const time = "2026-01-01T00:00:00.000Z";
function film(i: number, rating: UserRecord["my_rating"]): Dataset["rows"][number] {
  const id = String(i);
  return {
    record: { movie_id: id, user_id: "sample", my_rating: rating, my_status: "collect", my_comment: "Sample " + i,
      my_tags: [], my_long_review: null, my_date: null, comment_hash: null, first_synced_at: time, updated_at: time },
    movie: { movie_id: id, title: id, original_title: null, year: 2001, duration: 150, countries: ["中国大陆", "中国香港"],
      genres: ["Drama"], imdb_id: null, summary: null, hot_comments: [], awards: [],
      douban_rating: 7, rating_count: 100, schema_ver: 2, updated_at: time, credits: [] },
  };
}
function dataset(rows: Dataset["rows"]): Dataset {
  return { user_id: "sample", dataset_version: 3, rows };
}
const profile = (id: string, tone: "epic" | "dark_satire") => MovieEssenceProfile.parse({
  movie_id: id, profile_schema_ver: 1, evidence: ["Supplied synopsis"], production: "genre_film",
  narrative: "linear_plot", tone, expression: { themes: ["family"], restraint: "explicit" },
  pacing: { tempo: "steady", information_density: "medium" }, ending: "bittersweet",
});

test("counts personal ratings independently and applies public score and vote gates before all comparisons", () => {
  const rows = [film(1, 10), film(2, 2), film(3, 6), film(4, 10), film(5, 8), film(6, null)];
  rows[1].movie!.douban_rating = 0;
  rows[2].movie!.rating_count = 99;
  rows[3].record.my_status = "wish";
  rows[4].movie = null;
  const result = analyzeUser({ readDataset: id => { assert.equal(id, "sample"); return dataset(rows); } }, "sample");
  assert.deepEqual([result.watched, result.rated, result.comparable], [5, 4, 1]);
  assert.equal(result.pearson_r, null);
  assert.equal(result.global_gap, 3);
  assert.equal(result.groups.region.greater_china.n, 1);
  assert.deepEqual(result.contrarian.higher.map(r => r.movie_id), ["1"]);
  assert.equal(result.groups.duration["121_to_150"].n, 1);
  assert.ok(StatsSnapshot.safeParse(result).success);
});

test("centers and shrinks each L0 dimension, includes unreviewed films, and pairs commented extremes", () => {
  const rows = Array.from({ length: 12 }, (_, i) => film(i + 1, i % 2 === 0 ? 10 : 2));
  rows[0].record.my_comment = null;
  const profiles = new Map(rows.slice(0, 10).map(({ record }) =>
    [record.movie_id, profile(record.movie_id, record.my_rating === 10 ? "epic" : "dark_satire")]));
  const stats = computeStats(dataset(rows), { movie_profiles: profiles });
  assert.equal(stats.profile_n, 10);
  assert.equal(stats.global_gap, -1);
  assert.equal(stats.groups.tone.epic.raw_gap, 3);
  assert.equal(stats.groups.tone.epic.raw_lift, 4);
  assert.equal(stats.groups.tone.epic.shrunk_lift, 4 * 5 / 15);
  for (const dim of ["production", "narrative", "tone", "expression", "pacing", "ending"]) assert.ok(stats.groups[dim]);
  assert.equal(stats.contrasts[0].high.films.length, 5);
  assert.equal(stats.contrasts[0].high.tags.tone.epic, 4);
  assert.equal(stats.contrasts[0].low.tags.tone.dark_satire, 5);
  assert.equal(stats.rating_shape, "polarized");
  assert.deepEqual(stats, computeStats(dataset([...rows].reverse()), { movie_profiles: profiles }));
});

test("splits writer/director and voice credits, checks billing and deconfounds series with counterevidence", () => {
  const rows = Array.from({ length: 10 }, (_, i) => film(i + 1, i < 4 ? 2 : 10));
  const credit = (person_id: string, role: "director" | "writer" | "cast", billing_order: number | null = null) =>
    ({ person_id, name: "Person " + person_id, role, billing_order });
  for (const [i, row] of rows.entries()) {
    row.movie!.credits = [credit("71", "director"), credit("71", "writer"), credit("72", "writer"),
      credit("73", "cast", 3), credit("74", "cast", 4), credit("76", "cast", null)];
    if (i >= 6) {
      row.movie!.genres = ["动画"];
      row.movie!.credits.push(credit("75", "writer"));
    }
  }
  const catalog = new Map(rows.map(({ movie }, i) => [movie!.movie_id, i < 4 ? "A" : null]));
  const result = computeStats(dataset(rows), { series: catalog });
  assert.ok(StatsSnapshot.safeParse(result).success);
  const member = (id: string, track: string) => result.crew.find(c => c.person_id === id && c.track === track)!;
  assert.equal(member("71", "writer_director").n, 10);
  assert.equal(member("72", "writer").n, 10);
  const lead = member("73", "lead");
  assert.equal(lead.n, 6);
  assert.equal(lead.known_projects, 3);
  assert.equal(lead.classification, "confounded");
  assert.deepEqual(lead.counterexamples.map(c => c.movie_id), ["5", "6"]);
  assert.equal(member("73", "voice").n, 4);
  assert.ok(!result.crew.some(c => ["74", "76"].includes(c.person_id!)));
  assert.ok(result.partnerships.some(p => p.director_key === "71" && p.collaborator_key === "75" && p.role === "writer"));
  assert.ok(!result.partnerships.some(p => p.director_key === p.collaborator_key));
});

test("empty and constant samples expose undefined statistics", () => {
  const empty = StatsSnapshot.parse(computeStats(dataset([])));
  assert.equal(empty.global_gap, null);
  assert.equal(empty.bimodality, null);
  const constant = computeStats(dataset([film(1, 8), film(2, 8), film(3, 8), film(4, 8)]));
  assert.equal(constant.skewness, null);
  assert.equal(constant.bimodality, null);
  assert.equal(constant.pearson_r, null);
});

test("classifies repeated positive, divided and negative work and leaves low evidence unclassified", () => {
  const ratings = [10, 10, 10, 10, 10, 2, 4, 10, 2, 10, 2, 4, 2, 4, 2] as const;
  const rows = ratings.map((rating, i) => film(i + 1, rating));
  rows.forEach((row, i) => {
    row.movie!.credits = [{ name: ["A", "B", "C"][Math.floor(i / 5)], person_id: null,
      role: "director", billing_order: 1 }];
  });
  const series = new Map(rows.map(row => [row.movie!.movie_id, null]));
  const prefs = computeStats(dataset(rows), { series }).crew;
  assert.deepEqual(Object.fromEntries(prefs.map(c => [c.name, c.classification])),
    { A: "consistent_favorite", B: "divided", C: "high_exposure" });
  assert.equal(computeStats(dataset([rows[0]])).crew[0].classification, null);
});

test("uses normalized local identities for writer tracks and partnership keys", () => {
  const rows = [film(1, 10), film(2, 10), film(3, 2)];
  for (const row of rows.slice(0, 2)) row.movie!.credits = [
    { role: "director", person_id: null, name: "Ａ   Jo", billing_order: 1 },
    { role: "writer", person_id: "123", name: "A Jo", billing_order: 1 },
    { role: "cast", person_id: "456", name: "B", billing_order: 1 },
  ];
  const stats = computeStats(dataset(rows));
  assert.deepEqual(stats.partnerships.map(p => [p.director_key, p.collaborator_key]), [["123", "456"]]);
  assert.deepEqual(stats.crew.filter(c => c.person_id === "123").map(c => c.track).sort(), ["director", "writer_director"]);
});
