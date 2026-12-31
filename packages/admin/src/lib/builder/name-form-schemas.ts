/**
 * The name forms of the Builder's edit pages: what a collection, a Single or
 * a field group is called, checked before the page saves it.
 *
 * Written with `zod/mini`, as every admin schema is, so no route ships zod's
 * chained API. A Single and a field group ask the same question of their name,
 * so they share one schema.
 *
 * @module lib/builder/name-form-schemas
 */

import { z } from "@admin/lib/forms/form-zod";

/** A collection's names: the singular required, both trimmed and bounded. */
export const collectionNameFormSchema: z.ZodMiniObject<{
  singularName: z.ZodMiniString<string>;
  pluralName: z.ZodMiniOptional<z.ZodMiniString<string>>;
}> = z.object({
  singularName: z
    .string()
    .check(
      z.trim(),
      z.minLength(1, "Name is required"),
      z.maxLength(255, "Name is too long")
    ),
  pluralName: z.optional(
    z.string().check(z.trim(), z.maxLength(255, "Plural name is too long"))
  ),
});

/** A Single's or a field group's name: required and bounded, as typed. */
export const singularNameFormSchema: z.ZodMiniObject<{
  singularName: z.ZodMiniString<string>;
}> = z.object({
  singularName: z
    .string()
    .check(
      z.minLength(1, "Name is required"),
      z.maxLength(255, "Name is too long")
    ),
});
