import { localSyncRunner } from "../src/ingestion.js";
import { IngestionStore, NeedsAuth, type SyncSource } from "@douban2soul/ingestion";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AnalysisRun, ConsoleJob } from "@douban2soul/contracts";
import { api } from "../src/routes.js";
import { Runtime, providers } from "../src/runtime.js";

test("imports both formats, streams actual jobs, preserves historical reviews and applies corrections on the next run", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "console-test-"));
  const path = join(root, "test.sqlite"),
    config = providers({});
  const runtime = new Runtime(path, config);
  t.after(() => {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  });
  const app = api(runtime),
    ingest = "/api/ingestion/viewer",
    profile = "/api/profiling/viewer";
  const call = (url: string, data: unknown, method = "POST") =>
    app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  async function finish(response: Response) {
    assert.equal(response.status, 202);
    const queued = (await response.json()) as ConsoleJob;
    const events = await (await app.request("/api/jobs/" + queued.job_id + "/events")).text();
    assert.match(events, /event: progress/);
    const states = events
      .split("\n")
      .filter((s) => s.startsWith("data: "))
      .map((s) => JSON.parse(s.slice(6)) as ConsoleJob);
    assert.equal(states.at(-1)!.state, "done");
    const replay = await (await app.request("/api/jobs/" + queued.job_id + "/events")).text();
    assert.match(replay, /"state":"done"/);
    return states.at(-1)!;
  }
  const at = new Date(0).toISOString(),
    mark = { movieId: "1", myStatus: "collect", myRating: 10, myComment: "原评", myDate: null };
  const film = {
    movie_id: "1",
    title: "Fixture",
    original_title: null,
    year: 2005,
    genres: ["剧情"],
    countries: ["美国"],
    duration: 90,
    summary: "Original facts",
    hot_comments: [],
    awards: [],
    imdb_id: null,
    douban_rating: 7,
    rating_count: 100,
    credits: [],
    schema_ver: 2,
    updated_at: at,
  };
  assert.equal((await call(ingest + "/import/records", [{ ...mark, movieId: "bad" }])).status, 400);
  await finish(await call(ingest + "/import/records", [mark]));
  await finish(await call(ingest + "/import/catalog", { "2": { title: "Unseen", genre: ["剧情"] } }));
  await finish(await call(ingest + "/import/catalog", [film]));
  const status = async () => (await app.request(ingest + "/status")).json();
  const snapshot = await status();
  assert.deepEqual(snapshot.coverage, { records: 1, complete: 1, catalogued: 1, dataset_version: 2 });
  await finish(await call(ingest + "/import/records", [mark]));
  await finish(await call(ingest + "/import/catalog", [film]));
  assert.equal((await status()).coverage.dataset_version, 2);
  assert.equal((await call(ingest + "/sync", {})).status, 503);
  assert.equal((await call("/api/profiling/empty/runs", {})).status, 409);
  const first = (await finish(await call(profile + "/runs", {}))).detail!;
  const detail = async () =>
    (await app.request(profile + "/runs/" + first)).json() as Promise<{
      run: AnalysisRun;
      feedback: Record<string, string>;
    }>;
  const original = await detail();
  assert.equal(original.run.source_films![0].comment, mark.myComment);
  assert.equal(original.run.movie_profiles[0].tone, "unclear");
  assert.equal((await call(profile + "/runs/" + first + "/cards/0", { value: "accurate" }, "PUT")).status, 204);
  assert.equal((await call(profile + "/runs/" + first + "/films/1", { tone: "warm" }, "PATCH")).status, 204);
  assert.equal((await call(profile + "/runs/" + first + "/films/1", { tone: "bad" }, "PATCH")).status, 400);
  assert.equal((await call(profile + "/runs/" + first + "/cards/4", { value: "accurate" }, "PUT")).status, 404);
  assert.equal(
    (await call("/api/profiling/other/runs/" + first + "/cards/0", { value: "off" }, "PUT")).status,
    404,
  );
  await finish(await call(ingest + "/import/records", [{ ...mark, myComment: "新原评" }]));
  const second = (await finish(await call(profile + "/runs", {}))).detail!;
  const next = await (await app.request(profile + "/runs/" + second)).json();
  assert.deepEqual((await detail()).run, original.run);
  assert.equal((await detail()).feedback["0"], "accurate");
  assert.equal(next.run.movie_profiles[0].tone, "warm");
  assert.equal(next.run.source_films[0].comment, "新原评");
  assert.deepEqual(next.run.movie_profiles[0].corrected_fields, ["tone"]);
  assert.equal((await app.request(profile + "/compare?before=" + first + "&after=" + second)).status, 200);
  assert.deepEqual(
    (await (await app.request(profile + "/runs")).json()).map((r: { id: string }) => r.id),
    [second, first],
  );
});

