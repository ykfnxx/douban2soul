// Managed by Douban2Soul.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { getSelfUid, marksPage } from "./reader.js";

cli({
  site: "douban", name: "marks", access: "read", description: "Read marks with incremental pagination",
  domain: "movie.douban.com", strategy: Strategy.COOKIE, navigateBefore: false,
  args: [
    { name: "uid", help: "Douban user ID (defaults to signed-in account)" },
    { name: "status", default: "collect", choices: ["collect", "wish", "do", "all"] },
    { name: "limit", type: "int", default: 50, help: "Maximum records, or 0 for all" },
    { name: "since-id", help: "Stop at this movie ID (exclusive)" },
    { name: "since-date", help: "Include all marks on or after YYYY-MM-DD" },
    { name: "start-offset", type: "int", default: 0 },
    { name: "page-only", type: "boolean", default: false, help: "Return one page with its next offset and boundary mark" },
    { name: "timeout", type: "int", default: 900 },
  ],
  columns: ["title", "year", "myRating", "myStatus", "myDate", "myComment", "myTags", "url"],
  func: async (page, args) => {
    if (args["start-offset"] < 0 || args.limit < 0) throw new Error("Limit and offset must be nonnegative");
    if (args.status === "all" && (args["page-only"] || args["since-id"] || args["start-offset"])) {
      throw new Error("A cursor requires a single mark status");
    }
    if (args["since-date"] && !/^\d{4}-\d\d-\d\d$/.test(args["since-date"])) throw new Error("Expected YYYY-MM-DD");
    const uid = args.uid || await getSelfUid(page);
    const all = [];
    for (const status of args.status === "all" ? ["collect", "wish", "do"] : [args.status]) {
      let offset = args["start-offset"];
      do {
        const result = await marksPage(page, uid, status, offset, args["since-id"], args["since-date"]);
        if (args["page-only"]) return result;
        all.push(...result.marks);
        if (args.limit && all.length >= args.limit) return all.slice(0, args.limit);
        offset = result.next_offset;
      } while (offset !== null);
    }
    return all;
  },
});
