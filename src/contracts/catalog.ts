import { z } from "zod";

export const DoubanId = z.string().regex(/^\d+$/);
export const CreditRole = z.enum(["director", "writer", "cast"]);
export type CreditRole = z.infer<typeof CreditRole>;

export const PersonCredit = z.object({
  person_id: DoubanId.nullable(),
  name: z.string().trim().min(1),
  role: CreditRole,
  billing_order: z.int().nonnegative().nullable(),
});
export type PersonCredit = z.infer<typeof PersonCredit>;

export const MovieFields = z.object({
  title: z.string().nullable(),
  original_title: z.string().nullable(),
  year: z.int().nullable(),
  imdb_id: z.string().nullable(),
  genres: z.array(z.string()),
  countries: z.array(z.string()),
  duration: z.int().nullable(),
  summary: z.string().nullable(),
  hot_comments: z.array(z.string()),
  awards: z.array(z.string()),
  douban_rating: z.number().min(0).max(10).nullable(),
  rating_count: z.int().nonnegative().nullable(),
});
export type MovieFields = z.infer<typeof MovieFields>;

export const MovieCatalogItem = MovieFields.extend({
  movie_id: DoubanId,
  credits: z.array(PersonCredit),
  schema_ver: z.int().positive(),
  updated_at: z.iso.datetime(),
});
export type MovieCatalogItem = z.infer<typeof MovieCatalogItem>;
