// Reviewed series memberships for the methodology's worked examples. A caller can
// supply a larger catalog keyed by Douban ID. Missing entries have unknown membership.
export type SeriesCatalog = ReadonlyMap<string, string | null>;
const reviewed: [string, string | null][] = [];
for (const [label, ids] of [
  ["Marvel Cinematic Universe", ["25821634", "26100958", "24773958", "1866471", "6560058", "10741834", "1866479", "6390823", "25820460", "2138838"]],
  ["Madagascar", ["1994876", "3178770", "1309201", "11810348"]],
  ["Meet the Parents", ["1308987", "1294829"]],
  ["Night at the Museum", ["21349734", "2257732", "1835843"]],
] as const) {
  for (const id of ids) reviewed.push([id, label]);
}
reviewed.push(["6803494", null]); // Rush, the documented standalone counterexample.
export const referenceSeries: SeriesCatalog = new Map(reviewed);
