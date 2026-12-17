/**
 * What a copy from one site to another carries, and what the site it goes
 * into keeps of its own.
 *
 * A copy is an export. The source writes it through the one outgoing filter
 * with the export profile (`createOutgoingFilter`, `labels.ts`), so a value
 * goes only when its label lets it go to another site. Everything else stays
 * where it is:
 *
 * - credentials and secrets: API keys, sign-ins and their tokens, email
 *   providers, webhooks, a plugin's settings it declared secret;
 * - the site's working state: its stamp and site ID, jobs, deliveries, logs;
 * - every setting its table names as describing this site
 *   (`siteSpecific` in `core-labels.ts`): its address, who may do what on it
 *   (roles, permissions and who holds them), which of its email providers a
 *   template sends through;
 * - people, unless the copy includes them;
 * - anything a plugin left unlabelled.
 *
 * Content (collections, Singles, their languages and history), media and the
 * settings that move with content (the site's name, logo, languages, how its
 * emails look) go.
 *
 * The site the copy goes into keeps all of the rest as it is. It applies only
 * what the same filter would have let leave, because the file it reads is
 * outside input: a damaged file, one edited by hand, or one from a release
 * that marked a setting differently must not overwrite what the target owns.
 * So an import asks `contentSettingsToApply` which content settings it may
 * write, and writes them over the target's rows column by column, never as
 * whole rows: a column the answer leaves out keeps the target's own value.
 *
 * @module domains/environments/moves/scope
 * @experimental
 */

import { comparesIdsWithoutCase } from "../../../database/rows-by-requested-id";
import { getCoreSchema } from "../../../schemas/core-schema";
import { PLUGIN_SETTINGS_TABLE } from "../../../schemas/plugin-settings/table-name";
import { settingsPartTables } from "../../data/archive/site/settings-part";
import type { OutgoingProfile } from "../../data/secrets/labels";
import {
  createOutgoingFilter,
  type OutgoingFilterOptions,
  type OutgoingRow,
} from "../../data/secrets/outgoing-filter";
import { topLevelKeyHoldsSecret } from "../../plugins/secret-paths";

/** Rows by table, keyed by column name, as an archive's settings part holds them. */
export type SettingsTables = Readonly<Record<string, readonly OutgoingRow[]>>;

/** What a site applying a copy's content settings reads them by. */
export interface ContentSettingsOptions
  extends Omit<OutgoingFilterOptions, "profile"> {
  /**
   * Each plugin this site runs, by name, with the settings paths it declares
   * secret here (`capabilities.secrets`). A setting this site holds secret
   * stays as this site has it, whatever the archive says of it: a file from
   * an older release of the plugin, or one edited by hand, may mark it plain.
   * Required, so a caller cannot leave this site's secrets unguarded by
   * leaving it out.
   */
  readonly secretSettings: Readonly<Record<string, readonly string[]>>;
}

/**
 * Whether this site holds a plugin's settings row secret: by the paths its
 * plugin declares here, read by the rule its settings are stored by, and
 * with the plugin and key compared as this site's database compares them. A
 * database that compares without case stores `APIKEY` over `apiKey`, so on
 * one the row is held when it differs from a secret only in case.
 */
function heldSecretHere(
  row: Readonly<Record<string, unknown>>,
  secretSettings: ContentSettingsOptions["secretSettings"],
  foldsCase: boolean
): boolean {
  const { owner, key } = row;
  if (typeof owner !== "string" || typeof key !== "string") return true;
  const fold = (name: string) => (foldsCase ? name.toLowerCase() : name);
  return Object.entries(secretSettings).some(
    ([plugin, paths]) =>
      fold(plugin) === fold(owner) &&
      topLevelKeyHoldsSecret(fold(key), paths.map(fold))
  );
}

/**
 * The profile a copy between sites writes its archive with, and an import
 * reads it back under: an export, with people only when the copy includes
 * them.
 *
 * @experimental
 */
export function copyProfile(includePeople: boolean): OutgoingProfile {
  return { kind: "export", includePersonal: includePeople };
}

/**
 * The column names one settings table has on this site's database, or
 * `undefined` for a table it does not have. A column the archive holds that
 * the site's table lacks (one a later release added) is left out rather than
 * handed to the filter, which refuses a row keyed by anything else.
 */
function columnsOf(
  snapshot: ReturnType<typeof getCoreSchema>,
  table: string
): ReadonlySet<string> | undefined {
  const found = snapshot.tables.find(each => each.name === table);
  return found === undefined
    ? undefined
    : new Set(found.columns.map(column => column.name));
}

/**
 * The content settings from a copy's archive that this site may write, by
 * table: only the settings part's own tables, and in each row only the
 * columns the outgoing filter lets go to another site, read for this site's
 * database with the plugins' labels it runs.
 *
 * What is left out stays as the site has it: a table outside the settings
 * part (an email provider, a webhook, the site's own markers), a setting of
 * this site alone, a secret (one the file marks, and a plugin's setting this
 * site's own plugin declares secret), a person's value, a column the site's
 * table lacks. Settings carry no people, so the answer is the same whether the copy
 * includes them or not. Values come back as the archive holds them, JSON, for
 * the import to convert for its database as it does every value it writes.
 *
 * @experimental
 */
export function contentSettingsToApply(
  tables: SettingsTables,
  options: ContentSettingsOptions
): Record<string, Record<string, unknown>[]> {
  const { secretSettings, ...filterOptions } = options;
  const filter = createOutgoingFilter({
    ...filterOptions,
    profile: copyProfile(false),
  });
  const snapshot = getCoreSchema(options.dialect, {
    fieldGroupRegistryTable: options.fieldGroupRegistryTable,
  });
  const settingsTables = new Set(settingsPartTables());
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const [table, rows] of Object.entries(tables)) {
    // Only a table the settings part carries: another table's rows in a
    // settings part are not settings, whatever the file says.
    if (!settingsTables.has(table)) continue;
    const known = columnsOf(snapshot, table);
    if (known === undefined) continue;
    const kept = rows.flatMap(row => {
      const own = Object.fromEntries(
        Object.entries(row).filter(([column]) => known.has(column))
      );
      const passed = filter.row(table, own);
      if (passed === null) return [];
      // A plugin's setting this site holds secret is never written over,
      // whatever the incoming row's own mark says.
      if (
        table === PLUGIN_SETTINGS_TABLE &&
        heldSecretHere(
          passed,
          secretSettings,
          comparesIdsWithoutCase(options.dialect)
        )
      ) {
        return [];
      }
      return [passed];
    });
    if (kept.length > 0) out[table] = kept;
  }
  return out;
}
