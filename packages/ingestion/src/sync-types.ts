import { z } from "zod";
import { DoubanId, MovieFields, PersonCredit } from "@douban2soul/contracts";

import { ExportMark } from "./offline.js";

export const Mark = ExportMark;
export type Mark = z.infer<typeof Mark>;
export type Status = Mark["myStatus"];
export const MarkPage = z.object({
  marks: z.array(Mark), boundary: Mark.nullable(), next_offset: z.int().nonnegative().nullable(),
});
export type MarkPage = z.infer<typeof MarkPage>;
const Credits = z.array(PersonCredit.omit({ role: true }).extend({ billing_order: z.int().positive() }));
export const BatchEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("movie"), patch: z.object({
    movie_id: DoubanId, schema_ver: z.literal(2), fields: MovieFields,
    credits: z.object({ director: Credits, writer: Credits, cast: Credits }),
  }) }),
  z.object({ kind: z.literal("failed"), movie_id: DoubanId, message: z.string() }),
]);
export type BatchEvent = z.infer<typeof BatchEvent>;
export class NeedsAuth extends Error {}

export interface SyncSource {
  preflight(): Promise<void>;
  marks(uid: string, status: Status, offset: number, sinceId: string | null): Promise<MarkPage>;
  subjects(ids: string[]): AsyncIterable<BatchEvent>;
}
