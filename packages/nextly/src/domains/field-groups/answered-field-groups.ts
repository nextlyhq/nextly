/**
 * The field groups a save answers with.
 *
 * Their instances live in tables of their own, so the document's row, which a save written to the
 * live document answers with, holds none of them. A caller that takes the answer for the document,
 * as the admin's editor does, would show them empty, and could not tell which id a new instance
 * was given.
 *
 * They are read on the save's own transaction, in the language written, so they belong to the
 * version the answer names. They go into the answer after the hooks, which are handed what they
 * always were, and before what the caller may not read is taken out of it.
 *
 * @module domains/field-groups/answered-field-groups
 */
import {
  readComponentSubtrees,
  type ReadComponentSubtreesArgs,
} from "./read-component-subtrees";

/** A document's field groups by field name, as {@link readComponentSubtrees} reads them. */
export type AnsweredFieldGroups = Readonly<Record<string, unknown>>;

/**
 * What a save answers of its field groups, asked last in its transaction: `alreadyRead`, what the
 * save read of them itself for its history or its events, unless something may have written to
 * them since. A read that fails takes the save back with it, as one for its history does.
 */
export function answeredFieldGroups({
  alreadyRead,
  writtenSince,
  ...args
}: Omit<ReadComponentSubtreesArgs, "reason" | "exactLanguage"> & {
  alreadyRead: AnsweredFieldGroups | undefined;
  writtenSince: boolean;
}): Promise<AnsweredFieldGroups> {
  if (alreadyRead && !writtenSince) return Promise.resolve(alreadyRead);
  return readComponentSubtrees({
    ...args,
    reason: "save-answer-component-read",
  });
}

/**
 * Puts `groups` into `answer`, but for one the answer already has, such as one a hook gave it.
 * Copies: what the caller may not read is taken out of the answer in place, and the save's history
 * may hold the same objects.
 */
export function answerWithFieldGroups(
  answer: Record<string, unknown>,
  groups: AnsweredFieldGroups
): void {
  for (const [name, value] of Object.entries(groups)) {
    if (answer[name] === undefined) answer[name] = structuredClone(value);
  }
}
