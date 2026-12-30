/**
 * The changes not yet in a migration, by entity: what the development server names. Every line is
 * the one `migrate:check` prints for the change, written by the same function
 * (`pendingChangeLines`'s line writers), so the block can never say less than `migrate:check` or
 * say a change in other words. The lines are only grouped: a table change and a file beside the
 * main migration under the entity whose table it touches, a settings change under its entity, and
 * the app's and the plugins' permissions under one heading.
 *
 * A table no declared entity owns (one removed with its entity, an extension table) is grouped
 * under its own name: the newest snapshot records no entity's table name, so a removed entity's
 * settings line and its table's drop sit under two headings. Pure.
 *
 * @module domains/schema/pending/entity-changes
 */
import type { UnwrittenChanges } from "../migrate/unwritten-changes";
import { entityLabel } from "../migrate-create/entity-settings";
import { operationTableName } from "../migrate-create/generate";

import {
  besideLine,
  permissionsLine,
  settingsLine,
  tableLine,
} from "./pending-changes";

/** One entity, a table no entity declares, or the permissions, with the lines that change it. */
export interface EntityChanges {
  /** The entity as every report names it (`entityLabel`), `table <name>`, or `permissions`. */
  label: string;
  /** Each change, as `migrate:check` prints it. */
  lines: string[];
}

/** The heading the app's and the plugins' permission changes are grouped under. */
export const PERMISSIONS_LABEL = "permissions";

/**
 * The changes not yet in a migration, grouped by entity, each group where its first change falls
 * in `migrate:check`'s order, and each line once.
 */
export function entityChangesOf(
  changes: Pick<
    UnwrittenChanges,
    | "tables"
    | "beside"
    | "settings"
    | "permissions"
    | "perLanguageMoves"
    | "owners"
  >
): EntityChanges[] {
  const groups = new Map<string, string[]>();
  const add = (label: string, line: string): void => {
    const lines = groups.get(label) ?? [];
    if (!lines.includes(line)) lines.push(line);
    groups.set(label, lines);
  };
  const ownerOf = (table: string): string => {
    const owner = changes.owners?.get(table);
    return owner === undefined
      ? `table ${table}`
      : entityLabel(owner.kind, owner.slug);
  };
  for (const op of changes.tables) {
    add(
      ownerOf(operationTableName(op)),
      tableLine(op, changes.perLanguageMoves)
    );
  }
  for (const file of changes.beside) {
    add(ownerOf(file.table), besideLine(file));
  }
  for (const change of changes.settings) {
    add(entityLabel(change.kind, change.slug), settingsLine(change));
  }
  for (const change of changes.permissions) {
    add(PERMISSIONS_LABEL, permissionsLine(change));
  }
  return [...groups].map(([label, lines]) => ({ label, lines }));
}
