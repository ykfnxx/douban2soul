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

test("makes one structured synthesis call with complete Chinese comments and rejects truncation", async () => {
  let calls=0;
  const long="原评".repeat(4000);
  const llm=compatibleLLM({apiKey:"fixture",baseURL:"https://example.invalid/v1",model:"fixture",fetcher:async (_url,init)=>{
    calls++;const request=JSON.parse(String(init?.body));assert.ok(request.messages[1].content.includes(long));
    return Response.json({model:"fixture",choices:[{finish_reason:"length",message:{content:"{}"}}]});
  }});
  await assert.rejects(llm.complete({tier:"starter",films:[{movie_id:"1",comment:long}],stats:computeStats(dataset("A")),candidates:[]}),/incomplete/);
  assert.equal(calls,1);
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
  const labels={swap:key.swap,movies:key.movies,reviews:key.reviews,generic_claims:0,judged_claims:2,feedback:["accurate"]};
  const scored=gradeEvaluation(key,labels);
  assert.equal(scored.essence_accuracy,1);
  assert.equal(scored.stance_macro_f1,1);
  assert.equal(scored.passed,false);
  assert.equal(gradeEvaluation(key,{...labels,reviews:{}}).noise_macro_f1,null);
});
