import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { IngestionStore, sync, NeedsAuth, type Mark, type SyncOptions, type SyncSource, type BatchEvent } from "../src/index.js";

function open(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "d2s-sync-")), path = join(dir, "state.sqlite");
  const store = new IngestionStore(path);
  t.after(() => { store.close(); rmSync(dir, { recursive: true }); });
  return { store, path };
}
const opts: SyncOptions = { uid: "sample", profile: "default", status: "collect", mode: "sync", limit: 0 };
const mark = (id: string): Mark => ({ movieId: id, myStatus: "collect", myDate: "2026-01-01",
  myComment: null, myRating: 8, myTags: ["test"] });
const movie = (id: string): BatchEvent => ({ kind: "movie", patch: {
  movie_id: id, schema_ver: 2, fields: { title: "Example " + id, original_title: null, year: null, genres: [], countries: [],
    duration: null, summary: "Full ".repeat(70), imdb_id: null, hot_comments: [], awards: [], douban_rating: 7.4, rating_count: 120 },
  credits: { director: [], writer: [{ name: "Writer", person_id: "123", billing_order: 1 }], cast: [] },
} });

test("offline import validates atomically, preserves tags on legacy replay, and versions real changes", t => {
  const { store } = open(t);
  const row = { ...mark("1"), myComment: "Review" };
  assert.throws(() => store.importRecords("sample", [row], "99"), /belong/);
  assert.equal(store.importRecords("sample", [row], "1"), 1);
  assert.equal(store.checkpoint("sample", "collect").head_id, "1");
  const before = store.readDataset("sample");
  assert.equal(before.rows[0].record.comment_hash, createHash("sha256").update("Review").digest("hex"));
  assert.equal(store.importRecords("sample", [{ ...row, myTags: undefined }]), 0);
  assert.deepEqual(store.readDataset("sample"), before);
  assert.throws(() => store.importRecords("sample", [mark("2"), mark("x")]));
  assert.deepEqual(store.readDataset("sample"), before);
  store.importRecords("sample", [{ ...row, myComment: "", myRating: 4 }]);
  const after = store.readDataset("sample");
  assert.equal(after.dataset_version, before.dataset_version + 1);
  assert.equal(after.rows[0].record.first_synced_at, before.rows[0].record.first_synced_at);
  assert.equal(after.rows[0].record.comment_hash, null);
});

test("resumes persisted marks and committed batch items, then performs cache-only backfill without preflight", async t => {
  const { store, path } = open(t);
  const seen: number[] = [], batches: string[][] = [];
  let stopPage = true, stopBatch = true, preflights = 0;
  const newest = mark("41"), middle = { ...mark("40"), myComment: "priority" }, last = mark("39");
  const source: SyncSource = {
    async preflight() { preflights++; },
    async marks(_uid, _status, offset, since) {
      seen.push(offset);
      if (since === "41") return { marks: [], boundary: newest, next_offset: null };
      if (offset === 0) return { marks: [newest, middle], boundary: null, next_offset: 2 };
      if (offset === 1) return { marks: [middle,last], boundary: null, next_offset: null };
      if (stopPage) throw new NeedsAuth();
      return { marks: [last], boundary: null, next_offset: null };
    },
    async *subjects(ids) {
      batches.push(ids);
      for (const id of ids) {
        if (stopBatch && id !== "40") throw new NeedsAuth();
        yield movie(id);
      }
    },
  };
  assert.equal((await sync(store, source, opts)).state, "needs_auth");
  assert.equal(store.checkpoint("sample", "collect").offset, 2);
  assert.equal(store.readDataset("sample").rows.length, 2);
  stopPage = false;
  assert.equal((await sync(store, source, opts)).state, "needs_auth");
  assert.deepEqual(seen, [0,2,0,1,2]);
  assert.equal(store.checkpoint("sample", "collect").head_id, "41");
  assert.equal(store.get("40")?.credits[0].person_id, "123");
  stopBatch = false;
  assert.equal((await sync(store, source, { ...opts, mode: "backfill" })).state, "done");
  assert.deepEqual(batches, [["40","39","41"],["39","41"]]);
  assert.ok(store.get("41")!.summary!.length > 200);
  const snapshot = store.readDataset("sample");
  assert.equal((await sync(store, source, { ...opts, mode: "backfill" })).completed, 0);
  assert.equal(preflights, 3);
  assert.equal((await sync(store, source, opts)).state, "done");
  assert.deepEqual(snapshot, store.readDataset("sample"));
  assert.deepEqual(seen, [0,2,0,1,2,0]);
  const db = new DatabaseSync(path, { readOnly: true });
  assert.equal(db.prepare("SELECT count(*) AS n FROM jobs WHERE state='needs_auth'").get()?.n, 2);
  db.close();
});

test("restarts from head when the saved anchor shifts and updates all datasets that consume a refreshed movie", async t => {
  const { store } = open(t);
  const opts2 = { ...opts, limit: 1 };
  store.importRecords("second", [mark("12")]);
  let resumed = false;
  const visited: number[] = [];
  const source: SyncSource = {
    async preflight() {},
    async marks(_uid, _status, offset) {
      visited.push(offset);
      if (!resumed && offset === 2) throw new NeedsAuth();
      const all = (resumed ? ["14","13","12","11"] : ["13","12","11"]).map(mark);
      return { marks: all.slice(offset, offset + 2), boundary: null, next_offset: offset + 2 < all.length ? offset + 2 : null };
    },
    async *subjects(ids) { for (const id of ids) yield movie(id); },
  };
  await sync(store, source, opts2);
  resumed = true;
  await sync(store, source, { ...opts2, limit: 0 });
  assert.deepEqual(visited, [0,2,0,1,0,2]);
  assert.equal(store.readDataset("sample").rows.length, 4);
  assert.equal(store.readDataset("second").dataset_version, 2);
});

test("serializes concurrent ingestion, releases the lock on failure, and distinguishes unavailable movies", async t => {
  const { store, path } = open(t);
  const other = new IngestionStore(path);
  t.after(() => other.close());
  store.importRecords("sample", [mark("11"), mark("12")]);
  const source: SyncSource = {
    async preflight() {
      await assert.rejects(sync(other, source, opts), /locked/);
    },
    async marks() { throw new Error("unexpected marks call"); },
    async *subjects(ids) { yield { kind: "failed", movie_id: ids[0], message: "Page unavailable" }; yield movie(ids[1]); },
  };
  const job = await sync(store, source, { ...opts, mode: "backfill" });
  assert.equal(job.state, "partial");
  assert.deepEqual(job.failed, ["11"]);
  assert.deepEqual(store.missing("sample", 0), ["11"]);
});
