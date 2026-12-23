/**
 * What the component delete says, in one place, so the dialog, the routes and
 * the guards word each refusal alike.
 *
 * @module component-delete/words
 */
import type { LeftDocumentReason } from "./contract";

/** Why a document stops the delete, in words an author can act on. */
export function leftWords(reason: LeftDocumentReason): string {
  switch (reason) {
    case "unreadable":
      return "It couldn't be read to the end, so whether it uses the component can't be told.";
    case "site-default":
      return "The site uses the component as its default header or footer. Choose another default header or footer for the site first.";
  }
}

/** The envelope's message for each answer. */
export const MESSAGES = {
  none: "Nothing uses this component, so it can be deleted.",
  used: "This component is used, so it can't be deleted. Remove it from the pages that use it first.",
  refused: "This component can't be deleted yet.",
  preflight:
    "Checking every document once more before the component is deleted.",
  done: "The component was deleted.",
  idle: "This component isn't being deleted.",
  counting: "Still checking where this component is used…",
} as const;

/** A second person starting a delete somebody else is running. */
export const SOMEONE_ELSE_IS_DELETING =
  "Someone else is deleting this component. Try again once they have finished.";

/** Any delete of a component except the delete action's own last step. */
export const DELETE_THROUGH_THE_ACTION =
  "Components are deleted with Delete component, which first checks that nothing uses them. Use it instead.";

/** A delete of a component inside a batch or another transaction. */
export const NOT_IN_A_BATCH =
  "Components can't be deleted as part of a batch. Delete each one with Delete component.";

/**
 * Unpublishing a component documents place, naming the ones the person may
 * read and counting the rest.
 */
export function unpublishRefusal(found: {
  readonly titles: readonly string[];
  readonly others: number;
  /** Whether the documents found are all there are. */
  readonly whole: boolean;
}): string {
  if (found.titles.length + found.others === 0) {
    return "This component can't be unpublished yet: whether any page uses it couldn't be confirmed. Try again later.";
  }
  return `This component can't be unpublished because ${usedBy(found)}. They would show a gap where it was. Remove it from them first.`;
}

/**
 * A component's own delete, made other than with Delete component, of one
 * documents use: the ones the person may read named, the rest counted.
 */
export function deleteRefusal(found: {
  readonly titles: readonly string[];
  readonly others: number;
  /** Whether the documents found are all there are. */
  readonly whole: boolean;
}): string {
  return `This component can't be deleted because ${usedBy(found)}. Remove it from them first.`;
}

/** "2 documents use it: "Home" and 1 other", or "at least …" when partial. */
function usedBy(found: {
  readonly titles: readonly string[];
  readonly others: number;
  readonly whole: boolean;
}): string {
  const total = found.titles.length + found.others;
  const listed = found.titles.map(title => `"${title}"`);
  if (found.others > 0) {
    listed.push(
      `${String(found.others)} ${found.others === 1 ? "other" : "others"}`
    );
  }
  const count = `${found.whole ? "" : "at least "}${String(total)} ${
    total === 1 ? "document uses" : "documents use"
  } it`;
  return `${count}: ${joined(listed)}`;
}

/** "a", "a and b", "a, b and c". */
function joined(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1] ?? ""}`;
}
