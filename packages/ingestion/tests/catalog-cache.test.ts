import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { MovieCatalogItem } from "@douban2soul/contracts";
import { CatalogCache } from "../src/catalog-cache.js";
import { parseLegacyCatalog } from "../src/legacy-catalog.js";

const legacyFilms = parseLegacyCatalog({
  "100": {
    title: "海岸",
    original_title: "The Shore",
    year: "2002",
    genre: ["Drama"],
    country: "France / Canada",
    douban_rating: 0,
    rating_count: 0,
    director: ["Lin"],
    cast: ["Li"],
  },
});

function openCatalog(t: TestContext): CatalogCache {
  const catalog = new CatalogCache(":memory:");
  t.after(() => catalog.close());
  return catalog;
}

test("imports the legacy catalog once and reads it back from SQLite WAL", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "douban2soul-catalog-"));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, "catalog.sqlite");
  const first = new CatalogCache(path);
  try {
    assert.equal(first.seed(legacyFilms), 1);
    assert.equal(first.seed(legacyFilms), 0);
  } finally {
    first.close();
  }

  const reopened = new CatalogCache(path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
    const film = MovieCatalogItem.parse(reopened.get("100"));
    assert.equal(film.title, "海岸");
    assert.equal(film.year, 2002);
    assert.equal(film.douban_rating, 0);
    assert.deepEqual(film.countries, ["France", "Canada"]);
    assert.equal(film.credits.length, 2);
  } finally {
    db.close();
    reopened.close();
  }
});

test("fetches only on a miss and merges a newer patch without erasing existing fields", async (t) => {
  const catalog = openCatalog(t);
  catalog.seed(legacyFilms);
  const cached = await catalog.getOrFetch("100", { schema_ver: 1, fields: ["genres"] }, async () => {
    assert.fail("A complete cache hit made an external request");
  });
  assert.deepEqual(cached?.genres, ["Drama"]);

  const requirements = { schema_ver: 2, fields: ["summary"], credit_roles: ["writer"] } as const;
  const film = await catalog.getOrFetch("100", requirements, async (movieId) => ({
    movie_id: movieId,
    schema_ver: 2,
    fields: { title: " ", genres: [], original_title: null, summary: "A film about a shore." },
    credits: { writer: [{ person_id: "11", name: "Lin", billing_order: 1 }] },
  }));
  assert.equal(film?.schema_ver, 2);
  assert.equal(film?.title, "海岸");
  assert.equal(film?.original_title, "The Shore");
  assert.deepEqual(film?.genres, ["Drama"]);
  assert.equal(film?.credits.length, 3);
  assert.equal(catalog.seed(legacyFilms), 0);
  assert.deepEqual(await catalog.getOrFetch("100", requirements, async () => {
    assert.fail("A completed backfill made another external request");
  }), film);
});

test("fetches a missing role even when the version matches and caches a known empty result", async (t) => {
  const catalog = openCatalog(t);
  catalog.seed(legacyFilms);
  const requirements = { schema_ver: 1, credit_roles: ["writer"] } as const;
  let calls = 0;
  const found = await catalog.getOrFetch("100", requirements, async (movieId) => {
    calls++;
    return { movie_id: movieId, schema_ver: 1, fields: {}, credits: { writer: [] } };
  });
  assert.equal(calls, 1);
  assert.deepEqual(await catalog.getOrFetch("100", requirements, async () => {
    assert.fail("An observed empty role must be a cache hit");
  }), found);
});

