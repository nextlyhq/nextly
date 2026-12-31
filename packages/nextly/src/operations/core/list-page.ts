/**
 * Where a core list operation's page ended, as its result's `meta` states it: the most a page
 * holds, the cursor for the next page (null on the last), the whole list's size where it was
 * counted, and whether a byte cap cut the page short. The run path reads it back as the outcome's
 * page (`OperationRunPage`), so every list declares it alike.
 *
 * @module operations/core/list-page
 * @experimental
 */
import { z } from "zod";

/**
 * A core list's `meta`, as its output schema declares it.
 *
 * @experimental
 */
export const LIST_PAGE_META = z.object({
  limit: z.number(),
  next: z.string().nullable(),
  total: z.number().nullable(),
  truncated: z.boolean(),
});
