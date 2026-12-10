import assert from "node:assert/strict";
import test from "node:test";
import { choice, TypeSafeClient } from "@typesafe-ai/sdk";
import { type Dataset, type MovieCatalogItem, type UserRecord } from "@douban2soul/contracts";
import { AnalysisStore, DecisionClient, analyze, auditRun, compatibleLLM, computeStats, evaluationPacket, gradeEvaluation,
  jevTransport, mockSynthesis, mockTransport, tierFor, verifyNarrative } from "../src/index.js";

const at = "2026-01-01T00:00:00.000Z";
function movie(id: string): MovieCatalogItem {
  return { movie_id:id,title:"Film "+id,original_title:null,year:2001,duration:150,genres:["Drama"],countries:["US"],
    douban_rating:7,rating_count:100,summary:"A family reunites.",hot_comments:[],awards:[],imdb_id:null,credits:[],schema_ver:2,updated_at:at };
}
function dataset(uid: string,count=2): Dataset {
  const rows = Array.from({length:count},(_,i) => {
    const id = String(i+1);
    const record: UserRecord = { user_id:uid,movie_id:id,my_status:"collect",my_rating:i%2 ? 4 : 10,my_date:null,
      my_comment:"很喜欢摄影 "+id,my_long_review:null,my_tags:[],comment_hash:null,first_synced_at:at,updated_at:at };
    return {record,movie:movie(id)};
  });
  return {user_id:uid,dataset_version:1,rows};
}
const mock = () => new DecisionClient("mock","pinned",mockTransport,3);

test("caches shared film facts and per-user review signals separately, versions facts and keeps archived runs immutable", async t => {
  const store = new AnalysisStore(":memory:");
  t.after(()=>store.close());
  const d=dataset("A"), catalog=[movie("1"),movie("2"),movie("3")], client=mock();
  const first=await analyze(d,catalog,store,client,mockSynthesis);
  const second=await analyze(d,catalog,store,client,mockSynthesis);
  assert.equal(first.usage.jev_calls,7); // Three profiles, two reviews, one fit and one verification.
  assert.equal(second.usage.jev_calls,2);
  assert.notEqual(first.id,second.id);
  assert.deepEqual(second.report.recommendations.map(r=>r.movie_id),["3"]);
  assert.equal(second.report.insights[0].verification,"simulated");
  assert.equal(second.movie_profiles[0].tone,"unclear");
  assert.equal(second.stats.groups.tone?.unclear,undefined);
  assert.ok(second.movie_profiles[0].evidence.some(s=>s.includes("A family reunites.")));
  auditRun(first,d,catalog);
  d.rows[0].record.my_comment="Changed";d.rows[0].movie!.summary="Updated synopsis.";
  const changed=await analyze(d,catalog,store,client,mockSynthesis);
  assert.equal(changed.usage.jev_calls,4);
  assert.deepEqual(store.get("A",first.id),first);
  assert.equal(store.get("B",first.id),null);
  assert.equal(store.history("A").length,3);
  const other=dataset("B");
  other.rows[0].movie!.summary="Updated synopsis.";
  const shared=await analyze(other,catalog,store,client,mockSynthesis);
  assert.equal(shared.usage.jev_calls,4);
});

test("rejects inaccurate metrics, unseen evidence, seen recommendations, unsupported dimensions and small groups", () => {
  const d=dataset("A"), stats=computeStats(d);
  const card={dimension:"taste",text:"A claim",evidence_movie_ids:["1"],counterexample_ids:[],metrics:[]};
  const check=(c:object, rec:unknown[]=[])=>verifyNarrative({insights:[{...card,...c}],recommendations:rec},stats,d,["1","3"],"starter");
  assert.doesNotThrow(()=>check({text:"偏爱 90 年代、150 分钟的电影，也关注 Top 3 主演。"}));
  assert.throws(()=>check({metrics:[{path:["watched"],value:1}]}),/inaccurate/);
  assert.throws(()=>check({metrics:[{path:["groups","genre","Drama","shrunk_lift"],value:0}]}),/Undersized/);
  assert.throws(()=>check({evidence_movie_ids:["3"]}),/Unseen/);
  assert.throws(()=>check({dimension:"personality"}),/outside tier/);
  assert.throws(()=>check({},[{movie_id:"1",reason:"no"}]),/Recommendation/);
  assert.deepEqual([tierFor(29,21),tierFor(60,30),tierFor(100,19),tierFor(100,20)],["starter","ratings","ratings","full"]);
});

