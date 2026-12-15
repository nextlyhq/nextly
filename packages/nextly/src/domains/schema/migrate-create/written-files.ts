/**
 * What `migrate:create` reports once it has written its files: every file, and under each
 * migration the entities it captures with what changed in each. Each change is said in the words
 * every report of pending changes uses (`pending-changes.ts`), so `migrate:check`, the
 * development server and this report name one change alike.
 *
 * A migration's statements are more than the table changes it was planned from: no snapshot
 * records a translations table or a many-to-many table, so their drops are no table change. So
 * what a file deletes is listed from the statements it holds, as `nextly migrate` judges them
 * (`judgedDeletions`): whatever wrote a drop, the file cannot hold it and the report not name it.
 *
 * A change is an entity's when it changes a table the entity owns: its own, its translations table
 * or one of its many-to-many tables, by name as its fields give them (`entityOwners`). A prefix
 * match names unrelated entities, `dc_posts` for a change to `dc_posts_archive`. A change to a
 * table no entity owns is listed under `other tables`, a statement that may delete data in a table
 * the judge cannot name under `other statements`, and the permissions, which are an app's or a
 * plugin's, under `permissions`.
 *
 * @module domains/schema/migrate-create/written-files
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { LocalizationMigrationKind } from "../../i18n/migration/migration-intent";
import type { I18nTransitionKind } from "../../i18n/migration/transition-state";
import type { PerLanguageMove } from "../../i18n/per-language-move-guidance";
import type { Deletion } from "../migrate/data-loss-consent";
import type { CoveredEntity } from "../migrate/entity-coverage";
import {
  besideLine,
  type BesideFile,
  deletionLine,
  permissionsLine,
  settingsLine,
  tableLine,
  valueMoveLine,
} from "../pending/pending-changes";
import type { Operation } from "../pipeline/diff/types";

import type { PermissionChange } from "./declared-permissions";
import type { EntitySettingsChange } from "./entity-settings";
import { offlineEntityOwners } from "./planned-deletions";

/** A migration's changes of one entity, or of no one entity. */
export interface CapturedGroup {
  /**
   * `posts (collection)`, `home (single)`, `seo (field group)`, `other tables`, `other statements`
   * or `permissions`.
   */
  heading: string;
  /** Each change, as `pendingChangeLines` says it. */
  lines: string[];
}

/** A file `migrate:create` wrote, or on a dry run would write. */
export interface WrittenFile {
  path: string;
  /** What a migration captures; empty for a snapshot, which records a result, not a change. */
  captures: CapturedGroup[];
}

/**
 * What each kind of file beside the main migration does, as the pending changes name it
 * (`pendingChangesOf`). Keyed by every kind, so a new kind cannot be written without its words.
 */
const BESIDE_KIND: Record<LocalizationMigrationKind, BesideFile["kind"]> = {
  enable: "translations table",
  "create-only": "translations table",
  disable: "translations table",
  adds: "translations table",
  archive: "fields leaving translation",
  shared: "fields leaving translation",
  joins: "fields joining translation",
  unique: "per-language unique indexes",
  retypes: "translations column types",
};

const OTHER_TABLES = "other tables";
const OTHER_STATEMENTS = "other statements";
const PERMISSIONS = "permissions";

/** `posts (collection)`: an entity by its slug and kind. */
function headingOf(kind: I18nTransitionKind, slug: string): string {
  return `${slug} (${kind === "fieldGroup" ? "field group" : kind})`;
}

/** A table, or one of its columns, as one key. */
const placeKey = (table: string, column?: string) =>
  JSON.stringify(column === undefined ? [table] : [table, column]);

/**
 * What `operations` already say goes: each table and column they drop, and each column whose type
 * they change, which a deletion of the values that do not convert is part of.
 */
function deletionsNamedBy(operations: readonly Operation[]): Set<string> {
  return new Set(
    operations.flatMap(op => {
      switch (op.type) {
        case "drop_table":
          return [placeKey(op.tableName)];
        case "drop_column":
        case "change_column_type":
          return [placeKey(op.tableName, op.columnName)];
        default:
          return [];
      }
    })
  );
}

/** The key of what `deletion` deletes, where it is a table or a column an operation could name. */
function keyOfDeletion(deletion: Deletion): string | undefined {
  switch (deletion.kind) {
    case "table":
      return placeKey(deletion.table);
    case "column":
      return placeKey(deletion.table, deletion.column);
    default:
      return undefined;
  }
}

/**
 * What the main migration captures: under each entity, in the order given, its table changes, the
 * values moved to a new place, what else the file deletes and its settings changes, then an
 * entity's settings named by no entity given, then the changes to tables no entity owns, then
 * the statements that may delete data they do not name, then permissions. A group with no change is left out.
 */
