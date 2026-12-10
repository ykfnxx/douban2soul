import { z } from "zod";
import { DoubanId } from "@douban2soul/contracts";
import type { MoviePatch } from "./catalog-cache.js";

const LegacyFilm = z.object({
  title: z.string().nullable().optional(),
  original_title: z.string().nullable().optional(),
  year: z.union([z.int(), z.string().regex(/^\d{4}$/)]).nullable().optional(),
  genre: z.array(z.string()).optional(),
  country: z.string().optional(),
  duration: z.int().nullable().optional(),
  douban_rating: z.number().min(0).max(10).nullable().optional(),
  rating_count: z.int().nonnegative().nullable().optional(),
  director: z.array(z.string()).optional(),
  cast: z.array(z.string()).optional(),
});

export function parseLegacyCatalog(input: unknown): MoviePatch[] {
  return Object.entries(z.record(DoubanId, LegacyFilm).parse(input)).map(([movieId, movie]) => {
    const credits: NonNullable<MoviePatch["credits"]> = {};
    for (const role of ["director", "cast"] as const) {
      const names = movie[role];
      if (names !== undefined) {
        credits[role] = names.map((name, index) => ({
          person_id: null,
          name: name.trim(),
          billing_order: index + 1,
        })).filter(({ name }) => name !== "");
      }
    }

    return {
      movie_id: movieId,
      schema_ver: 1,
      fields: {
        title: movie.title,
        original_title: movie.original_title,
        year: movie.year == null ? movie.year : Number(movie.year),
        genres: movie.genre,
        countries: movie.country?.split(/[\/、,，]/).map((country) => country.trim()).filter(Boolean),
        duration: movie.duration,
        douban_rating: movie.douban_rating,
        rating_count: movie.rating_count,
      },
      credits,
    };
  });
}
