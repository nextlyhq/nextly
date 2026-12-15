/**
 * The zod the admin's form screens validate with: `zod/mini`, with zod's
 * English messages loaded.
 *
 * `zod/mini` is zod's tree-shakable build, so a form ships the checks it uses.
 * The chained `zod` API ships every method of every schema class, JSON Schema
 * conversion among them, to each route that imports it: about 12 KB gzipped of
 * a sign-in screen's own code. The shell already validates with `zod/mini`.
 *
 * Mini loads no locale, so an issue without a message of its own would read
 * "Invalid input". English is configured here, as the chained API configures
 * it on import, so a form's messages read the same either way. Schemas a form
 * screen validates with import `z` from this module rather than from
 * `zod/mini`, so the messages are loaded wherever they are used.
 *
 * @module lib/forms/form-zod
 */

import { en } from "zod/locales";
import * as z from "zod/mini";

z.config(en());

export { z };

/**
 * An email check against zod's own email pattern, the one `z.email()` tests.
 * A plain check rather than `z.email()` because that schema class joins the zod
 * code in the chunk every admin route loads, which is at its size budget while
 * any screen still validates with the chained `zod` API.
 */
export function emailCheck(message: string): z.core.$ZodCheckRegex {
  return z.regex(z.regexes.email, message);
}

/** What {@link optionalOrEmpty} builds. */
export type OptionalOrEmpty<T extends z.ZodMiniType> = z.ZodMiniUnion<
  [z.ZodMiniOptional<T>, z.ZodMiniLiteral<"">]
>;

/**
 * `schema`, or no value, or "": a form's optional text, which an untouched
 * input holds as "". The `zod/mini` spelling of the chained API's
 * `schema.optional().or(z.literal(""))`, judging exactly as it did.
 */
export function optionalOrEmpty<T extends z.ZodMiniType>(
  schema: T
): OptionalOrEmpty<T> {
  return z.union([z.optional(schema), z.literal("")]);
}
