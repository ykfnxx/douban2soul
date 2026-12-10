// Managed by Douban2Soul.
import { AuthRequiredError } from "@jackwener/opencli/errors";
import { extractMarks, extractMovie, inspectPage, markBoundary } from "./pages.js";

// openCLI 1.8.6 exposes its registry as a package export and ships Douban helpers under clis/.
const upstream = await import(new URL("../../clis/douban/utils.js", import.meta.resolve("@jackwener/opencli")));
export const { getSelfUid, loadDoubanSubjectDetail, splitDoubanTitle } = upstream;

async function visit(page, url) {
  await page.goto(url, { waitUntil: "load", settleMs: 1200 });
  const state = await page.evaluate("(" + inspectPage.toString() + ")()");
  if (state.auth) throw new AuthRequiredError("douban.com", "Session or verification required");
  if (state.unavailable) throw Object.assign(new Error("Douban page unavailable"), { code: "PAGE_UNAVAILABLE" });
  const expected = new URL(url);
  if (state.host !== expected.hostname || state.path.replace(/\/$/, "") !== expected.pathname.replace(/\/$/, "")) {
    throw new Error("Unexpected Douban page");
  }
}

export async function marksPage(page, uid, status, offset, sinceId, sinceDate) {
  const url = new URL("https://movie.douban.com/people/" + encodeURIComponent(uid) + "/" + status);
  url.search = new URLSearchParams({ start: String(offset), sort: "time", rating: "all", filter: "all", mode: "grid" });
  await visit(page, url.href);
  const marks = await page.evaluate("(" + extractMarks.toString() + ")(" + JSON.stringify(status) + ")");
  const boundary = markBoundary(marks, sinceId, sinceDate);
  return {
    marks: boundary === -1 ? marks : marks.slice(0, boundary),
    boundary: boundary >= 0 && marks[boundary].movieId === sinceId ? marks[boundary] : null,
    next_offset: boundary >= 0 || marks.length < 15 ? null : offset + marks.length,
  };
}

export async function readMovie(page, id) {
  if (!/^\d+$/.test(id)) throw new Error("Expected numeric subject ID");
  await visit(page, "https://movie.douban.com/subject/" + id + "/");
  const data = await page.evaluate("(" + extractMovie.toString() + ")()");
  const { title, originalTitle } = splitDoubanTitle(data.fields.title);
  return { movie_id: id, schema_ver: 2, ...data, fields: { ...data.fields, title, original_title: originalTitle || null } };
}
