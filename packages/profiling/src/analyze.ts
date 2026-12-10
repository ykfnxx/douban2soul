import { noul, score } from "@typesafe-ai/sdk";
import { Essence, Insight, type Dataset, type MovieCatalogItem, type MovieEssenceProfile, type ReviewSignal, type ReportLanguage, type SoulReport } from "@douban2soul/contracts";
import { AnalysisStore, hash } from "./analysis-store.js";
import { creditedPeople, personKey } from "./crew.js";
import { DecisionClient } from "./decision.js";
import { allowedDimensions, tierFor, verifyNarrative, type Synthesis } from "./narrative.js";
import { essence, essenceQuestions, movieFacts, reviewQuestions, reviewSignal } from "./signals.js";
import { synthesisEvidence } from "./synthesis-evidence.js";
import { profileTags } from "./statistics.js";
import { computeStats, type SeriesCatalog } from "./index.js";

const version = "profiling-v1";
export interface AnalysisOptions {
  language?: ReportLanguage;
  series?: SeriesCatalog;
  usdPerMillionInput?: number;
  corrections?: ReadonlyMap<string, Partial<Pick<MovieEssenceProfile, keyof typeof Essence.shape>>>;
  progress?: (stage: string, completed: number, total: number) => void;
}

export async function analyze(dataset: Dataset, catalog: readonly MovieCatalogItem[], store: AnalysisStore,
  decision: DecisionClient, llm: Synthesis, options: AnalysisOptions = {}) {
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
    const correction = options.corrections?.get(movie.movie_id);
    profiles.set(movie.movie_id, correction ? { ...profile, ...correction,
      corrected_fields: Essence.keyof().options.filter(key => key in correction) } : profile);
  };
  let labeled = 0;
  options.progress?.("classify", labeled, watched.length);
  await decision.map(watched, async ({ record,movie }) => {
    if (movie) await profileFor(movie);
    const texts = [record.my_comment,record.my_long_review].filter((text): text is string => !!text?.trim());
    if (texts.length) {
      const key = texts.length === 1 ? hash(texts[0]) : hash(JSON.stringify(texts));
      let signal = store.review(dataset.user_id,record.movie_id,key,namespace);
      if (!signal) {
        signal = reviewSignal(await ask({ review: texts },reviewQuestions));
        store.putReview(dataset.user_id,record.movie_id,key,namespace,signal);
      }
      signals.set(record.movie_id,signal);
    }
    options.progress?.("classify", ++labeled, watched.length);
  });
  const stats = computeStats(dataset,{ movie_profiles: profiles, series: options.series });
  const tier = tierFor(watched.length, signals.size);
  const creator = new Map(stats.crew.filter(c => c.classification === "consistent_favorite")
    .map(c => [JSON.stringify([c.track,personKey(c)]),c.shrunk_lift]));
  const pairs = stats.partnerships;
  const recalled = catalog.filter(movie => !watchedIds.has(movie.movie_id)).map(movie => {
    const genreLift = movie.genres.map(g => stats.groups.genre?.[g]).filter(g => g && g.n >= 10)
      .reduce((sum,g) => sum + g.shrunk_lift,0);
    const people = creditedPeople(movie);
    const creditLift = people.reduce((sum, p) => sum + (creator.get(JSON.stringify([p.track,p.key])) ?? 0), 0);
    const directorKeys = new Set(people.filter(p => p.track === "director").map(p => p.key));
    const partners = new Set(people.filter(p => p.track !== "director")
      .map(p => JSON.stringify([p.track === "writer_director" ? "writer" : p.track, p.key])));
    const pairLift = pairs.filter(p => directorKeys.has(p.director_key) && partners.has(JSON.stringify([p.role,p.collaborator_key])))
      .reduce((sum,p) => sum + p.shrunk_lift,0);
    return { movie, affinity: genreLift + creditLift + pairLift };
  }).sort((a,b) => b.affinity-a.affinity || a.movie.movie_id.localeCompare(b.movie.movie_id)).slice(0,40);
  const preferred = Object.fromEntries(Object.entries(stats.groups).map(([dim,groups]) => [dim,
    Object.entries(groups).filter(([,g]) => g.n >= 10).map(([value,g]) => ({ value,lift:g.shrunk_lift }))]));
  let ranked = 0;
  options.progress?.("recommend", ranked, recalled.length);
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
    options.progress?.("recommend", ++ranked, recalled.length);
    return { movie_id: movie.movie_id,title: movie.title,fit: Number(a.fit),affinity };
  });
  const candidates = scored.sort((a,b) => b.fit-a.fit || b.affinity-a.affinity).slice(0,8);
  options.progress?.("synthesize", 0, 1);
  const synthesis = await llm.complete({ ...synthesisEvidence(stats, watched, profiles, signals), tier, candidates, language: options.language });
  models.add(synthesis.model);
  const draft = verifyNarrative(synthesis.draft,stats,dataset,candidates.map(c => c.movie_id),tier);
  const films = watched.map(({ record,movie }) => ({
    movie_id: record.movie_id,title: movie?.title ?? null,rating: record.my_rating,comment: record.my_comment,
    long_review: record.my_long_review,profile: profiles.get(record.movie_id),signal: signals.get(record.movie_id),
  }));
  const filmById = new Map(films.map(f => [f.movie_id,f]));
  let checked = 0;
  options.progress?.("verify", checked, draft.insights.length);
  const insights = await decision.map(draft.insights, async card => {
    const verified = await ask({ claim: card, evidence: card.evidence_movie_ids.map(id => filmById.get(id)),
      counterexamples: card.counterexample_ids.map(id => filmById.get(id)), tier }, {
      supported: noul("Do the cited observations directly support the film-taste claim, including counterexamples? Answer no for unsupported, generic, clinical, or real-life extrapolations."),
    });
    const verification = decision.mode === "mock" ? "simulated" as const : Number(verified.supported) >= 0.8 ? "supported" as const : "weak" as const;
    options.progress?.("verify", ++checked, draft.insights.length);
    return { ...card, verification };
  });
  const report: SoulReport = { ...draft, insights, tier, review_count: signals.size,
    limited_dimensions: Insight.shape.dimension.options.filter(d => !(allowedDimensions[tier] as readonly string[]).includes(d)) };
  return store.archive({ user_id: dataset.user_id,dataset_version: dataset.dataset_version,pipeline_version: version,
    mode: decision.mode,stats,report,models: [...models].sort(),
    source_films: [...films.map(({ movie_id,title,rating,comment,long_review }) => ({ movie_id,title,rating,comment,long_review })),
      ...candidates.map(({ movie_id,title }) => ({ movie_id,title,rating:null,comment:null,long_review:null }))],
    movie_profiles: watched.flatMap(r => profiles.get(r.record.movie_id) ?? []),
    review_signals: watched.flatMap(r => { const signal = signals.get(r.record.movie_id); return signal ? [{ movie_id: r.record.movie_id,signal }] : []; }),
    usage: { jev_calls: jevCalls,input_tokens: inputTokens,output_tokens: outputTokens,
      estimated_jev_usd: decision.mode === "mock" ? 0 : inputTokens !== null && options.usdPerMillionInput !== undefined ?
        inputTokens * options.usdPerMillionInput / 1_000_000 : null,
      synthesis_input_tokens: synthesis.usage.input_tokens,synthesis_output_tokens: synthesis.usage.output_tokens,
      elapsed_ms: Date.now()-start },
  });
}
