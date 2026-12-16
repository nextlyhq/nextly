/**
 * The site's settings as the archive writes them, and the mark each one
 * carries.
 *
 * Every setting is marked one of two ways. `content` settings (the site's
 * name, its languages, how its emails look) move with content to another
 * site. `site` settings describe this site alone (its address, who
 * administers it): they never go to another site, and travel only in a
 * backup of this one. The mark is not a second list: it is read from each
 * table's labels (`core-labels.ts`), where a column that describes this site
 * is named `siteSpecific`, and every other settings column is content. What
 * may leave at all is still the labels' answer, through the outgoing filter,
 * so a secret is never written whatever its mark.
 *
 * Which tables are the settings part is worked out from the labels too: every
 * core table with a column labelled `settings`, apart from the ones another
 * part of the archive carries (below). A settings table added to core later
 * comes into the part by being labelled, with nothing here to change.
 *
 * Plugins' own settings (`nextly_plugin_settings`) are among them: each row a
 * plugin declared secret is labelled secret and stays home, and the rest are
 * marked content, as every setting is that its table does not name as this
 * site's.
 *
 * @module domains/data/archive/site/settings-part
 */
import { STORAGE_FORMAT } from "../../../../schemas/storage-format";
import {
  CORE_LABELS,
  labelOfColumn,
  type TableLabels,
} from "../../secrets/core-labels";
import type { OutgoingFilter } from "../../secrets/outgoing-filter";
import type { SettingsMark } from "../format";

import { keptRows, type ArchiveDb, type Row } from "./core-rows";

/**
 * Settings tables another part carries, or a later one will, and why. Each
 * still has its columns marked, so the mark answers for every setting.
 */
export const SETTINGS_CARRIED_ELSEWHERE: Readonly<Record<string, string>> = {
  dynamic_collections: "the schema part describes the collections",
  dynamic_singles: "the schema part describes the Singles",
  [STORAGE_FORMAT.registryTable]: "the schema part describes the field groups",
  roles: "roles travel with the people they are given to",
  permissions: "permissions travel with the roles that hold them",
  role_permissions: "permissions travel with the roles that hold them",
  role_inherits: "roles travel with the people they are given to",
};

/** Whether a table holds any value labelled `settings`. */
function holdsSettings(labels: TableLabels): boolean {
  return Object.values(labels.columns ?? {}).includes("settings");
}

/** Every core table holding a setting, by its name in the database. */
export function settingsTables(): string[] {
  return Object.entries(CORE_LABELS)
    .filter(([, labels]) => holdsSettings(labels))
    .map(([table]) => table)
    .sort();
}

/** The tables the settings part carries. */
export function settingsPartTables(): string[] {
  return settingsTables().filter(
    table => !Object.hasOwn(SETTINGS_CARRIED_ELSEWHERE, table)
  );
}

/**
 * The mark of one setting: `site` where its table names the column as
 * describing this site, else `content`. `undefined` for a column that is not
 * a setting.
 */
export function settingsMarkOf(
  table: string,
  column: string
): SettingsMark | undefined {
  const labels = Object.hasOwn(CORE_LABELS, table)
    ? CORE_LABELS[table]
    : undefined;
  if (labels === undefined || labelOfColumn(labels, column) !== "settings") {
    return undefined;
  }
  return labels.siteSpecific?.includes(column) === true ? "site" : "content";
}

/** How many settings rows one read asks for. */
const PAGE = 500;

/**
 * The settings part of one mark: every settings table's rows, each with the
 * columns the outgoing filter lets go that carry this mark. A column that is
 * not a setting (an id, a date) goes with the row when the row has a setting
 * of the mark, so the row can be matched on the other side.
 */
export async function settingsPart(args: {
  readonly db: ArchiveDb;
  readonly dialect: string;
  readonly filter: OutgoingFilter;
  readonly mark: SettingsMark;
}): Promise<{ tables: Record<string, Row[]> }> {
  const tables: Record<string, Row[]> = {};
  for (const table of settingsPartTables()) {
    const rows: Row[] = [];
    for await (const { kept } of keptRows({ ...args, table, pageSize: PAGE })) {
      const marked = withMark(table, kept, args.mark);
      if (marked !== null) rows.push(marked);
    }
    if (rows.length > 0) tables[table] = rows;
  }
  return { tables };
}

/**
 * The row with the settings of `mark` and the columns that are not settings,
 * or `null` when it holds no setting of that mark.
 */
function withMark(table: string, row: Row, mark: SettingsMark): Row | null {
  const out: Row = {};
  let any = false;
  for (const [column, value] of Object.entries(row)) {
    const each = settingsMarkOf(table, column);
    if (each === undefined) {
      out[column] = value;
    } else if (each === mark) {
      out[column] = value;
      any = true;
    }
  }
  return any ? out : null;
}
