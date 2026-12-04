/**
 * What `migrate:create` reports once it has written its files: every file, and under each
 * migration the entities it captures with what changed in each. Each change is said in the words
 * every report of pending changes uses (`pending-changes.ts`), so `migrate:check`, the
 * development server and this report name one change alike.
 *
 * A table change is an entity's when the entity's own table is the one it changes, matched on the
 * exact name as the migration's header names it (`generateMigration`, step 8): a prefix match
 * names unrelated entities, `dc_posts` for a change to `dc_posts_archive`. A table change no
 * entity's own table explains is listed under `other tables`, and the permissions, which are an
 * app's or a plugin's, under `permissions`.
 *
 * @module domains/schema/migrate-create/written-files
 */
import type { LocalizationMigrationKind } from "../../i18n/migration/migration-intent";
import type { I18nTransitionKind } from "../../i18n/migration/transition-state";
import type { PerLanguageMove } from "../../i18n/per-language-move-guidance";
import {
  besideLine,
  type BesideFile,
  permissionsLine,
  settingsLine,
  tableLine,
  valueMoveLine,
} from "../pending/pending-changes";
import type { Operation } from "../pipeline/diff/types";

import type { PermissionChange } from "./declared-permissions";
import type { EntitySettingsChange } from "./entity-settings";

/** A migration's changes of one entity, or of no one entity. */
export interface CapturedGroup {
  /** `posts (collection)`, `home (single)`, `seo (field group)`, `other tables` or `permissions`. */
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

/** An entity the run declares, by the table that is its own. */
export interface DeclaredEntity {
  kind: I18nTransitionKind;
  slug: string;
  tableName: string;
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
const PERMISSIONS = "permissions";

/** `posts (collection)`: an entity by its slug and kind. */
function headingOf(kind: I18nTransitionKind, slug: string): string {
  return `${slug} (${kind === "fieldGroup" ? "field group" : kind})`;
}

/**
 * What the main migration captures: each declared entity's table changes, the values its accepted
 * moves copy and its settings changes under it, in the order the run declares them, then an
 * entity's settings named by no declared entity (one the config removed), then the changes no
 * entity's own table explains, then permissions. A group with no change is left out.
 */
export function mainMigrationCaptures(input: {
  operations: readonly Operation[];
  /** The table an operation changes (`operationTableName`). */
  tableOf: (op: Operation) => string;
  /** Fields moving to their per-language table, so their column drops say so (`tableLine`). */
  moves: readonly PerLanguageMove[];
  /**
   * Each column whose values an accepted move copies to the field's new place before it goes
   * (`valueMoveLine`), listed under the entity whose table it is, after its table changes.
   */
  valueMoves: readonly { table: string; column: string; reason: string }[];
  settings: readonly EntitySettingsChange[];
  permissions: readonly PermissionChange[];
  entities: readonly DeclaredEntity[];
}): CapturedGroup[] {
  const groups = new Map<string, CapturedGroup>();
  const groupOf = (key: string, heading: string): CapturedGroup => {
    const found = groups.get(key);
    if (found !== undefined) return found;
    const group: CapturedGroup = { heading, lines: [] };
    groups.set(key, group);
    return group;
  };
  const entityKey = (kind: I18nTransitionKind, slug: string) =>
    `entity|${kind}|${slug}`;
  // Declared first, so the groups follow the run's order of entities.
  for (const entity of input.entities) {
    groupOf(
      entityKey(entity.kind, entity.slug),
      headingOf(entity.kind, entity.slug)
    );
  }
  const byTable = new Map(
    input.entities.map(entity => [entity.tableName, entity] as const)
  );
  const others: string[] = [];
  for (const op of input.operations) {
    const line = tableLine(op, input.moves);
    const entity = byTable.get(input.tableOf(op));
    if (entity === undefined) others.push(line);
    else
      groupOf(
        entityKey(entity.kind, entity.slug),
        headingOf(entity.kind, entity.slug)
      ).lines.push(line);
  }
  for (const move of input.valueMoves) {
    const entity = byTable.get(move.table);
    if (entity === undefined) others.push(valueMoveLine(move));
    else
      groupOf(
        entityKey(entity.kind, entity.slug),
        headingOf(entity.kind, entity.slug)
      ).lines.push(valueMoveLine(move));
  }
  for (const change of input.settings) {
    groupOf(
      entityKey(change.kind, change.slug),
      headingOf(change.kind, change.slug)
    ).lines.push(settingsLine(change));
  }
  if (others.length > 0)
    groupOf(OTHER_TABLES, OTHER_TABLES).lines.push(...others);
  for (const change of input.permissions) {
    groupOf(PERMISSIONS, PERMISSIONS).lines.push(permissionsLine(change));
  }
  return [...groups.values()].filter(group => group.lines.length > 0);
}

/** What a file beside the main migration captures: its one change, under its entity. */
export function besideFileCaptures(file: {
  kind: LocalizationMigrationKind;
  entity: I18nTransitionKind;
  slug: string;
  /** The entity's own table, which the file's translations table belongs to. */
  table: string;
}): CapturedGroup[] {
  return [
    {
      heading: headingOf(file.entity, file.slug),
      lines: [besideLine({ kind: BESIDE_KIND[file.kind], table: file.table })],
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
