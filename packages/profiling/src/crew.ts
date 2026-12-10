import type { CrewPreference, CrewTrack, MovieCatalogItem, PersonCredit, StatsSnapshot } from "@douban2soul/contracts";
import type { SeriesCatalog } from "./index.js";
import { lift, mean, score, tagCounts, type Observation } from "./statistics.js";

function normalizedName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

export function personKey(person: Pick<PersonCredit, "person_id" | "name">): string {
  return person.person_id ?? "name:" + normalizedName(person.name);
}

type Entry = { person: PersonCredit; track: CrewTrack; rows: Observation[] };
type Partnership = { directorKey: string; partnerKey: string; director: PersonCredit; partner: PersonCredit; role: "writer" | "lead" | "voice"; rows: Observation[] };

function summarize(entry: Entry, globalGap: number, projects: SeriesCatalog): CrewPreference {
  const { person, track, rows } = entry;
  const stats = lift(rows, globalGap, 5);
  const series = new Map<string, Observation[]>();
  let standalone = 0, unknown = 0;
  for (const row of rows) {
    const label = projects.get(row.movie.movie_id);
    if (label === undefined) unknown++;
    else if (label === null) standalone++;
    else {
      const members = series.get(label) ?? [];
      members.push(row);
      series.set(label, members);
    }
  }
  const ranked = [...series].map(([label, members]) => ({ label, n: members.length, share: members.length / rows.length }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
  const profileN = rows.filter(row => row.profile).length;
  const concentration = Object.entries(tagCounts(rows)).map(([dimension, tags]) => {
    const [value, n] = Object.entries(tags).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0];
    return { dimension, value, share: n / profileN };
  });
  const dominant = ranked.find(group => group.n >= 3 && group.share >= 0.6);
  const counterexamples: Observation[] = [];
  if (dominant) {
    const typical = mean(series.get(dominant.label)!.map(row => row.rating));
    for (const row of rows) {
      const label = projects.get(row.movie.movie_id);
      if (label !== undefined && label !== dominant.label && Math.abs(row.rating - typical) >= 4) {
        counterexamples.push(row);
      }
    }
  }
  const confoundedByProfile = profileN >= 3 && profileN >= rows.length / 2 &&
    concentration.some(tag => tag.dimension === "production" && tag.value === "franchise_sequel" && tag.share >= 0.75);
  let classification: CrewPreference["classification"] = null;
  if (dominant || confoundedByProfile || (track === "voice" && rows.length >= 3)) {
    classification = "confounded";
  } else if (rows.length >= 5) {
    if (stats.shrunk_lift <= -1 && stats.mean_rating < 6) classification = "high_exposure";
    else if (stats.rating_sd >= 2 && rows.some(r => r.rating === 10) && rows.some(r => r.rating <= 4)) {
      classification = "divided";
    } else if (stats.shrunk_lift >= 0.5 && stats.rating_sd <= 1.5 && (unknown > 0 || series.size + standalone >= 2)) {
      classification = "consistent_favorite";
    }
  }
  return {
    ...stats, track, classification, person_id: person.person_id, name: person.name,
    movie_ids: rows.map(row => row.movie.movie_id), series: ranked, known_projects: series.size + standalone,
    unclassified_projects: unknown, counterexamples: counterexamples.map(score),
    profile_n: profileN, profile_concentration: concentration,
  };
}

export function creditedPeople(movie: MovieCatalogItem) {
  const credits = movie.credits;
  const directors = credits.filter(c => c.role === "director");
  // Old catalogs carry names only. Resolve an absent ID locally if that name has one known ID.
  const identities = new Map<string, Set<string>>();
  for (const c of credits) {
    if (c.person_id === null) continue;
    const ids = identities.get(normalizedName(c.name)) ?? new Set<string>();
    ids.add(c.person_id);
    identities.set(normalizedName(c.name), ids);
  }
  const key = (c: PersonCredit) => {
    const ids = identities.get(normalizedName(c.name));
    return c.person_id === null && ids?.size === 1 ? [...ids][0] : personKey(c);
  };
  const seen = new Set<string>();
  const people: { person: PersonCredit; key: string; track: CrewTrack }[] = [];
  for (const credit of credits) {
    let track: CrewTrack;
    if (credit.role === "cast") {
      if (credit.billing_order === null || credit.billing_order < 1 || credit.billing_order > 3) continue;
      track = movie.genres.includes("动画") || movie.genres.includes("Animation") ? "voice" : "lead";
    } else if (credit.role === "writer") {
      track = directors.some(d => key(d) === key(credit)) ? "writer_director" : "writer";
    } else track = "director";
    const creditKey = key(credit);
    const entryKey = JSON.stringify([creditKey, track]);
    if (seen.has(entryKey)) continue;
    seen.add(entryKey);
    const person = credit.person_id === null && !creditKey.startsWith("name:") ? { ...credit, person_id: creditKey } : credit;
    people.push({ person, key: creditKey, track });
  }
  return people;
}

export function crewStats(rows: Observation[], globalGap: number, projects: SeriesCatalog):
  Pick<StatsSnapshot, "crew" | "partnerships"> {
  const entries = new Map<string, Entry>();
  const pairs = new Map<string, Partnership>();
  for (const row of rows) {
    const people = creditedPeople(row.movie);
    const directors = people.filter(p => p.track === "director");
    for (const { person, key: creditKey, track } of people) {
      const entryKey = JSON.stringify([creditKey, track]);
      const entry = entries.get(entryKey) ?? { person, track, rows: [] };
      entry.rows.push(row);
      entries.set(entryKey, entry);
      if (track === "director") continue;
      const role = track === "writer_director" ? "writer" : track;
      for (const { person: director, key: directorKey } of directors) {
        if (directorKey === creditKey) continue;
        const pairKey = JSON.stringify([directorKey, creditKey, role]);
        const pair = pairs.get(pairKey) ?? { directorKey, partnerKey: creditKey, director, partner: person, role, rows: [] };
        pair.rows.push(row);
        pairs.set(pairKey, pair);
      }
    }
  }
  const crew = [...entries.values()].map(entry => summarize(entry, globalGap, projects))
    .sort((a, b) => b.shrunk_lift - a.shrunk_lift || b.n - a.n || a.name.localeCompare(b.name));
  const partnerships: StatsSnapshot["partnerships"] = [];
  for (const pair of pairs.values()) {
    if (pair.rows.length < 2) continue;
    const stats = lift(pair.rows, globalGap, 5);
    if (stats.mean_rating >= 8.5 && stats.shrunk_lift > 0) partnerships.push({
      ...stats, role: pair.role, director_key: pair.directorKey, director_name: pair.director.name,
      collaborator_key: pair.partnerKey, collaborator_name: pair.partner.name,
      movie_ids: pair.rows.map(row => row.movie.movie_id),
    });
  }
  partnerships.sort((a, b) => b.shrunk_lift - a.shrunk_lift || b.n - a.n);
  return { crew, partnerships };
}
