import { ReviewSignal, Stance, Stances, type Dataset, type MovieEssenceProfile, type StatsSnapshot } from "@douban2soul/contracts";
import { movieDimensions } from "./statistics.js";

function zeroCounts(labels: readonly string[]): Record<string, number> {
  return Object.fromEntries(labels.map(label => [label, 0]));
}

function reviewSummary(signals: ReadonlyMap<string, ReviewSignal>) {
  const relevance = zeroCounts(ReviewSignal.shape.relevance.options);
  const expression = zeroCounts(ReviewSignal.shape.expression.options);
  const stances = Object.fromEntries(Stances.keyof().options.map(key => [key, zeroCounts(Stance.options)]));
  for (const signal of signals.values()) {
    relevance[signal.relevance]++;
    if (signal.relevance !== "film") continue;
    expression[signal.expression]++;
    for (const key of Stances.keyof().options) stances[key][signal.stances[key]]++;
  }
  return { total: signals.size, relevance, noise_rate: signals.size ? relevance.noise / signals.size : null,
    film_stances: stances, film_expression: expression };
}

export function synthesisEvidence(stats: StatsSnapshot, watched: Dataset["rows"], profiles: ReadonlyMap<string, MovieEssenceProfile>,
  signals: ReadonlyMap<string, ReviewSignal>) {
  const ids = new Set<string>();
  if (watched.length) ids.add(watched[0].record.movie_id);
  const groups = Object.fromEntries(Object.entries(stats.groups).map(([dim, bins]) => [
    dim, Object.fromEntries(Object.entries(bins).filter(([, bin]) => bin.n >= 10)),
  ]));
  // Keep contrasting examples for every group eligible for a quantitative claim.
  const extremes = new Map<string, { low: { id: string; rating: number }; high: { id: string; rating: number } }>();
  for (const { record, movie } of watched) {
    if (record.my_comment || record.my_long_review) ids.add(record.movie_id);
    if (!movie || record.my_rating === null || !movie.douban_rating || (movie.rating_count ?? 0) < 100) continue;
    const sample = { id: record.movie_id, rating: record.my_rating };
    for (const [dim, labels] of Object.entries(movieDimensions(movie, profiles.get(sample.id)))) {
      for (const label of labels) {
        if (!groups[dim]?.[label]) continue;
        const key = JSON.stringify([dim, label]);
        const pair = extremes.get(key);
        if (!pair) extremes.set(key, { low: sample, high: sample });
        else if (sample.rating < pair.low.rating) pair.low = sample;
        else if (sample.rating > pair.high.rating) pair.high = sample;
      }
    }
  }
  for (const { low, high } of extremes.values()) { ids.add(low.id); ids.add(high.id); }
  for (const row of [...stats.contrarian.higher, ...stats.contrarian.lower]) ids.add(row.movie_id);

  // Include the strongest repeated credits per role and finding, with their original metric indexes.
  const perClass = new Map<string, number>();
  const crew = stats.crew.map((member, index) => ({ member, index })).filter(({ member }) => member.n >= 2)
    .sort((a, b) => Math.abs(b.member.shrunk_lift) - Math.abs(a.member.shrunk_lift) || b.member.n - a.member.n)
    .flatMap(({ member, index }) => {
      const key = JSON.stringify([member.track, member.classification]);
      const n = perClass.get(key) ?? 0;
      if (n >= 3) return [];
      perClass.set(key, n + 1);
      const movie_ids = member.movie_ids.slice(0, 3);
      const counterexamples = member.counterexamples.map(c => c.movie_id);
      for (const id of [...movie_ids, ...counterexamples]) ids.add(id);
      return [{ index, name: member.name, track: member.track, classification: member.classification,
        n: member.n, shrunk_lift: member.shrunk_lift, known_projects: member.known_projects,
        unclassified_projects: member.unclassified_projects, dominant_series: member.series[0], profile_n: member.profile_n,
        profile_concentration: member.profile_concentration, movie_ids, counterexamples }];
    });
  const partnerships = stats.partnerships.slice(0, 10).map(p => {
    const movie_ids = p.movie_ids.slice(0, 3);
    for (const id of movie_ids) ids.add(id);
    return { director: p.director_name, collaborator: p.collaborator_name, role: p.role, n: p.n, shrunk_lift: p.shrunk_lift, movie_ids };
  });
  const contrasts = stats.contrasts.map(c => ({
    genre: c.genre, n: c.n, rating_sd: c.rating_sd,
    high: c.high.films.map(f => f.movie_id), low: c.low.films.map(f => f.movie_id),
  }));
  const films = watched.filter(({ record }) => ids.has(record.movie_id)).map(({ record, movie }) => ({
    movie_id: record.movie_id, title: movie?.title, rating: record.my_rating,
    attributes: movie ? Object.fromEntries(Object.entries(movieDimensions(movie, profiles.get(record.movie_id)))
      .filter(([, labels]) => labels.length)) : undefined,
    comment: record.my_comment || undefined, long_review: record.my_long_review || undefined,
    review_relevance: signals.get(record.movie_id)?.relevance,
  }));
  return { films, stats: { ...stats, groups, crew, partnerships, contrasts }, review_signal_summary: reviewSummary(signals) };
}
