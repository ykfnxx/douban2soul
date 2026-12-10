import { DatabaseSync } from "node:sqlite";
import {
  CreditRole,
  type MovieCatalogItem,
  type MovieFields,
  type PersonCredit,
} from "@douban2soul/contracts";

type Credit = Omit<PersonCredit, "role">;

export type MoviePatch = {
  movie_id: string;
  schema_ver: number;
  // Omit unfetched fields. A null value records confirmed absence for a nullable field.
  fields: Partial<MovieFields>;
  credits?: Partial<Record<CreditRole, readonly Credit[]>>;
};

type Requirements = {
  schema_ver: number;
  fields?: readonly (keyof MovieFields)[];
  credit_roles?: readonly CreditRole[];
};

type StoredFilm = {
  fields: Partial<MovieFields>;
  credit_roles: CreditRole[];
};

type MovieRow = {
  movie_id: string;
  data: string;
  credits: string;
  schema_ver: number;
  updated_at: string;
};

function normalizedName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

export class CatalogCache {
  protected readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS movies (
        movie_id TEXT PRIMARY KEY,
        data TEXT NOT NULL CHECK (json_valid(data)),
        schema_ver INTEGER NOT NULL CHECK (schema_ver > 0),
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS people (
        person_key TEXT PRIMARY KEY,
        celebrity_id TEXT UNIQUE,
        name TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS movie_credits (
        movie_id TEXT NOT NULL REFERENCES movies(movie_id),
        person_key TEXT NOT NULL REFERENCES people(person_key),
        role TEXT NOT NULL CHECK (role IN ('director', 'writer', 'cast')),
        billing_order INTEGER,
        PRIMARY KEY (movie_id, role, person_key)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS movie_credits_person_key ON movie_credits(person_key);
    `);
  }

  close(): void {
    this.db.close();
  }

  get(movieId: string): MovieCatalogItem | undefined {
    return this.read(movieId)?.item;
  }

  getIfComplete(movieId: string, requirements: Requirements): MovieCatalogItem | undefined {
    const cached = this.read(movieId);
    if (cached && cached.item.schema_ver >= requirements.schema_ver
      && (requirements.fields ?? []).every(field => field in cached.data.fields)
      && (requirements.credit_roles ?? []).every(role => cached.data.credit_roles.includes(role))) {
      return cached.item;
    }
    return undefined;
  }

  async getOrFetch(
    movieId: string,
    requirements: Requirements,
    fetch: (movieId: string) => Promise<MoviePatch | null>,
  ): Promise<MovieCatalogItem | undefined> {
    const cached = this.getIfComplete(movieId, requirements);
    if (cached) return cached;

    const patch = await fetch(movieId);
    if (patch === null) {
      return this.get(movieId);
    }
    if (patch.movie_id !== movieId) {
      throw new Error(`Catalog fetch for ${movieId} returned ${patch.movie_id}`);
    }
    this.transaction(() => this.write(patch));
    return this.get(movieId);
  }

  seed(movies: readonly MoviePatch[]): number {
    return this.transaction(() => {
      const existing = this.db.prepare("SELECT 1 FROM movies WHERE movie_id = ?");
      let inserted = 0;
      for (const movie of movies) {
        if (!existing.get(movie.movie_id)) {
          this.write(movie);
          inserted++;
        }
      }
      return inserted;
    });
  }

  private read(movieId: string): { item: MovieCatalogItem; data: StoredFilm } | undefined {
    const row = this.db.prepare(`
      SELECT movies.*, (
        SELECT json_group_array(json_object(
          'person_id', people.celebrity_id, 'name', people.name,
          'role', credits.role, 'billing_order', credits.billing_order
        ) ORDER BY credits.role, credits.billing_order NULLS LAST, credits.person_key)
        FROM movie_credits AS credits JOIN people USING (person_key)
        WHERE credits.movie_id = movies.movie_id
      ) AS credits FROM movies WHERE movie_id = ?
    `).get(movieId) as MovieRow | undefined;
    if (!row) {
      return undefined;
    }
    const data: StoredFilm = JSON.parse(row.data);
    return {
      data,
      item: {
        title: null,
        original_title: null,
        year: null,
        imdb_id: null,
        genres: [],
        countries: [],
        duration: null,
        summary: null,
        hot_comments: [],
        awards: [],
        douban_rating: null,
        rating_count: null,
        ...data.fields,
        movie_id: row.movie_id,
        credits: JSON.parse(row.credits),
        schema_ver: row.schema_ver,
        updated_at: row.updated_at,
      },
    };
  }

  protected write(patch: MoviePatch): void {
    const existing = this.read(patch.movie_id);
    const data = existing?.data ?? { fields: {}, credit_roles: [] };
    const currentVersion = existing?.item.schema_ver ?? 0;
    const stale = patch.schema_ver < currentVersion;
    const fields = Object.fromEntries(Object.entries(patch.fields).filter(([key, value]) => {
      if (value === undefined || (typeof value === "string" && value.trim() === "")) {
        return false;
      }
      return !(key in data.fields)
        || (!stale && value !== null && (!Array.isArray(value) || value.length > 0));
    }));
    data.fields = { ...data.fields, ...fields };
    const updatedRoles = CreditRole.options.filter((role) =>
      patch.credits?.[role] !== undefined && (!stale || !data.credit_roles.includes(role)),
    );
    data.credit_roles = [...new Set([...data.credit_roles, ...updatedRoles])];

    this.db.prepare(`
      INSERT INTO movies (movie_id, data, schema_ver, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (movie_id) DO UPDATE SET
        data = excluded.data, schema_ver = excluded.schema_ver, updated_at = excluded.updated_at
    `).run(
      patch.movie_id,
      JSON.stringify(data),
      Math.max(currentVersion, patch.schema_ver),
      new Date().toISOString(),
    );

    for (const role of updatedRoles) {
      const credits = patch.credits?.[role];
      if (credits?.length) {
        const previous = existing?.item.credits.filter((credit) => credit.role === role) ?? [];
        this.replaceCredits(patch.movie_id, role, credits, previous);
      }
    }
  }

  private replaceCredits(
    movieId: string,
    role: CreditRole,
    credits: readonly Credit[],
    previous: readonly Credit[],
  ): void {
    this.db.prepare("DELETE FROM movie_credits WHERE movie_id = ? AND role = ?").run(movieId, role);
    const savePerson = this.db.prepare(`
      INSERT INTO people (person_key, celebrity_id, name) VALUES (?, ?, ?)
      ON CONFLICT (person_key) DO UPDATE SET name = excluded.name
    `);
    const saveCredit = this.db.prepare(`
      INSERT INTO movie_credits (movie_id, person_key, role, billing_order) VALUES (?, ?, ?, ?)
      ON CONFLICT (movie_id, role, person_key) DO NOTHING
    `);
    for (const credit of credits) {
      const name = normalizedName(credit.name);
      let known = credit.person_id === null ? undefined : previous.find((person) =>
        person.person_id === credit.person_id,
      );
      // Resolve a name match only within the same movie and role, and only when it is unique.
      if (
        !known && previous.length
        && credits.filter((person) => normalizedName(person.name) === name).length === 1
      ) {
        const matches = previous.filter((person) => normalizedName(person.name) === name);
        if (matches.length === 1 && (credit.person_id === null || matches[0].person_id === null)) {
          known = matches[0];
        }
      }
      const personId = credit.person_id ?? known?.person_id ?? null;
      const key = personId === null ? `name:${name}` : `douban:${personId}`;
      savePerson.run(key, personId, credit.name);
      saveCredit.run(movieId, key, role, credit.billing_order ?? known?.billing_order ?? null);
    }

    const provisional = previous.filter((credit) => credit.person_id === null);
    if (provisional.length) {
      const deleteOrphan = this.db.prepare(`
        DELETE FROM people WHERE person_key = ? AND NOT EXISTS (
          SELECT 1 FROM movie_credits WHERE movie_credits.person_key = people.person_key
        )
      `);
      for (const credit of provisional) {
        deleteOrphan.run(`name:${normalizedName(credit.name)}`);
      }
    }
  }

  protected transaction<T>(run: () => T, readOnly = false): T {
    this.db.exec(readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
