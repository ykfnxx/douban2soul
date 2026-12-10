// Managed by Douban2Soul.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { loadDoubanSubjectDetail, readMovie } from "./reader.js";

cli({
  site: "douban", name: "subject", access: "read", description: "Read a movie or book detail page",
  domain: "movie.douban.com", strategy: Strategy.COOKIE, navigateBefore: false,
  args: [{ name: "id", positional: true, required: true }, { name: "type", default: "movie", choices: ["movie", "book"] }],
  func: async (page, { id, type }) => {
    if (type === "book") return [await loadDoubanSubjectDetail(page, id, "book")];
    const { fields: f, credits } = await readMovie(page, id);
    return [{ id, type, title: f.title, originalTitle: f.original_title, year: String(f.year ?? ""),
      genres: f.genres.join(","), country: f.countries, duration: f.duration, directors: credits.director.map(c => c.name).join(","),
      writers: credits.writer.map(c => c.name), casts: credits.cast.map(c => c.name), credits,
      summary: f.summary, rating: f.douban_rating, ratingCount: f.rating_count, imdb_id: f.imdb_id,
      hot_comments: f.hot_comments, awards: f.awards, url: "https://movie.douban.com/subject/" + id + "/" }];
  },
});
