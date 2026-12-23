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

/**
 * What Nextly owns in one file: for each list or table it writes to (`mcpServers`,
 * `permissions.allow`, …), the entries it wrote there. A later run changes only these: an entry
 * the person wrote, even one that looks like Nextly's, is never Nextly's to change or remove.
 */
export type Owned = Readonly<Record<string, readonly string[]>>;

/** An edit, and what Nextly owns in the file once it is made. */
export interface OwnedEdit {
  readonly edit: FileEdit;
  readonly owned: Owned;
}

/**
 * How a run treats a file's entries Nextly didn't write. `setup`, which the person approves entry
 * by entry, may take over Nextly's own server where the person wrote one; `refresh` changes only
 * what is on the record.
 */
export type EditMode = "setup" | "refresh";

/** `owned` without its empty lists. */
export function compactOwned(owned: Record<string, readonly string[]>): Owned {
  return Object.fromEntries(
    Object.entries(owned).filter(([, entries]) => entries.length > 0)
  );
}

/** The edit for a file whose new text is `text`: unchanged when there is nothing to change. */
export function writeOrKeep(
  text: string,
  created: boolean,
  changes: readonly EntryChange[]
): FileEdit {
  return changes.length === 0
    ? { kind: "unchanged" }
    : { kind: "write", text, created, changes };
}
