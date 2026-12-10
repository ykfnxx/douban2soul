import { createHash } from "node:crypto";
import { z } from "zod";
import {
  CreditRole,
  DoubanId,
  MovieCatalogItem,
  MovieFields,
  UserRecord,
  type Dataset,
  type DatasetReader,
} from "@douban2soul/contracts";
import { CatalogCache, type MoviePatch } from "./catalog-cache.js";
import { parseLegacyCatalog } from "./legacy-catalog.js";

export const ExportMark = z.object({
  movieId: DoubanId,
  myRating: UserRecord.shape.my_rating,
  myStatus: UserRecord.shape.my_status,
  myDate: z.string().nullable(),
  myComment: z.string().nullable(),
  myTags: z.array(z.string()).optional(),
  myLongReview: z.string().nullable().optional(),
});

export function catalogPatches(input: unknown): MoviePatch[] {
  if (!Array.isArray(input)) return parseLegacyCatalog(input);
  return MovieCatalogItem.array()
    .parse(input)
    .map((movie) => ({
      movie_id: movie.movie_id,
      schema_ver: movie.schema_ver,
      fields: MovieFields.parse(movie),
      credits: Object.fromEntries(
        CreditRole.options.map((role) => [role, movie.credits.filter((c) => c.role === role)]),
      ),
    }));
}

export class OfflineLibrary extends CatalogCache implements DatasetReader {
  constructor(path: string) {
    super(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY, opencli_profile TEXT, dataset_version INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS user_records (
      user_id TEXT NOT NULL REFERENCES users, movie_id TEXT NOT NULL, facts TEXT NOT NULL CHECK(json_valid(facts)),
      first_synced_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(user_id,movie_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS records_movie ON user_records(movie_id);`);
  }

  importMarks(uid: string, marks: z.infer<typeof ExportMark>[]) {
    return this.transaction(() => this.saveMarks(uid, marks));
  }

  protected saveMarks(uid: string, marks: readonly z.infer<typeof ExportMark>[]) {
    this.db.prepare("INSERT OR IGNORE INTO users(user_id) VALUES (?)").run(uid);
    const previous = this.db.prepare("SELECT facts FROM user_records WHERE user_id=? AND movie_id=?");
    const upsert = this.db.prepare(`INSERT INTO user_records VALUES (?,?,?,?,?)
      ON CONFLICT(user_id,movie_id) DO UPDATE SET facts=excluded.facts,updated_at=excluded.updated_at
      WHERE user_records.facts<>excluded.facts`);
    let changed = 0;
    const now = new Date().toISOString();
    for (const m of marks) {
      const old = previous.get(uid, m.movieId);
      const prior = old ? (JSON.parse(String(old.facts)) as UserRecord) : undefined;
      const comment = m.myComment || null;
      const facts = JSON.stringify({
        my_rating: m.myRating,
        my_comment: comment,
        my_long_review: m.myLongReview === undefined ? (prior?.my_long_review ?? null) : m.myLongReview,
        my_tags: m.myTags ?? prior?.my_tags ?? [],
        my_status: m.myStatus,
        my_date: m.myDate || null,
        comment_hash: comment ? createHash("sha256").update(comment).digest("hex") : null,
      });
      changed += Number(upsert.run(uid, m.movieId, facts, now, now).changes);
    }
    if (changed) this.db.prepare("UPDATE users SET dataset_version=dataset_version+1 WHERE user_id=?").run(uid);
    return changed;
  }

  importMovies(patches: MoviePatch[]) {
    return this.transaction(() => {
      const affected = new Set<string>();
      const snapshot = (id: string) => {
        const movie = this.get(id);
        return movie && JSON.stringify({ ...movie, updated_at: undefined });
      };
      const owners = this.db.prepare("SELECT user_id FROM user_records WHERE movie_id=?");
      for (const patch of patches) {
        const before = snapshot(patch.movie_id);
        this.write(patch);
        if (snapshot(patch.movie_id) !== before) {
          for (const row of owners.all(patch.movie_id)) affected.add(String(row.user_id));
        }
      }
      const bump = this.db.prepare("UPDATE users SET dataset_version=dataset_version+1 WHERE user_id=?");
      for (const uid of affected) bump.run(uid);
    });
  }

  catalog() {
    return this.db
      .prepare("SELECT movie_id FROM movies ORDER BY movie_id")
      .all()
      .map((r) => this.get(String(r.movie_id))!);
  }

  readDataset(uid: string): Dataset {
    return this.transaction(() => {
      const user = this.db.prepare("SELECT dataset_version FROM users WHERE user_id=?").get(uid);
      const rows = this.db.prepare("SELECT * FROM user_records WHERE user_id=? ORDER BY movie_id").all(uid);
      return {
        user_id: uid,
        dataset_version: Number(user?.dataset_version ?? 0),
        rows: rows.map((r) => ({
          record: {
            ...JSON.parse(String(r.facts)),
            user_id: uid,
            movie_id: String(r.movie_id),
            first_synced_at: String(r.first_synced_at),
            updated_at: String(r.updated_at),
          },
          movie: this.get(String(r.movie_id)) ?? null,
        })),
      };
    }, true);
  }

  coverage(uid: string) {
    const row = this.db
      .prepare(
        `SELECT COUNT(r.movie_id) AS records, COUNT(m.movie_id) AS catalogued,
      COUNT(CASE WHEN m.schema_ver>=2 AND (SELECT COUNT(*) FROM json_each(m.data,'$.fields'))=?
        AND json_array_length(m.data,'$.credit_roles')=3 THEN 1 END) AS complete,
      COALESCE(MAX(u.dataset_version),0) AS dataset_version FROM users u LEFT JOIN user_records r USING(user_id)
      LEFT JOIN movies m USING(movie_id) WHERE u.user_id=?`,
      )
      .get(MovieFields.keyof().options.length, uid)!;
    return {
      records: Number(row.records),
      catalogued: Number(row.catalogued),
      complete: Number(row.complete),
      dataset_version: Number(row.dataset_version),
    };
  }
}
