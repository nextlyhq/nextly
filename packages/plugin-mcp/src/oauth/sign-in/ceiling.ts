/**
 * What a person allows an AI app at most: a level, and the collections and
 * Singles it covers.
 *
 * The shape is the one core keeps with a pass: `level` is `read`, or `draft`
 * for reading and writing drafts, and `collections` names 1 to 500 of them
 * once each. All of them is said by naming each: core would read a ceiling
 * without names as everything, what is added later included, which nobody was
 * shown. It is fixed at consent, and carried unchanged from the grant step to
 * the connection's record and to core, which keeps it with the pass.
 *
 * @module oauth/sign-in/ceiling
 */
import { z } from "zod";

/** The levels a person can choose, narrowest first. */
export const LEVELS = ["read", "draft"] as const;

/** A level a person can choose. */
export type AccessLevel = (typeof LEVELS)[number];

/** What a person allowed, as core keeps it with a pass. */
export interface AccessCeiling {
  readonly level: AccessLevel;
  readonly collections: readonly string[];
}

/** The most collections and Singles one answer may name. */
export const MAX_CEILING_COLLECTIONS = 500;

/** A collection's or a Single's slug, as core accepts one. */
const SLUG = z
  .string()
  .max(50)
  .regex(/^[a-z][a-z0-9_-]*$/);

/** A ceiling as the consent page sends it; anything else in it is refused. */
export const CEILING_SCHEMA: z.ZodType<AccessCeiling> = z.strictObject({
  level: z.enum(LEVELS),
  collections: z
    .array(SLUG)
    .min(1)
    .max(MAX_CEILING_COLLECTIONS)
    .refine(slugs => new Set(slugs).size === slugs.length),
});

/** Whether `level` allows no more than `highest` does. */
export function isWithinLevel(
  level: AccessLevel,
  highest: AccessLevel
): boolean {
  return LEVELS.indexOf(level) <= LEVELS.indexOf(highest);
}
