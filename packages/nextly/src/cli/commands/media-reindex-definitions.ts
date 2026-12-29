/**
 * What `nextly media reindex-usage` asks before it changes anything: whether
 * the project's code describes the content of the database it is connected to
 * (`domains/media/usage/code-and-database`). Read from the configuration as
 * loaded and the stored definitions, with nothing of the site started.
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
  silentJsonFields,
  type DeclaredDefinition,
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

/**
 * Refuses a rebuild, changing nothing, where the code and the database
 * describe a type's fields differently, naming each. A site keeps the stored
 * definition of a type its code has removed, so one this code does not declare
 * refuses only where it has a `json` field, whose media no code here names, and
 * not with `acceptRemoved`. A language is kept, and refused, the same way. Answers what the command tells the person beside
 * its result: every such type, and what the comparison could not see.
 */
export async function assertCodeDescribesDatabase(
  config: Pick<
    SanitizedNextlyConfig,
    "collections" | "singles" | "fieldGroups" | "localization"
  >,
  adapter: DrizzleAdapter,
  logger: Logger,
  { acceptRemoved }: { acceptRemoved: boolean }
): Promise<string[]> {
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
  const { differences, notInCode } = compareDefinitions(declared, stored);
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
