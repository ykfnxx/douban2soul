import { noul, score } from "@typesafe-ai/sdk";
import { Insight, type Dataset, type MovieCatalogItem, type MovieEssenceProfile, type ReviewSignal, type SoulReport } from "@douban2soul/contracts";
import { AnalysisStore, hash } from "./analysis-store.js";
import { DecisionClient } from "./decision.js";
import { allowedDimensions, tierFor, verifyNarrative, type Synthesis } from "./narrative.js";
import { essence, essenceQuestions, movieFacts, reviewQuestions, reviewSignal } from "./signals.js";
import { profileTags } from "./statistics.js";
import { computeStats, type SeriesCatalog } from "./index.js";

const version = "profiling-v1";
export async function analyze(dataset: Dataset, catalog: readonly MovieCatalogItem[], store: AnalysisStore,
  decision: DecisionClient, llm: Synthesis, options: { series?: SeriesCatalog; usdPerMillionInput?: number } = {}) {
  if (llm.mode !== decision.mode) throw new Error("Synthesis and decision providers must use the same mode");
  const start = Date.now(), models = new Set<string>();
  let jevCalls = 0, inputTokens: number | null = 0, outputTokens: number | null = 0;
  const ask = async (...args: Parameters<DecisionClient["ask"]>) => {
    const result = await decision.ask(...args);
    models.add(result.model);
    jevCalls++;
    inputTokens = inputTokens === null || result.usage.input_tokens === null ? null : inputTokens + result.usage.input_tokens;
    outputTokens = outputTokens === null || result.usage.output_tokens === null ? null : outputTokens + result.usage.output_tokens;
    return result.answers;
  };
  const namespace = [decision.mode,decision.model,version].join("/");
  const watched = dataset.rows.filter(row => row.record.my_status === "collect");
  const watchedIds = new Set(watched.map(row => row.record.movie_id));
  const profiles = new Map<string, MovieEssenceProfile>();
  const signals = new Map<string, ReviewSignal>();
  const profileFor = async (movie: MovieCatalogItem) => {
    const facts = movieFacts(movie);
    if (!facts.summary && !facts.hot_comments.length && !facts.awards.length) return;
    const key = hash(JSON.stringify(facts));
    let profile = store.profile(movie.movie_id,namespace,key);
    if (!profile) {
      profile = essence(movie.movie_id,facts,await ask(facts,essenceQuestions));
      store.putProfile(profile,namespace,key);
    }
    profiles.set(movie.movie_id,profile);
  };
  await decision.map(watched, async ({ record,movie }) => {
    if (movie) await profileFor(movie);
    const texts = [record.my_comment,record.my_long_review].filter((text): text is string => !!text?.trim());
    if (!texts.length) return;
    const key = texts.length === 1 ? hash(texts[0]) : hash(JSON.stringify(texts));
    let signal = store.review(dataset.user_id,record.movie_id,key,namespace);
    if (!signal) {
      signal = reviewSignal(await ask({ review: texts },reviewQuestions));
      store.putReview(dataset.user_id,record.movie_id,key,namespace,signal);
    }
    signals.set(record.movie_id,signal);
  });
  const stats = computeStats(dataset,{ movie_profiles: profiles, series: options.series });
  const tier = tierFor(watched.length, signals.size);
  const creator = new Map(stats.crew.filter(c => c.classification === "consistent_favorite")
    .map(c => [JSON.stringify([c.track,c.person_id ?? c.name]),c.shrunk_lift]));
  const pairs = stats.partnerships;
  const recalled = catalog.filter(movie => !watchedIds.has(movie.movie_id)).map(movie => {
    const genreLift = movie.genres.map(g => stats.groups.genre?.[g]).filter(g => g && g.n >= 10)
      .reduce((sum,g) => sum + g.shrunk_lift,0);
    const creditLift = movie.credits.reduce((sum,c) => {
      if (c.role === "cast" && (c.billing_order === null || c.billing_order < 1 || c.billing_order > 3)) return sum;
      const track = c.role === "cast" ? (movie.genres.includes("动画") ? "voice" : "lead") :
        c.role === "writer" && movie.credits.some(d => d.role === "director" && (d.person_id ?? d.name) === (c.person_id ?? c.name)) ? "writer_director" : c.role;
      return sum + (creator.get(JSON.stringify([track,c.person_id ?? c.name])) ?? 0);
    },0);
    const roleKey = (id: string | null, name: string) => id ?? "name:" + name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ");
    const directorKeys = new Set(movie.credits.filter(c => c.role === "director").map(c => roleKey(c.person_id,c.name)));
    const castTrack = movie.genres.includes("动画") || movie.genres.includes("Animation") ? "voice" : "lead";
    const partners = new Set(movie.credits.filter(c => c.role === "writer" || (c.role === "cast" &&
      c.billing_order !== null && c.billing_order >= 1 && c.billing_order <= 3))
      .map(c => JSON.stringify([c.role === "writer" ? "writer" : castTrack,roleKey(c.person_id,c.name)])));
    const pairLift = pairs.filter(p => directorKeys.has(p.director_key) && partners.has(JSON.stringify([p.role,p.collaborator_key])))
      .reduce((sum,p) => sum + p.shrunk_lift,0);
    return { movie, affinity: genreLift + creditLift + pairLift };
  }).sort((a,b) => b.affinity-a.affinity || a.movie.movie_id.localeCompare(b.movie.movie_id)).slice(0,40);
  const preferred = Object.fromEntries(Object.entries(stats.groups).map(([dim,groups]) => [dim,
    Object.entries(groups).filter(([,g]) => g.n >= 10).map(([value,g]) => ({ value,lift:g.shrunk_lift }))]));
  const scored = await decision.map(recalled, async ({ movie,affinity }) => {
    await profileFor(movie);
    const profile = profiles.get(movie.movie_id);
    if (profile) for (const [dim,labels] of Object.entries(profileTags(profile))) {
      for (const label of new Set(labels)) affinity += stats.groups[dim]?.[label]?.shrunk_lift ?? 0;
    }
    const a = await ask({ movie: movieFacts(movie), profile, preferences: preferred, creator_and_genre_affinity: affinity }, {
      fit: score("How well do the supplied film facts match the viewer's calibrated preferences? Use the lowest score for insufficient support.",
        ["insufficient or poor fit","weak fit","moderate fit","strong fit","exceptionally strong fit"]),
    });
    return { movie_id: movie.movie_id,title: movie.title,fit: Number(a.fit),affinity };
  });
  const candidates = scored.sort((a,b) => b.fit-a.fit || b.affinity-a.affinity).slice(0,8);
  const films = watched.map(({ record,movie }) => ({
    movie_id: record.movie_id,title: movie?.title ?? null,rating: record.my_rating,comment: record.my_comment,
    long_review: record.my_long_review,profile: profiles.get(record.movie_id),signal: signals.get(record.movie_id),
  }));
  const synthesis = await llm.complete({ stats,tier,films,candidates });
  models.add(synthesis.model);
  const draft = verifyNarrative(synthesis.draft,stats,dataset,candidates.map(c => c.movie_id),tier);
  const filmById = new Map(films.map(f => [f.movie_id,f]));
  const insights = await decision.map(draft.insights, async card => {
    const verified = await ask({ claim: card, evidence: card.evidence_movie_ids.map(id => filmById.get(id)),
      counterexamples: card.counterexample_ids.map(id => filmById.get(id)), tier }, {
      supported: noul("Do the cited observations directly support the film-taste claim, including counterexamples? Answer no for unsupported, generic, clinical, or real-life extrapolations."),
    });
    const verification = decision.mode === "mock" ? "simulated" as const : Number(verified.supported) >= 0.8 ? "supported" as const : "weak" as const;
    return { ...card, verification };
  });
  const report: SoulReport = { ...draft, insights, tier, review_count: signals.size,
    limited_dimensions: Insight.shape.dimension.options.filter(d => !(allowedDimensions[tier] as readonly string[]).includes(d)) };
  return store.archive({ user_id: dataset.user_id,dataset_version: dataset.dataset_version,pipeline_version: version,
    mode: decision.mode,stats,report,models: [...models].sort(),
    movie_profiles: watched.flatMap(r => profiles.get(r.record.movie_id) ?? []),
    review_signals: watched.flatMap(r => { const signal = signals.get(r.record.movie_id); return signal ? [{ movie_id: r.record.movie_id,signal }] : []; }),
    usage: { jev_calls: jevCalls,input_tokens: inputTokens,output_tokens: outputTokens,
      estimated_jev_usd: decision.mode === "mock" ? 0 : inputTokens !== null && options.usdPerMillionInput !== undefined ?
        inputTokens * options.usdPerMillionInput / 1_000_000 : null,
      synthesis_input_tokens: synthesis.usage.input_tokens,synthesis_output_tokens: synthesis.usage.output_tokens,
      elapsed_ms: Date.now()-start },
  });
}
