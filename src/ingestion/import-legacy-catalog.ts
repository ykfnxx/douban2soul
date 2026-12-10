import { readFileSync } from "node:fs";
import { CatalogCache } from "./catalog-cache.js";
import { parseLegacyCatalog } from "./legacy-catalog.js";

const [source, destination] = process.argv.slice(2);
if (!source || !destination) {
  throw new Error("Usage: npm run catalog:import -- <legacy JSON> <SQLite file>");
}

const movies = parseLegacyCatalog(JSON.parse(readFileSync(source, "utf-8")));
const catalog = new CatalogCache(destination);
try {
  const inserted = catalog.seed(movies);
  process.stdout.write(`Imported ${inserted} of ${movies.length} movies.\n`);
} finally {
  catalog.close();
}
