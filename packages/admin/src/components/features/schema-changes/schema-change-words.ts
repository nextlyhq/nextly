/**
 * What a schema-change row says, in plain words: what changed and in which
 * collection, Single or field group, which way the change came and who made
 * it, and whether it worked. The page draws these and adds when; nothing
 * else on the page words a change, so the list and its tests read one place.
 *
 * A row never shows the journal's own terms: no durations, no "apply", no
 * "global" scope. A change no one entity owns is the schema's.
 *
 * @module components/features/schema-changes/schema-change-words
 */

import type { JournalRow } from "@admin/services/journalApi";

/** The names people see for a collection or Single, by slug, where known. */
export interface EntityNames {
  collection: (slug: string) => string | undefined;
  single: (slug: string) => string | undefined;
}

/** How a change ended, as the row's mark shows it. */
export type SchemaChangeState =
  | "done"
  | "failed"
  | "running"
  | "interrupted"
  | "undone";

export interface SchemaChangeWords {
  /** What happened, to what: "Posts collection changed". */
  title: string;
  /** Which way it came, and who made it: "By Sara in the Schema Builder". */
  how: string;
  state: SchemaChangeState;
  /** Why a failed change failed: the first line of its error. */
  problem?: string;
}

/**
 * What a change was to, as a reader names it: "Posts collection", "Home page
 * Single", "seo field group"; null for the whole schema. An entity since
 * deleted, or not yet loaded, is named by its slug.
 */
function changedThing(row: JournalRow, names: EntityNames): string | null {
  const scope = row.scope;
  if (scope === null) return null;
  switch (scope.kind) {
    case "collection":
      return `${names.collection(scope.slug) ?? scope.slug} collection`;
    case "single":
      return `${names.single(scope.slug) ?? scope.slug} Single`;
    case "component":
      return `${scope.slug} field group`;
    default:
      // A whole-schema push, or Nextly's own tables: no one entity's.
      return null;
  }
}

/** The row's headline, for how it ended. */
function titleOf(thing: string | null, state: SchemaChangeState): string {
  switch (state) {
    case "done":
      return thing ? `${thing} changed` : "Schema changed";
    case "failed":
      return thing
        ? `Couldn't change the ${thing}`
        : "Couldn't change the schema";
    case "running":
      return thing ? `Changing the ${thing}…` : "Changing the schema…";
    case "interrupted":
      return thing
        ? `Change to the ${thing} was interrupted`
        : "Schema change was interrupted";
    case "undone":
      return thing ? `Change to the ${thing} undone` : "Schema change undone";
  }
}

/**
 * Who a person is, as far as the read of users could tell: their name, "a
 * user" where they set none, "a deleted user" where no one has that id, and
 * "someone" where the read failed, which claims nothing about them.
 */
function personOf(by: NonNullable<JournalRow["appliedBy"]>): string {
  if (by.standing === "unknown") return "someone";
  if (by.standing === "deleted") return "a deleted user";
  return by.name ?? "a user";
}

/** Which way a change came, and who made it where a person did. */
function howOf(row: JournalRow): string {
  if (row.event === "dev_push") return "From code";
  if (row.event === "db_sync") return "By db:sync";
  const by = row.appliedBy;
  if (by === null) return "In the Schema Builder";
  if (by.kind === "apiKey") {
    // A key whose maker the read missed is still a key.
    return by.standing === "unknown"
      ? "By an API key"
      : `By ${personOf(by)}'s API key`;
  }
  return `By ${personOf(by)} in the Schema Builder`;
}

const STATE_OF: Record<JournalRow["status"], SchemaChangeState> = {
  success: "done",
  failed: "failed",
  in_progress: "running",
  interrupted: "interrupted",
  aborted: "undone",
};

/** The first line of an error, which says what went wrong; the rest is where. */
function problemOf(message: string | null): string {
  const first = message?.split("\n")[0]?.trim();
  return first ? first : "No reason was recorded.";
}

export function schemaChangeWords(
  row: JournalRow,
  names: EntityNames
): SchemaChangeWords {
  const state = STATE_OF[row.status];
  const words: SchemaChangeWords = {
    title: titleOf(changedThing(row, names), state),
    how: howOf(row),
    state,
  };
  if (state === "failed") words.problem = problemOf(row.errorMessage);
  return words;
}
