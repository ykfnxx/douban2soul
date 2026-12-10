import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ReportLanguage, UserRecord } from "../packages/contracts/dist/index.js";
import { CatalogCache } from "../packages/ingestion/dist/src/catalog-cache.js";
import { parseLegacyCatalog } from "../packages/ingestion/dist/src/legacy-catalog.js";
import { AnalysisStore, DecisionClient, analyze, auditRun, compatibleLLM, evaluationPacket,
  gradeEvaluation, jevTransport, mockSynthesis, mockTransport } from "../packages/profiling/dist/src/index.js";

const { positionals: [command], values: args } = parseArgs({ allowPositionals:true, options: {
  language:{type:"string",default:"zh"}, data:{type:"string"}, db:{type:"string"}, out:{type:"string"}, mode:{type:"string",default:"mock"},
  "usd-per-million-input":{type:"string"}, judgments:{type:"string"}, key:{type:"string"}, users:{type:"string",default:"solid-yang,666"},
} });
const read = path => JSON.parse(readFileSync(path,"utf8"));
if (command === "grade") {
  if (!args.key || !args.judgments) throw new Error("Expected --key and --judgments");
  const result = gradeEvaluation(read(args.key),read(args.judgments));
  console.log(JSON.stringify(result));
  if (!result.passed) process.exitCode = 1;
} else {
  if (command !== "run" || !args.data || !args.db || !args.out || !["mock","live"].includes(args.mode)) {
    throw new Error("Usage: profile:exports run --data DIR --db FILE --out DIR --mode mock|live [--language zh|en]");
  }
  const language = ReportLanguage.parse(args.language);
  const live = args.mode === "live";
  const rate = args["usd-per-million-input"] === undefined ? undefined : Number(args["usd-per-million-input"]);
  if (rate !== undefined && (!Number.isFinite(rate) || rate < 0)) throw new Error("Invalid Jev input price");
  if (live && (!process.env.TYPESAFE_API_KEY || !process.env.LLM_API_KEY || !process.env.LLM_BASE_URL || !process.env.LLM_MODEL)) {
    throw new Error("Live mode requires TYPESAFE_API_KEY, LLM_API_KEY, LLM_BASE_URL and LLM_MODEL");
  }
  const model = live ? process.env.TYPESAFE_DEFAULT_MODEL ?? "jev-latest" : "offline-mock";
  const client = new DecisionClient(live ? "live" : "mock",model,live ? jevTransport() : mockTransport);
  const llm = live ? compatibleLLM({ baseURL:process.env.LLM_BASE_URL, apiKey:process.env.LLM_API_KEY, model:process.env.LLM_MODEL }) : mockSynthesis;
  const cache = new CatalogCache(":memory:"), store = new AnalysisStore(args.db);
  try {
    const patches = parseLegacyCatalog(read(join(args.data,"cache/metadata.json")));
    cache.seed(patches);
    const catalog = patches.map(p => cache.get(p.movie_id));
    const users = args.users.split(",");
    if (users.length !== 2 || new Set(users).size !== 2 || users.some(id => !/^[\w.-]+$/.test(id))) throw new Error("Specify two distinct export names");
    const datasets = users.map(user_id => ({ user_id,dataset_version:1,rows:read(join(args.data,user_id+".json")).map(m => ({
      record:UserRecord.parse({ user_id,movie_id:m.movieId,my_rating:m.myRating,my_comment:m.myComment || null,
        my_date:m.myDate || null,my_status:m.myStatus,my_long_review:null,my_tags:m.myTags ?? [],comment_hash:null,
        first_synced_at:"1970-01-01T00:00:00.000Z",updated_at:"1970-01-01T00:00:00.000Z" }),movie:cache.get(m.movieId) ?? null,
    })) }));
    const runs = [];
    for (const dataset of datasets) {
      const run = await analyze(dataset,catalog,store,client,llm,{ usdPerMillionInput: rate, language });
      auditRun(run,dataset,catalog);
      runs.push(run);
      console.log(JSON.stringify({ user:run.user_id,mode:run.mode,run_id:run.id,watched:run.stats.watched,comparable:run.stats.comparable,
        profile_n:run.movie_profiles.length,reviews:run.report.review_count,recommendations:run.report.recommendations.length }));
    }
    const packet = evaluationPacket(runs,datasets,catalog);
    mkdirSync(args.out,{ recursive:true,mode:0o700 });
    const save = (name,body) => writeFileSync(join(args.out,name),JSON.stringify(body,null,2),{ mode:0o600,flag:"wx" });
    save("blind-worksheet.json",packet.worksheet);
    save("private-key.json",packet.key);
  } finally { store.close();cache.close(); }
}
