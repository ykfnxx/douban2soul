import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { CardFeedback, ReportLanguage } from "@douban2soul/contracts";
import { ExportMark, catalogPatches } from "@douban2soul/ingestion";
import { analyze, referenceSeries } from "@douban2soul/profiling";
import { Correction, Runtime, compare } from "./runtime.js";

export function api(runtime: Runtime) {
  const app = new Hono();
  app.use("/api/*", bodyLimit({ maxSize: 32 * 1024 * 1024 }));
  app.use("/api/*", async (c, next) => {
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL("http://" + host).hostname))
      throw new HTTPException(403);
    if (
      c.req.method !== "GET" &&
      ((c.req.header("origin") && c.req.header("origin") !== "http://" + host) ||
        c.req.header("content-type")?.split(";")[0] !== "application/json")
    )
      throw new HTTPException(403);
    c.header("Cache-Control", "no-store");
    await next();
  });
  const ingestion = new Hono();
  ingestion.get("/:uid/status", (c) => {
    const uid = c.req.param("uid");
    return c.json({
      coverage: runtime.library.coverage(uid),
      sync_available: !!runtime.syncRunner,
      mode: runtime.model.llm.mode,
      jobs: runtime.jobs.recent(uid),
    });
  });
  ingestion.post("/:uid/import/:kind", async (c) => {
    const { uid, kind } = c.req.param();
    const input = await c.req.json();
    if (kind === "records") {
      const rows = ExportMark.array().parse(input);
      return c.json(
        runtime.jobs.submit(uid, "ingestion", "import_records", (progress) => {
          runtime.library.importMarks(uid, rows);
          progress("import_records", rows.length, rows.length);
        }),
        202,
      );
    }
    if (kind !== "catalog") throw new HTTPException(404);
    const movies = catalogPatches(input);
    return c.json(
      runtime.jobs.submit(uid, "ingestion", "import_catalog", (progress) => {
        runtime.library.importMovies(movies);
        progress("import_catalog", movies.length, movies.length);
      }),
      202,
    );
  });
  ingestion.post("/:uid/:action", (c) => {
    const { uid, action } = c.req.param();
    if (action !== "sync" && action !== "backfill") throw new HTTPException(404);
    const runner = runtime.syncRunner;
    if (!runner) return c.json({ error: "sync_unavailable" }, 503);
    return c.json(
      runtime.jobs.submit(uid, "ingestion", action, (p) => runner(uid, action, p)),
      202,
    );
  });
  const profiling = new Hono();
  const getRun = (uid: string, id: string) => {
    const run = runtime.reports.get(uid, id);
    if (!run) throw new HTTPException(404, { message: "Unknown report" });
    return run;
  };
  profiling.post("/:uid/runs", async (c) => {
    const uid = c.req.param("uid");
    const { language } = z.object({ language: ReportLanguage.optional() }).parse(await c.req.json());
    if (!runtime.library.coverage(uid).records) throw new HTTPException(409, { message: "empty_dataset" });
    return c.json(
      runtime.jobs.submit(uid, "profiling", "prepare", async (progress) => {
        const dataset = runtime.library.readDataset(uid);
        const run = await analyze(
          dataset,
          runtime.library.catalog(),
          runtime.reports,
          runtime.model.decision,
          runtime.model.llm,
          { language, series: referenceSeries, corrections: runtime.corrections(uid), progress },
        );
        return { detail: run.id };
      }),
      202,
    );
  });
  profiling.get("/:uid/runs", (c) => c.json(runtime.reports.history(c.req.param("uid"))));
  profiling.get("/:uid/compare", (c) =>
    c.json(
      compare(
        getRun(c.req.param("uid"), c.req.query("before") ?? ""),
        getRun(c.req.param("uid"), c.req.query("after") ?? ""),
      ),
    ),
  );
  profiling.get("/:uid/runs/:id", (c) => {
    const { uid, id } = c.req.param();
    return c.json({
      run: getRun(uid, id),
      feedback: runtime.feedback(id),
      corrections: Object.fromEntries(runtime.corrections(uid)),
    });
  });
  profiling.put("/:uid/runs/:id/cards/:index", async (c) => {
    const { uid, id, index } = c.req.param();
    const run = getRun(uid, id);
    if (!/^\d+$/.test(index) || !run.report.insights[Number(index)]) throw new HTTPException(404);
    const { value } = z.object({ value: CardFeedback }).parse(await c.req.json());
    runtime.saveFeedback(id, Number(index), value);
    return c.body(null, 204);
  });
  profiling.patch("/:uid/runs/:id/films/:film", async (c) => {
    const { uid, id, film } = c.req.param();
    const run = getRun(uid, id);
    if (!run.movie_profiles.some((p) => p.movie_id === film)) throw new HTTPException(404);
    runtime.correct(uid, film, Correction.parse(await c.req.json()));
    return c.body(null, 204);
  });
  app.route("/api/ingestion", ingestion);
  app.route("/api/profiling", profiling);
  app.get("/api/jobs/:id/events", (c) => {
    const id = c.req.param("id");
    if (!runtime.jobs.get(id)) throw new HTTPException(404);
    return streamSSE(c, async (stream) => {
      let previous = "";
      while (!stream.aborted) {
        const job = runtime.jobs.get(id)!;
        const data = JSON.stringify(job);
        if (data !== previous) {
          await stream.writeSSE({ event: "progress", data });
          previous = data;
        }
        if (job.state !== "queued" && job.state !== "running") break;
        await stream.sleep(200);
      }
    });
  });
  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    if (err instanceof z.ZodError || err instanceof SyntaxError) return c.json({ error: "invalid_input" }, 400);
    console.error(err.message);
    return c.json({ error: "internal_error" }, 500);
  });
  return app;
}