export function mainMigrationCaptures(input: {
  /** Every table change the file's statements make, those on a translations table included. */
  operations: readonly Operation[];
  /** The table an operation changes (`operationTableName`). */
  tableOf: (op: Operation) => string;
  /** Fields moving to their per-language table, so their column drops say so (`tableLine`). */
  moves: readonly PerLanguageMove[];
  /**
   * Each field whose values the file carries to a new place: an accepted move's, copied before its
   * column goes, and a renamed field group's rows (`valueMoveLine`). Listed under the entity whose
   * table it is, after its table changes.
   */
  valueMoves: readonly { table: string; column: string; reason: string }[];
  /**
   * Everything the file's statements delete (`judgedDeletions`). What the operations name is not
   * said twice; the rest is listed under the entity whose table it is.
   */
  deletions: readonly Deletion[];
  settings: readonly EntitySettingsChange[];
  permissions: readonly PermissionChange[];
  /**
   * Each entity a change can belong to, with every table it owns: the declared ones, then the
   * ones the migration removes.
   */
  entities: readonly CoveredEntity[];
  dialect: SupportedDialect;
}): CapturedGroup[] {
  const groups = new Map<string, CapturedGroup>();
  const groupAt = (key: string, heading: string): CapturedGroup => {
    const found = groups.get(key);
    if (found !== undefined) return found;
    const group: CapturedGroup = { heading, lines: [] };
    groups.set(key, group);
    return group;
  };
  const groupOf = (entity: { kind: I18nTransitionKind; slug: string }) =>
    groupAt(
      `entity|${entity.kind}|${entity.slug}`,
      headingOf(entity.kind, entity.slug)
    );
  // Made first, so the groups follow the order the entities are given in.
  input.entities.forEach(groupOf);
  const owners = offlineEntityOwners(input.entities, input.dialect);
  const others: string[] = [];
  const unread: string[] = [];
  const list = (table: string, line: string): void => {
    const entity = owners.mainOf(table) ?? owners.ownerOf(table);
    (entity === undefined ? others : groupOf(entity).lines).push(line);
  };
  for (const op of input.operations) {
    list(input.tableOf(op), tableLine(op, input.moves));
  }
  for (const move of input.valueMoves) list(move.table, valueMoveLine(move));
  const named = deletionsNamedBy(input.operations);
  for (const deletion of input.deletions) {
    if (deletion.kind === "unnamed") {
      unread.push(deletionLine(deletion));
      continue;
    }
    const key = keyOfDeletion(deletion);
    if (key !== undefined && named.has(key)) continue;
    list(deletion.table, deletionLine(deletion));
  }
  for (const change of input.settings) {
    groupOf(change).lines.push(settingsLine(change));
  }
  if (others.length > 0)
    groupAt(OTHER_TABLES, OTHER_TABLES).lines.push(...others);
  if (unread.length > 0)
    groupAt(OTHER_STATEMENTS, OTHER_STATEMENTS).lines.push(...unread);
  for (const change of input.permissions) {
    groupAt(PERMISSIONS, PERMISSIONS).lines.push(permissionsLine(change));
  }
  return [...groups.values()].filter(group => group.lines.length > 0);
}

/**
 * What a file beside the main migration captures, under its entity: its one change, then what its
 * statements delete. A file that changes translated columns' types drops each old column once its
 * values are converted, which its change already says.
 */
export function besideFileCaptures(file: {
  kind: LocalizationMigrationKind;
  entity: I18nTransitionKind;
  slug: string;
  /** The entity's own table, which the file's translations table belongs to. */
  table: string;
  /** Everything the file's statements delete (`judgedDeletions`). */
  deletions: readonly Deletion[];
}): CapturedGroup[] {
  return [
    {
      heading: headingOf(file.entity, file.slug),
      lines: [
        besideLine({ kind: BESIDE_KIND[file.kind], table: file.table }),
        ...file.deletions
          .filter(({ kind }) => file.kind !== "retypes" || kind !== "column")
          .map(deletionLine),
      ],
    },
  ];
}

/**
 * The report itself: how many files were written, then each by `pathOf` its path, with what it
 * captures beneath it. One message, so its lines stay together and keep their indent.
 */
export function formatWrittenFiles(
  files: readonly WrittenFile[],
  pathOf: (path: string) => string
): string {
  return [
    `Wrote ${files.length} ${files.length === 1 ? "file" : "files"}:`,
    ...files.flatMap(file => [
      `  ${pathOf(file.path)}`,
      ...file.captures.flatMap(group => [
        `    ${group.heading}`,
        ...group.lines.map(line => `      ${line}`),
      ]),
    ]),
  ].join("\n");
}
