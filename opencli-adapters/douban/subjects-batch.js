// Managed by Douban2Soul.
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { once } from "node:events";
import { cli, Strategy } from "@jackwener/opencli/registry";
import { readMovie } from "./reader.js";

cli({
  site: "douban", name: "subjects-batch", access: "read", description: "Stream one NDJSON event per movie ID",
  domain: "movie.douban.com", strategy: Strategy.COOKIE, navigateBefore: false,
  siteSession: "persistent", defaultWindowMode: "background",
  args: [{ name: "ids-file", required: true, help: "File with one numeric movie ID per line" },
    { name: "timeout", type: "int", default: 900 }],
  func: async (page, args) => {
    const ids = (await readFile(args["ids-file"], "utf8")).split(/\s+/).filter(Boolean);
    if (!ids.every(id => /^\d+$/.test(id))) throw new Error("Invalid subject ID in input file");
    for (const [index, id] of ids.entries()) {
      if (index) await setTimeout(1500 + Math.random() * 500);
      let event;
      try {
        event = { kind: "movie", patch: await readMovie(page, id) };
      } catch (error) {
        if (error.code !== "PAGE_UNAVAILABLE") throw error;
        event = { kind: "failed", movie_id: id, message: "Movie detail could not be read" };
      }
      if (!process.stdout.write(JSON.stringify(event) + "\n")) await once(process.stdout, "drain");
    }
  },
});