test("serializes the ingestion runner while profiling completes independently, and replays needs_auth across restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "console-queue-")),
    path = join(dir, "db.sqlite");
  let resume!: () => void;
  const hold = new Promise<void>((r) => {
    resume = r;
  });
  let started = 0,
    active = 0,
    max = 0;
  let runtime = new Runtime(path, providers({}), async (_uid, _action, progress) => {
    started++;
    active++;
    max = Math.max(max, active);
    progress("backfill", 2, 8);
    await hold;
    active--;
    return { state: "needs_auth" };
  });
  t.after(() => {
    runtime.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let app = api(runtime);
  const post = async (path: string) =>
    (
      await app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
    ).json() as Promise<ConsoleJob>;
  const first = await post("/api/ingestion/test/sync"),
    second = await post("/api/ingestion/test/backfill");
  const independent = runtime.jobs.submit("test", "profiling", "prepare", () => ({ detail: "worked" }));
  await new Promise((r) => setImmediate(r));
  assert.equal(started, 1);
  assert.equal(runtime.jobs.get(first.job_id)?.completed, 2);
  assert.equal(runtime.jobs.get(second.job_id)?.state, "queued");
  assert.equal(runtime.jobs.get(independent.job_id)?.state, "done");
  resume();
  await new Promise((r) => setImmediate(r));
  assert.equal(started, 2);
  assert.equal(max, 1);
  runtime.close();
  runtime = new Runtime(path, providers({}));
  app = api(runtime);
  assert.match(await (await app.request("/api/jobs/" + second.job_id + "/events")).text(), /"state":"needs_auth"/);
});

test("a CLI sync preserves an active web import and a web-imported long review", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "console-cli-"));
  const path = join(dir, "shared.sqlite");
  const runtime = new Runtime(path, providers({}));
  const cli = new IngestionStore(path);
  t.after(() => { cli.close(); runtime.close(); rmSync(dir, { recursive: true, force: true }); });
  const record = { movieId: "1", myStatus: "collect" as const, myRating: 8 as const, myDate: null, myComment: "Short" };
  runtime.library.importMarks("viewer", [{ ...record, myLongReview: "Full review" }]);
  const before = runtime.library.readDataset("viewer");
  assert.equal(cli.importRecords("viewer", [record], "1"), 0);
  assert.deepEqual(cli.readDataset("viewer"), before);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const web = runtime.jobs.submit("viewer", "ingestion", "import_records", () => pending);
  await new Promise(resolve => setImmediate(resolve));
  try {
    await cli.withJob("viewer", "default", "collect", async id => {
      assert.equal(runtime.jobs.get(web.job_id)?.state, "running");
      cli.progress(id, "done", "backfill", 0, 0);
    });
  } finally {
    release();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(runtime.jobs.get(web.job_id)?.state, "done");
});

test("a web sync streams the ingestion job and preserves its failing stage for replay", async t => {
  const dir = mkdtempSync(join(tmpdir(), "console-live-sync-"));
  const path = join(dir, "db.sqlite");
  const source: SyncSource = {
    async preflight() {},
    async marks() { throw new NeedsAuth("Sign in"); },
    async *subjects() { assert.fail("Unexpected backfill"); },
  };
  const runtime = new Runtime(path, providers({}), localSyncRunner(path, source));
  t.after(() => { runtime.close(); rmSync(dir, { recursive: true, force: true }); });
  const app = api(runtime);
  const request = await app.request("/api/ingestion/test/sync", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  assert.equal(request.status, 202);
  const job = await request.json() as ConsoleJob;
  const events = await (await app.request("/api/jobs/" + job.job_id + "/events")).text();
  assert.match(events, /"state":"needs_auth","stage":"marks"/);
  const jobs = runtime.jobs.recent("test");
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].job_id, job.job_id);
});
