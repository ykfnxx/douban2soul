import { z } from "zod";
import { DoubanId } from "./catalog.js";

export const UserRecord = z.object({
  user_id: z.string().min(1),
  movie_id: DoubanId,
  my_rating: z.literal([2, 4, 6, 8, 10]).nullable(),
  my_comment: z.string().nullable(),
  my_long_review: z.string().nullable(),
  my_tags: z.array(z.string()),
  comment_hash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  my_date: z.string().nullable(),
  my_status: z.enum(["collect", "wish", "do"]),
  first_synced_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type UserRecord = z.infer<typeof UserRecord>;
