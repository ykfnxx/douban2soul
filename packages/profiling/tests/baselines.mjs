import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { StatsSnapshot, UserRecord } from "@douban2soul/contracts";
import { CatalogCache } from "../../ingestion/dist/src/catalog-cache.js";
import { parseLegacyCatalog } from "../../ingestion/dist/src/legacy-catalog.js";
import { analyzeUser } from "../dist/src/index.js";

import { referenceSeries } from "./reference-series.mjs";

const dir = process.argv[2];
if (!dir) throw new Error("Usage: pnpm test:baselines <private dataset directory>");
const read = file => JSON.parse(readFileSync(join(dir, file), "utf8"));
const catalog = new CatalogCache(":memory:");
const at = "2026-01-01T00:00:00.000Z";
try {
  catalog.seed(parseLegacyCatalog(read("cache/metadata.json")));
  const reader = {
    readDataset(user_id) {
      return { user_id, dataset_version: 1, rows: read(user_id + ".json").map(mark => ({
        record: UserRecord.parse({
          user_id, movie_id: mark.movieId, my_comment: mark.myComment || null, my_rating: mark.myRating,
          my_status: mark.myStatus, my_date: mark.myDate || null, my_long_review: null, my_tags: [],
          comment_hash: null, first_synced_at: at, updated_at: at,
        }),
        movie: catalog.get(mark.movieId) ?? null,
      })) };
    },
  };
  const s = StatsSnapshot.parse(analyzeUser(reader, "solid-yang", { series: referenceSeries }));
  assert.deepEqual([s.watched, s.rated, s.comparable, s.profile_n], [1733, 1611, 1609, 0]);
  assert.equal(s.rating_shape, "high_scores");
  assert.equal(s.pearson_r.toFixed(3), "0.796");
  assert.equal(s.global_gap.toFixed(4), "-0.2445");
  for (const [g, n, gap] of [
    [s.groups.duration.over_150, 95, "0.63"], [s.groups.country["意大利"], 31, "0.80"],
    [s.groups.country["日本"], 106, "0.50"], [s.groups.region.greater_china, 535, "-0.90"],
  ]) assert.deepEqual([g.n, g.raw_gap.toFixed(2)], [n, gap]);
  const crew = (name, track) => s.crew.find(c => c.name === name && c.track === track);
  for (const [name, n, l] of [
    ["雷德利·斯科特", 13, "1.14"], ["克里斯托弗·诺兰", 10, "0.97"], ["王晶", 22, "-1.76"],
  ]) assert.deepEqual([crew(name, "director").n, crew(name, "director").shrunk_lift.toFixed(2)], [n, l]);
  assert.equal(crew("雷德利·斯科特", "director").classification, "consistent_favorite");
  assert.equal(crew("克里斯托弗·诺兰", "director").classification, "consistent_favorite");
  const h = crew("克里斯·海姆斯沃斯", "lead");
  assert.deepEqual([h.n, h.series[0].n, h.classification], [9, 7, "confounded"]);
  assert.ok(h.counterexamples.some(r => r.movie_id === "6803494" && r.rating === 10));
  assert.equal(crew("本·斯蒂勒", "voice").n, 3);
  assert.equal(crew("本·斯蒂勒", "lead").n, 6);
  assert.ok(!s.crew.some(c => c.movie_ids.includes("25763838")));
  assert.ok(!s.contrarian.higher.some(r => r.movie_id === "25763838"));
  assert.ok(s.contrasts.some(pair => pair.genre === "科幻"));
  const t = StatsSnapshot.parse(analyzeUser(reader, "666"));
  assert.deepEqual([t.watched, t.rated, t.comparable, t.profile_n], [344, 330, 216, 0]);
  assert.equal(t.pearson_r.toFixed(4), "0.4061");
  assert.equal(t.global_gap.toFixed(4), "0.7944");
  assert.deepEqual([t.groups.duration.over_150.n, t.groups.duration.over_150.raw_gap.toFixed(2)], [27, "0.74"]);
  console.log("Both real-data baselines passed (1,609 and 216 comparable films).");
} finally {
  catalog.close();
}
