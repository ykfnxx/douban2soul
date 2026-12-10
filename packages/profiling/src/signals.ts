import { Essence, MovieEssenceProfile, ReviewSignal, Stance, Stances, type MovieCatalogItem } from "@douban2soul/contracts";
import { choose } from "./decision.js";

export function movieFacts(movie: MovieCatalogItem) {
  return {
    title: movie.title, original_title: movie.original_title, year: movie.year, genres: movie.genres,
    countries: movie.countries, duration: movie.duration, credits: movie.credits.filter(c => c.role !== "cast" ||
      (c.billing_order !== null && c.billing_order > 0 && c.billing_order <= 3)).map(c => ({ name: c.name, role: c.role })),
    summary: movie.summary, hot_comments: movie.hot_comments, awards: movie.awards,
    public_rating: movie.douban_rating, vote_count: movie.rating_count,
  };
}
export const essenceQuestions = {
  production: choose("Classify the film's production positioning using the synopsis, production context and credits. Do not infer authorship from a famous name alone.", Essence.shape.production.options),
  narrative: choose("Classify the film's narrative structure from the plot organization described in the supplied evidence.", Essence.shape.narrative.options),
  tone: choose("Classify the dominant emotional tone of the film from the narrative and sensory descriptions.", Essence.shape.tone.options),
  theme: choose("Select the best supported primary theme of the film based on the synopsis and other supplied facts.",
    ["moral_conflict","history_and_institutions","family","exploration","ordinary_dignity","identity","love","survival","other"]),
  restraint: choose("Classify how directly the film delivers its thematic message, using evidence of its expression, not your opinion of its politics.", Essence.shape.expression.shape.restraint.options),
  tempo: choose("Classify the pace at which this film develops events; runtime alone does not establish pace.", Essence.shape.pacing.shape.tempo.options),
  density: choose("Classify information and dialogue density in this film using described events and audience observations.", Essence.shape.pacing.shape.information_density.options),
  ending: choose("Classify the emotional resolution only if the supplied material reveals the ending of the film.", Essence.shape.ending.options),
};
export function essence(id: string, facts: ReturnType<typeof movieFacts>, a: Record<string, string | number>) {
  const evidence = Object.entries(facts).filter(([,value]) =>
    value !== null && value !== "" && (!Array.isArray(value) || value.length > 0)).map(([key,value]) =>
      key + ": " + (typeof value === "string" ? value : JSON.stringify(value)));
  return MovieEssenceProfile.parse({
    movie_id: id, profile_schema_ver: 1, evidence, production: a.production, narrative: a.narrative, tone: a.tone,
    expression: { themes: a.theme === "unclear" ? [] : [a.theme], restraint: a.restraint },
    pacing: { tempo: a.tempo, information_density: a.density }, ending: a.ending,
  });
}

export const reviewQuestions = {
  relevance: choose("Does this Chinese personal review discuss this film itself, or only check-in, platform, theater or unrelated matters?", ReviewSignal.shape.relevance.options),
  expression: choose("Classify the primary mode of expression in this Chinese review based on the writing itself.", ReviewSignal.shape.expression.options),
  intensity: choose("Classify the emotional intensity of the Chinese reviewer's language, independent of whether the reaction is positive.", ReviewSignal.shape.intensity.options),
  specificity: choose("Classify the specificity of the Chinese reviewer's criticism, from general impression to a concrete example or technical detail.", ReviewSignal.shape.specificity.options),
  cross_reference: choose("Does this Chinese reviewer explicitly refer to another film or franchise? Use not_mentioned when absent.", ReviewSignal.shape.cross_reference.options),
  ...Object.fromEntries(Stances.keyof().options.map(key => [key, choose(
    "What stance does this Chinese reviewer take on the film's " + key +
    "? Use not_mentioned if the review does not address this aspect. Mixed means both praise and criticism.", Stance.options)])),
};
export function reviewSignal(answers: Record<string, string | number>) {
  return ReviewSignal.parse({ ...answers, stances: Object.fromEntries(Stances.keyof().options.map(k => [k, answers[k]])) });
}
