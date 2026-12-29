/**
 * What a command that starts the site on a database asks before it changes
 * anything: whether the project's code describes the content that database
 * holds (`domains/media/usage/code-and-database`). Read from the configuration
 * as loaded and the stored definitions. `nextly media reindex-usage` asks it
 * of every type, before anything of the site starts; `nextly trash restore`
 * and `nextly trash empty` of the collections they are about to change and the
 * field groups those use.
 *
 * @module cli/commands/media-reindex-definitions
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { SanitizedNextlyConfig } from "../../collections/config/define-config";
import { CollectionRegistryService } from "../../domains/collections/services/collection-registry-service";
import { toCodeFirstCollectionConfig } from "../../domains/collections/services/collection-sync-service";
import {
  FieldGroupRegistryService,
  toCodeFirstComponentConfig,
} from "../../domains/field-groups/services/field-group-registry-service";
import {
  compareDefinitions,
  differenceLine,
  fieldGroupsOfCollections,
  silentJsonFields,
  type DeclaredDefinition,
  type DefinitionComparison,
  type DefinitionKind,
  type StoredDefinition,
} from "../../domains/media/usage/code-and-database";
import {
  SingleRegistryService,
  toCodeFirstSingleConfig,
} from "../../domains/singles/services/single-registry-service";
import { MEDIA_USAGE_TABLE } from "../../schemas/media-usage/table-name";
import {
  codeDiffersFromDatabase,
  mediaReindexUndeclaredContent,
} from "../errors/areas/commands";
import type { Logger } from "../utils/logger";

/** The types the project's code declares. */
type DeclaredTypes = Pick<
  SanitizedNextlyConfig,
  "collections" | "singles" | "fieldGroups"
>;

/**
 * Refuses, changing nothing, a change to entries of the collections `slugs`
 * where the code and the database describe the fields of one, or of a field
 * group it uses, differently, naming each: the hooks and rules that would run
 * are this code's, on entries of the other's. Any other type that differs
 * refuses nothing.
 */
export async function assertCodeDescribesCollections(
  config: DeclaredTypes,
  adapter: DrizzleAdapter,
  logger: Logger,
  slugs: ReadonlySet<string>
): Promise<void> {
  const { declared, stored, differences } = await comparedWithDatabase(
    config,
    adapter,
    logger
  );
  const groups = fieldGroupsOfCollections(slugs, declared, stored);
  const touched = differences.filter(
    ({ kind, slug }) =>
      (kind === "collection" && slugs.has(slug)) ||
      (kind === "field group" && groups.has(slug))
  );
  if (touched.length === 0) return;
  throw codeDiffersFromDatabase(
    "The hooks and rules that would run are this code's, on entries stored for other code:",
    touched.map(differenceLine)
  );
}

/**
 * Refuses a rebuild, changing nothing, where the code and the database
 * describe a type's fields differently, naming each. A site keeps the stored
 * definition of a type its code has removed, so one this code does not declare
 * refuses only where it has a `json` field, whose media no code here names, and
 * not with `acceptRemoved`. A language is kept, and refused, the same way.
 * Answers what the command tells the person beside its result: every such type,
 * and what the comparison could not see.
 */
export async function assertCodeDescribesDatabase(
  config: DeclaredTypes & Pick<SanitizedNextlyConfig, "localization">,
  adapter: DrizzleAdapter,
  logger: Logger,
  { acceptRemoved }: { acceptRemoved: boolean }
): Promise<string[]> {
  const { declared, differences, notInCode } = await comparedWithDatabase(
    config,
    adapter,
    logger
  );
  if (differences.length > 0) {
    throw codeDiffersFromDatabase(
      "The record could miss media that is in use:",
      differences.map(differenceLine)
    );
  }
  const unread = notInCode.filter(type => type.jsonFields.length > 0);
  const languages = await unlistedLanguages(config, adapter);
  if (unread.length + languages.length > 0 && !acceptRemoved) {
    throw mediaReindexUndeclaredContent(
      unread.map(
        ({ kind, slug, jsonFields }) =>
          `${kind} \`${slug}\`: ${jsonFields.map(name => `\`${name}\``).join(", ")}`
      ),
      languages
    );
  }
  const silent = declared.flatMap(silentJsonFields);
  return [
    ...(notInCode.length === 0
      ? []
      : [
          `Only in the database, not in this project's code: ${notInCode.map(({ kind, slug }) => `${kind} \`${slug}\``).join(", ")}. If the deployed code still has any of them, run this from that code instead.`,
        ]),
    ...(silent.length === 0
      ? []
      : [
          `This code names no media for these \`json\` fields, so only media they hold by its address is found: ${silent.map(name => `\`${name}\``).join(", ")}. If the deployed code has \`mediaReferences\` on any of them, run this from that code instead.`,
        ]),
  ];
}

/**
 * The languages the record holds uses in that the configuration does not list:
 * a rebuild reads an entry's field groups only in the languages it lists. None
 * where the configuration lists no languages, as Settings then keeps them in
 * the database.
 */
async function unlistedLanguages(
  config: Pick<SanitizedNextlyConfig, "localization">,
  adapter: DrizzleAdapter
): Promise<string[]> {
  if (config.localization === undefined) return [];
  const listed = new Set(config.localization.locales.map(({ code }) => code));
  const held = await adapter.select<{ locale: string }>(MEDIA_USAGE_TABLE, {
    columns: ["locale"],
    distinct: true,
  });
  // A value every language shares is recorded under no language.
  return held
    .map(({ locale }) => locale)
    .filter(locale => locale !== "" && !listed.has(locale))
    .sort();
}

/** Every type the code declares and every one the database stores, and how the two compare. */
async function comparedWithDatabase(
  config: DeclaredTypes,
  adapter: DrizzleAdapter,
  logger: Logger
): Promise<
  DefinitionComparison & {
    declared: DeclaredDefinition[];
    stored: StoredDefinition[];
  }
> {
  const of = (
    kind: DefinitionKind,
    types: readonly { slug: string; fields: DeclaredDefinition["fields"] }[]
  ): DeclaredDefinition[] =>
    types.map(({ slug, fields }) => ({ kind, slug, fields }));
  const held = (
    kind: DefinitionKind,
    rows: readonly {
      slug: string;
      fields: DeclaredDefinition["fields"];
      source?: string | null;
    }[]
  ): StoredDefinition[] =>
    rows.map(({ slug, fields, source }) => ({
      kind,
      slug,
      fields,
      builder: source === "ui",
    }));
  // As the registry stores each type, so a field is compared in the form its
  // row was written in.
  const declared = [
    ...of(
      "collection",
      (config.collections ?? []).map(type =>
        toCodeFirstCollectionConfig(type, "code")
      )
    ),
    ...of(
      "single",
      (config.singles ?? []).map(type => toCodeFirstSingleConfig(type, "code"))
    ),
    ...of(
      "field group",
      (config.fieldGroups ?? []).map(type =>
        toCodeFirstComponentConfig(type, "code")
      )
    ),
  ];
  const stored = [
    ...held(
      "collection",
      await new CollectionRegistryService(adapter, logger).getAllCollections()
    ),
    ...held(
      "single",
      await new SingleRegistryService(adapter, logger).getAllSingles()
    ),
    ...held(
      "field group",
      await new FieldGroupRegistryService(adapter, logger).getAllComponents()
    ),
  ];
  return { declared, stored, ...compareDefinitions(declared, stored) };
}
