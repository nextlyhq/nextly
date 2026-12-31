/**
 * The parts read a page at a time from tables of a known shape: each
 * document's version history, and each plugin's own tables through its
 * archive hook.
 *
 * @module domains/data/archive/site/history-and-plugins
 */
import type { JsonValue } from "../../../../direct-api/types/jobs";
import {
  exportPluginRows,
  type PluginContextOf,
} from "../../../../plugins/archive/calls";
import type { PluginArchives } from "../../../../plugins/archive/collect";
import type { OutgoingFilter } from "../../secrets/outgoing-filter";
import { pluginPartPath, versionsPartPath } from "../format";
import type { PartWriter } from "../part-writer";

import {
  instantOf,
  jsonOf,
  keptRows,
  type ArchiveDb,
  type Row,
} from "./core-rows";
import { labelledLine } from "./document-labels";
import type { SnapshotRedaction } from "./documents";

/** How many rows one read asks for. */
const PAGE = 200;

/** The table versions are kept in. */
const VERSIONS_TABLE = "nextly_versions";

/** A version's row, by column name, as its line carries it. */
function versionLine(row: Row): Row & {
  snapshot: unknown;
  locale: string | null;
} {
  return {
    entryId: row.entry_id,
    versionNo: row.version_no,
    status: row.status,
    locale: typeof row.locale === "string" ? row.locale : null,
    snapshot: jsonOf(row.snapshot),
    label: row.label ?? null,
    sourceVersionNo: row.source_version_no ?? null,
    createdBy: row.created_by ?? null,
    createdAt: instantOf(row.created_at),
    updatedAt: instantOf(row.updated_at),
    fieldSources: row.field_sources ?? null,
    changedLocales: row.changed_locales ?? null,
    sharedChanged: row.shared_changed ?? null,
  };
}

/**
 * Write the version history of one collection or Single: every durable
 * version, oldest id first. Autosaves are each person's own recovery points
 * and working drafts go with their document, so neither is here.
 */
export async function writeVersionParts(args: {
  readonly db: ArchiveDb;
  readonly dialect: string;
  readonly filter: OutgoingFilter;
  readonly writer: PartWriter;
  readonly scopeKind: "collection" | "single";
  readonly slug: string;
  /** What a reader who is not trusted may not read, taken out of each snapshot. */
  readonly redact?: SnapshotRedaction;
  /** The documents whose history goes; every one when absent. */
  readonly entries?: ReadonlySet<string>;
}): Promise<void> {
  const lines = args.writer.lines({
    description: { kind: "versions", scope: args.scopeKind, of: args.slug },
    pathOf: n => versionsPartPath(args.scopeKind, args.slug, n),
  });
  for await (const { kept } of keptRows({
    ...args,
    table: VERSIONS_TABLE,
    where: {
      and: [
        { column: "scopeKind", op: "=", value: args.scopeKind },
        { column: "scopeSlug", op: "=", value: args.slug },
        { column: "versionNo", op: "IS NOT NULL" },
        { column: "isAutosave", op: "=", value: false },
      ],
    },
    pageSize: PAGE,
  })) {
    if (
      args.entries !== undefined &&
      !args.entries.has(String(kept.entry_id))
    ) {
      continue;
    }
    // What the reader may read is judged first, on the snapshot as stored:
    // a field rule may read a sibling the labels would take out. Then the
    // version is labelled as its document is, by the one labelling the
    // entries go through: none of a document the labels keep home, and of
    // the rest only the values they let leave.
    const stored = versionLine(kept);
    const goes = args.redact
      ? await args.redact(
          { ...stored, entryId: String(kept.entry_id) },
          args.scopeKind,
          args.slug
        )
      : true;
    if (!goes) continue;
    const line = labelledLine(
      args.filter,
      { kind: args.scopeKind, slug: args.slug },
      stored
    );
    if (line !== null) await lines.add(line);
  }
  await lines.end();
}

/**
 * Write each plugin's own tables through its archive hook, a page at a time,
 * through the outgoing filter the whole archive uses. A table's rows are the
 * columns its plugin labelled to leave, by column name.
 */
export async function writePluginParts(args: {
  readonly archives: PluginArchives;
  readonly contextOf: PluginContextOf;
  readonly filter: OutgoingFilter;
  readonly writer: PartWriter;
}): Promise<void> {
  for (const archive of args.archives.plugins) {
    for (const table of archive.tables) {
      const lines = args.writer.lines({
        description: {
          kind: "plugin",
          plugin: archive.plugin,
          table: table.table,
        },
        pathOf: n => pluginPartPath(archive.plugin, table.table, n),
      });
      let cursor: JsonValue | null = null;
      do {
        const page = await exportPluginRows({
          archive,
          table,
          page: { cursor, limit: PAGE },
          contextOf: args.contextOf,
          filter: args.filter,
        });
        for (const row of page.rows) await lines.add(jsonOf(row));
        cursor = page.cursor;
      } while (cursor !== null);
      await lines.end();
    }
  }
}