test("fetches omitted nullable fields and caches confirmed absence", async (t) => {
  const catalog = openCatalog(t);
  catalog.seed(legacyFilms);
  const requirements = { schema_ver: 1, fields: ["summary", "imdb_id"] } as const;
  await catalog.getOrFetch("100", requirements, async (movieId) => ({
    movie_id: movieId, schema_ver: 1, fields: { summary: undefined, imdb_id: null },
  }));

  let backfills = 0;
  const confirmed = await catalog.getOrFetch("100", requirements, async (movieId) => {
    backfills++;
    return { movie_id: movieId, schema_ver: 1, fields: { summary: null, title: null } };
  });
  assert.equal(backfills, 1);
  assert.equal(confirmed?.summary, null);
  assert.equal(confirmed?.imdb_id, null);
  assert.equal(confirmed?.title, "海岸");

  assert.deepEqual(await catalog.getOrFetch("100", requirements, async () => {
    assert.fail("Confirmed absence should satisfy the cache requirement");
  }), confirmed);
});

test("keeps two people with the same name separate and shares a stable ID across films", async (t) => {
  const catalog = openCatalog(t);
  const first = { person_id: "11", name: "Lin", billing_order: 2 };
  const second = { person_id: "12", name: "Lin", billing_order: 1 };
  catalog.seed([
    { movie_id: "100", schema_ver: 1, fields: {}, credits: { cast: [first, second] } },
    { movie_id: "200", schema_ver: 1, fields: {}, credits: { director: [{ ...first, name: "Lin A" }] } },
  ]);
  assert.deepEqual(catalog.get("100")?.credits.map(({ person_id, name }) => [person_id, name]), [
    ["12", "Lin"], ["11", "Lin A"],
  ]);
});

test("promotes a legacy credit when its ID arrives and keeps same-name credits in other films provisional", async (t) => {
  const catalog = openCatalog(t);
  const [first] = legacyFilms;
  catalog.seed([first, { ...first, movie_id: "200" }]);

  const enriched = await catalog.getOrFetch("100", { schema_ver: 2 }, async (movieId) => ({
    movie_id: movieId, schema_ver: 2, fields: {},
    credits: { director: [{ person_id: "11", name: "Ｌｉｎ", billing_order: null }] },
  }));
  assert.deepEqual(enriched?.credits.filter(({ role }) => role === "director"), [
    { person_id: "11", name: "Ｌｉｎ", role: "director", billing_order: 1 },
  ]);
  assert.equal(catalog.get("200")?.credits.find(({ role }) => role === "director")?.person_id, null);

  const refreshed = await catalog.getOrFetch("100", { schema_ver: 3 }, async (movieId) => ({
    movie_id: movieId, schema_ver: 3, fields: {},
    credits: { director: [{ person_id: null, name: "Lin", billing_order: null }] },
  }));
  assert.deepEqual(refreshed?.credits.filter(({ role }) => role === "director"), [
    { person_id: "11", name: "Lin", role: "director", billing_order: 1 },
  ]);
});

test("merges a late fetch with fields stored while it was in flight", async (t) => {
  const catalog = openCatalog(t);
  let release!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  const late = catalog.getOrFetch("100", { schema_ver: 1 }, async (movieId) => {
    await paused;
    return { movie_id: movieId, schema_ver: 1, fields: { title: "Old title", summary: "Full summary" } };
  });

  await catalog.getOrFetch("100", { schema_ver: 2 }, async (movieId) => ({
    movie_id: movieId, schema_ver: 2, fields: { title: "The Shore" },
  }));
  release();
  const film = await late;
  assert.equal(film?.title, "The Shore");
  assert.equal(film?.summary, "Full summary");
  assert.equal(film?.schema_ver, 2);
});

test("rejects invalid source data without leaving a partially written batch", async (t) => {
  const catalog = openCatalog(t);
  assert.throws(() => parseLegacyCatalog({ "100": { year: "unknown" } }));
  assert.throws(() => catalog.seed([
    ...legacyFilms,
    { movie_id: "200", schema_ver: 0, fields: {} },
  ]), /CHECK constraint failed/);
  assert.equal(catalog.get("100"), undefined);
  await assert.rejects(catalog.getOrFetch("100", { schema_ver: 1 }, async () => ({
    movie_id: "200", schema_ver: 1, fields: {},
  })), /Catalog fetch for 100 returned 200/);
  assert.equal(catalog.get("200"), undefined);
});
