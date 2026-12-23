/**
 * What Nextly would do to one coding tool's project file, worked out from the file's text alone:
 * write it (created, or edited with only Nextly's own entries changed), leave it as it is, or
 * leave it alone because Nextly can't read it safely. Nothing here touches the disk: the command
 * shows every edit before it writes any.
 *
 * @module cli/agents/mcp-files/file-edit
 * @experimental
 */

/** One change to Nextly's own entries in a file, as the plan shows it. */
export interface EntryChange {
  readonly action: "add" | "update" | "remove";
  /** What changes, as a person reads it: an entry, a rule, a server. */
  readonly what: string;
}

/** What would become of one file. */
export type FileEdit =
  | {
      readonly kind: "write";
      /** The file's whole new text. */
      readonly text: string;
      /** Whether the file is new. */
      readonly created: boolean;
      readonly changes: readonly EntryChange[];
    }
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "unreadable";
      /** Why Nextly leaves it alone, after "Nextly can't edit <file>: ". */
      readonly reason: string;
    };

/** The edit for a file whose new value is `next`: unchanged when there is nothing to change. */
export function writeOrKeep(
  text: string,
  created: boolean,
  changes: readonly EntryChange[]
): FileEdit {
  return changes.length === 0
    ? { kind: "unchanged" }
    : { kind: "write", text, created, changes };
}