test("bounded work drains started calls on failure without launching the rest", async () => {
  const client = new DecisionClient("mock","fixture",mockTransport,2);
  let started=0,finished=0;
  await assert.rejects(client.map([1,2,3,4,5],async n=>{
    started++;
    if (n===1) throw new Error("failed");
    await new Promise(resolve=>setTimeout(resolve,5));finished++;
  }),/failed/);
  assert.equal(started,2);assert.equal(finished,1);
});

test("official SDK sends typed questions and retries a transient response via an offline fetch fixture", async () => {
  let calls=0;
  const sdk=new TypeSafeClient({apiKey:"fixture",compression:false,logLevel:"off",retry:{maxRetries:1,backoffInitialMs:1},
    fetch:async (url,init)=>{
      assert.equal(new URL(url).pathname,"/v1/systemone");
      if (++calls===1) return new Response("{}",{status:429});
      const body=JSON.parse(String(init?.body));assert.equal(body.questions.role.type,"choice");
      return Response.json({model:"fixture",usage:{input_tokens:12,output_tokens:2},
        answers:{role:{type:"choice",choice:"film",confidence:1,probabilities:{film:1,unclear:0}}}});
    }});
  const client=new DecisionClient("live","fixture",jevTransport(sdk));
  const result=await client.ask({sample:"中文"},{role:choice("Is the supplied text about the film?",{film:null,unclear:null})});
  assert.deepEqual(result.answers,{role:"film"});assert.equal(calls,2);
});

test("synthesizes complete personal reviews with aggregate signals, keeping raw movie facts local to card checks and archives", async t => {
  const store = new AnalysisStore(":memory:");
  t.after(() => store.close());
  const d = dataset("A", 3);
  const long = "原评".repeat(4000);
  d.rows[0].record.my_long_review = long;
  const catalog = d.rows.map(r => r.movie!);
  const hot = "full third party review";
  for (const film of catalog) film.hot_comments = [hot];
  let verified = 0;
  const decision = new DecisionClient("live", "fixture", async (state, questions) => {
    const result = await mockTransport(state, questions);
    if ("relevance" in questions) {
      const [review] = JSON.parse(state).review;
      Object.assign(result.answers, { relevance: review.endsWith("1") ? "film" : review.endsWith("2") ? "noise" : "unclear",
        visuals:"positive", expression:"emotional" });
    }
    if ("supported" in questions) {
      verified++;
      assert.ok(JSON.parse(state).evidence[0].profile.evidence.some((fact: string) => fact.includes(hot)));
    }
    return result;
  });
  let calls = 0;
  for (const language of [undefined, "en"] as const) {
    const llm = compatibleLLM({apiKey:"fixture", baseURL:"https://example.invalid/v1", model:"fixture", fetcher:async (_url,init) => {
      calls++;
      const [system, user] = JSON.parse(String(init?.body)).messages;
      assert.ok(system.content.includes(language ? "in English." : "in Simplified Chinese."));
      const evidence = JSON.parse(user.content);
      assert.equal(evidence.films[0].long_review, long);
      assert.ok(!user.content.includes(hot));
      assert.ok(!user.content.includes("A family reunites."));
      const summary = evidence.review_signal_summary;
      assert.deepEqual(summary.relevance, { film:1, noise:1, unclear:1 });
      assert.equal(summary.noise_rate, 1/3);
      assert.equal(Object.keys(summary.film_stances).length, 6);
      assert.equal(summary.film_stances.visuals.positive, 1);
      assert.equal(summary.film_expression.emotional, 1);
      const draft = { insights:[{dimension:"taste", text:"90 年代", evidence_movie_ids:["1"], counterexample_ids:[], metrics:[]}], recommendations:[] };
      return Response.json({model:"fixture", choices:[{finish_reason:"stop", message:{content:JSON.stringify(draft)}}]});
    }});
    const run = await analyze(d,catalog,store,decision,llm,{ language });
    assert.ok(run.movie_profiles.every(p => p.evidence.some(f => f.includes(hot))));
  }
  assert.equal(calls, 2);
  assert.equal(verified, 2);
});

