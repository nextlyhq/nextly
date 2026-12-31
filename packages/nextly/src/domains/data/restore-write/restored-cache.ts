/**
 * The cached reads a restore of an entry makes stale, as a save of what it
 * wrote would name them.
 *
 * A restore writes every language of an entry at once, and over an entry the
 * collection holds it may change its slug and drop languages, so the reads
 * cached for each language it writes or held, and under each slug the entry
 * has or had, are named, with the collection's own tag. Built by the same
 * builder a save uses, so the collection's `revalidate` setting (its extra
 * tags, or its opting out) is read as a save reads it.
 *
 * @module domains/data/restore-write/restored-cache
 */
import {
  buildEntryRevalidationIntent,
  readStringField,
} from "../../../revalidation/intent-builders";
import type {
  RevalidateConfig,
  RevalidationIntent,
} from "../../../revalidation/types";

import type { RestoredDocument } from "./restored-documents";

/**
 * The intent naming every cached read of the entry the restore made stale;
 * undefined where the collection opts out of revalidation.
 */
export function restoredEntryIntent(args: {
  collection: string;
  /** The collection's `revalidate` setting. */
  revalidate: RevalidateConfig | undefined;
  id: string;
  documents: readonly RestoredDocument[];
  /** The entry as the collection held it in each restored language; null for one new to it. */
  previous: ReadonlyMap<string | null, Record<string, unknown>> | null;
  /** Every language the collection held the entry in, those the restore drops included. */
  heldLanguages: readonly string[];
}): RevalidationIntent | undefined {
  const held = [...(args.previous?.values() ?? [])];
  const slugs = [
    ...args.documents.map(document => readStringField(document.values, "slug")),
    ...held.map(document => readStringField(document, "slug")),
  ].filter((slug): slug is string => slug !== undefined);
  const locales = new Set([
    ...args.documents.map(document => document.locale),
    ...args.heldLanguages,
  ]);
  const tags = [...locales].flatMap(
    locale =>
      buildEntryRevalidationIntent(args.collection, args.revalidate, {
        id: args.id,
        ...(locale === null ? {} : { locale }),
        localizedSlugs: [...new Set(slugs)],
      })?.tags ?? []
  );
  return tags.length === 0 ? undefined : { tags: [...new Set(tags)] };
}
