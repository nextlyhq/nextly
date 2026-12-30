/**
 * What a person allowed an AI app when they connected it, recorded with the
 * app's pass.
 *
 * One strict reading serves both ends: what a plugin gives at consent is
 * judged by it before anything is stored, and what the pass's `ceiling` column
 * holds is judged by it again on every read. Whatever it does not know refuses
 * the whole value rather than being dropped, since a part left out would allow
 * the app more than its person did.
 *
 * @module auth/cli-credentials/ai-app-ceiling
 */
import { z } from "zod";

import { isAddressSpelling } from "../../shared/address-rule";

/**
 * What a person allowed an AI app when they connected it, recorded with its
 * pass: how far the app may go, and in which collections.
 *
 * @experimental
 */
export interface AiAppCeiling {
  /** `read`: only reading. `draft`: reading, and changes kept as drafts. */
  readonly level: "read" | "draft";
  /**
   * The slugs of the only collections the app may work in: 1 to 500, each
   * once. Left out, the person named none, and the ceiling limits the level
   * alone.
   */
  readonly collections?: readonly string[];
}

/** The most collections one ceiling names. */
const COLLECTIONS_MAX = 500;

/**
 * A ceiling, in its one canonical form: the level, then the collections in
 * alphabetical order, so the same consent is always stored as the same text.
 * An empty list is refused rather than read as "no collection" or "every
 * collection", and so is a slug named twice.
 */
const CEILING = z.strictObject({
  level: z.enum(["read", "draft"]),
  collections: z
    .array(z.string().refine(isAddressSpelling))
    .min(1)
    .max(COLLECTIONS_MAX)
    .refine(slugs => new Set(slugs).size === slugs.length)
    .transform(slugs => [...slugs].sort())
    .optional(),
});

/** `value` as a ceiling in canonical form, or null when it is not one. */
export function aiAppCeilingFrom(value: unknown): AiAppCeiling | null {
  const read = CEILING.safeParse(value);
  return read.success ? read.data : null;
}

/**
 * The ceiling a pass's column holds, stored as JSON text; null when it holds
 * none, or a text that is not a ceiling.
 */
export function storedAiAppCeiling(value: unknown): AiAppCeiling | null {
  if (typeof value !== "string") return null;
  try {
    return aiAppCeilingFrom(JSON.parse(value));
  } catch {
    return null;
  }
}