test("rejects an incomplete synthesis response", async t => {
  const store = new AnalysisStore(":memory:");
  t.after(() => store.close());
  const llm = compatibleLLM({apiKey:"fixture", baseURL:"https://example.invalid", model:"fixture", fetcher:async () =>
    Response.json({model:"fixture",choices:[{finish_reason:"length",message:{content:"{}"}}]})});
  await assert.rejects(analyze(dataset("A"),[],store,new DecisionClient("live","fixture",mockTransport),llm),/incomplete/);
});

test("recall uses the same normalized names, resolved IDs, billing and animation tracks as crew statistics", async t => {
  const store = new AnalysisStore(":memory:");
  t.after(() => store.close());
  const d = dataset("A", 10);
  const director = { name:"Jane Doe", person_id:"101", role:"director" as const, billing_order:null };
  const writer = { ...director, name:"ＪＡＮＥ   Doe", person_id:null, role:"writer" as const };
  const actor = { name:"Kay Li", person_id:null, role:"cast" as const, billing_order:1 };
  for (const row of d.rows) if (row.record.my_rating === 10) row.movie!.credits = [director, writer, actor];
  const candidates = [movie("11"), movie("12"), movie("13"), movie("14")];
  for (const candidate of candidates) {
    candidate.credits = [director, writer, { ...actor, name:"ＫＡＹ   Li" }, { ...actor, name:"kay li" }];
  }
  candidates[1].genres = ["Animation"];
  candidates[2].genres = ["动画"];
  candidates[3].credits = [director, writer, { ...actor, billing_order:4 }];
  const affinities = new Map<string,number>();
  const decision = new DecisionClient("mock","fixture",async (state, questions) => {
    if ("fit" in questions) {
      const fit = JSON.parse(state);
      affinities.set(fit.movie.title, fit.creator_and_genre_affinity);
    }
    return mockTransport(state, questions);
  });
  const run = await analyze(d,candidates,store,decision,mockSynthesis);
  const favorites = run.stats.crew.filter(c => c.classification === "consistent_favorite");
  assert.equal(favorites.length, 3);
  const directingAndWriting = favorites.filter(c => c.track !== "lead").reduce((sum,c) => sum+c.shrunk_lift,0);
  const lead = favorites.find(c => c.track === "lead")!;
  const pair = run.stats.partnerships.find(p => p.role === "lead")!;
  assert.equal(affinities.get("Film 11"), directingAndWriting + lead.shrunk_lift + pair.shrunk_lift);
  for (const id of ["12","13","14"]) assert.equal(affinities.get("Film "+id), directingAndWriting);
});

test("blinds two reports, samples forty films and Chinese reviews, and requires human labels and genuine model runs to pass", async t => {
  const store=new AnalysisStore(":memory:");t.after(()=>store.close());
  const a=dataset("left-account",40),b=dataset("right-account",40);
  const catalog=a.rows.map(r=>r.movie!);
  const left=await analyze(a,catalog,store,mock(),mockSynthesis);
  const right=await analyze(b,catalog,store,mock(),mockSynthesis);
  const {key,worksheet}=evaluationPacket([left,right],[a,b],catalog);
  assert.equal(worksheet.movies.length,40);assert.equal(worksheet.reviews.length,40);
  assert.ok(!JSON.stringify(worksheet.reports).includes("left-account"));
  const labels={swap:key.swap,movies:key.movies,reviews:key.reviews,generic_claims:0,judged_claims:2,feedback:["accurate","neutral"]};
  const scored=gradeEvaluation(key,labels);
  assert.equal(scored.resonance,0.5);
  assert.equal(scored.essence_accuracy,1);
  assert.equal(scored.stance_macro_f1,1);
  assert.equal(scored.passed,false);
  assert.equal(gradeEvaluation(key,{...labels,reviews:{}}).noise_macro_f1,null);
});
