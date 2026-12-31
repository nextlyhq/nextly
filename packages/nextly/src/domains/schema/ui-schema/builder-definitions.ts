/**
 * The Schema Builder's definition file, read and judged by one set of rules for every reader that
 * plans or checks a migration: `migrate:create`, `migrate:check`, and a Builder save writing its
 * own migration. Two readers judged it apart before, and a definition one refused the other wrote
 * into a migration.
 *
 * Reading it (`readBuilderDefinitions`) means: load the file (or take the definition a save holds),
 * materialise the plugin extends that target a Builder entity, merge it with the configuration (a
 * code-first entity of the same kind and slug wins, with a warning naming its kind), and check the
 * plugin field declarations of the entries that survive. Judging it against the newest snapshot
 * (`judgeBuilderDefinitions`) means: refuse a Builder entity the file lost, then a relationship
 * whose target neither file declares. Every refusal is thrown as a `NextlyError` with an issue code,
 * which the CLI maps to its own code, so each command that reads the file ends with the same
 * message.
 *
 * The definition file is part of the code: a Builder entity the newest snapshot records and
 * neither the configuration nor the file declares was lost, not removed, since a Builder delete
 * writes the migration that drops it.
 *
 * @module domains/schema/ui-schema/builder-definitions
 */
import type { SanitizedNextlyConfig } from "../../../collections/config/define-config";
import { NextlyError } from "../../../errors/nextly-error";
import type { DeferredExtend } from "../../../plugins/schema/apply-contributions";
import type {
  UiSchemaEntity,
  UiSchemaManifest,
} from "../../../schemas/_zod/ui-schema";
import { assertPluginFieldDeclarations } from "../../../shared/lib/assert-plugin-field-declarations";
import { resolveSingleTableName } from "../../singles/services/resolve-single-table-name";
import type { JudgedEntity } from "../migrate-create/addresses";
import { toMinimalEntities } from "../migrate-create/config-entities";
import {
  settingsOf,
  type EntitySettingsRecord,
} from "../migrate-create/entity-settings";
import type { MinimalConfigEntity } from "../migrate-create/generate";
import {
  resolveCollectionTableName,
  resolveComponentTableName,
} from "../utils/resolve-table-name";

import { validateCrossFile } from "./cross-file";
import { BUILDER_DEFINITION_MISSING_ISSUE } from "./definition-issues";
import { loadUiSchema } from "./loader";
import {
  applyDeferredExtendsToManifest,
  type BuilderEntityKind,
  mergeUiEntities,
} from "./merge";
import {
  entriesWithUnsaidSettings,
  type KeptSettings,
} from "./unsaid-settings";

/** Each kind as a sentence names it. */
const KIND_WORD: Record<BuilderEntityKind, string> = {
  collection: "collection",
  single: "Single",
  fieldGroup: "field group",
};

/** Each kind's key in the snapshot's settings record, and in the merged entities. */
const KINDS: ReadonlyArray<{
  kind: BuilderEntityKind;
  record: keyof EntitySettingsRecord;
  merged: keyof MergedEntities;
}> = [
  { kind: "collection", record: "collections", merged: "collections" },
  { kind: "single", record: "singles", merged: "singles" },
  { kind: "fieldGroup", record: "fieldGroups", merged: "components" },
];

/** The configuration's entities, merged with the Builder's that no code-first one shadows. */
export interface MergedEntities {
  collections: MinimalConfigEntity[];
  singles: MinimalConfigEntity[];
  components: MinimalConfigEntity[];
}

/** What `readBuilderDefinitions` reads. */
export interface ReadBuilderDefinitionsArgs {
  config: Pick<
    SanitizedNextlyConfig,
    "collections" | "singles" | "fieldGroups"
  > & {
    db: Pick<SanitizedNextlyConfig["db"], "uiSchemaFile">;
  };
  /** Plugin extends whose target is a Schema Builder entity, as the config loader left them. */
  deferredExtends?: readonly DeferredExtend[];
  /** The project root, which `db.uiSchemaFile` is read from. */
  projectRoot: string;
  /** The definition a Builder save holds already; absent, it is read from `db.uiSchemaFile`. */
  manifest?: UiSchemaManifest;
  logger: { warn(message: string): void };
}

/** The Builder's definitions, read. `judgeBuilderDefinitions` judges them against a snapshot. */
export interface BuilderDefinitions {
  /** The definition, with the plugin extends that target its entities materialised. */
  manifest: UiSchemaManifest;
  /** The entities to generate or check a migration from. */
  merged: MergedEntities;
  /** The Builder's entries no code-first entity of their kind shadows, as the merge kept them. */
  surviving: {
    collections: UiSchemaEntity[];
    singles: UiSchemaEntity[];
    components: UiSchemaEntity[];
  };
  /** `db.uiSchemaFile`, as the configuration names it. */
  definitionFile: string;
  /** The code-first collections' slugs, which a Builder relationship may name. */
  codeCollectionSlugs: string[];
}

/**
 * Read the Builder's definition file and merge it with the configuration, warning about each
 * shadowed entry and refusing a plugin field declaration Nextly cannot use. What it declares is
 * judged against the newest snapshot by `judgeBuilderDefinitions`, once the caller has read it.
 */
export async function readBuilderDefinitions(
  args: ReadBuilderDefinitionsArgs
): Promise<BuilderDefinitions> {
  const { config, logger } = args;
  const definitionFile = config.db.uiSchemaFile;
  // Each code-first kind resolves its table name through the helper the
  // runtime uses, so the names match the live database (collections, singles
  // and components each normalise differently).
  const codeCollections = toMinimalEntities(config.collections, e =>
    resolveCollectionTableName(e.slug, e.dbName)
  );
  const codeSingles = toMinimalEntities(config.singles ?? [], e =>
    resolveSingleTableName({ slug: e.slug, dbName: e.dbName })
  );
  const codeComponents = toMinimalEntities(config.fieldGroups ?? [], e =>
    resolveComponentTableName(e.slug)
  );

  // Plugin extends that target a Builder entity land in the definition, so
  // they reach both the table diff and the registry row it writes.
  const manifest = applyDeferredExtendsToManifest(
    args.manifest ??
      (await loadUiSchema({
        projectRoot: args.projectRoot,
        uiSchemaFile: definitionFile,
      })),
    [...(args.deferredExtends ?? [])]
  );

  // The merge decides which entries a code-first entity of their kind shadows
  // (per kind: one slug may name a collection, a Single and a field group),
  // and keeps the rest as `surviving`. Every reader below takes its answer
  // rather than deciding again.
  const { shadowed, surviving, ...merged } = mergeUiEntities({
    codeCollections,
    codeSingles,
    codeComponents,
    manifest,
  });
  for (const { kind, slug } of shadowed) {
    const word = KIND_WORD[kind];
    logger.warn(
      `${definitionFile} declares a ${word} '${slug}' that a code-first ${word} of the same slug shadows; the code definition wins.`
    );
  }

  // A Builder entity can carry a plugin's field too, and a plugin extending
  // one contributes its fields here rather than in the configuration. A
  // shadowed entry contributes nothing, so it is not judged.
  assertPluginFieldDeclarations({
    collections: surviving.collections,
    singles: surviving.singles,
    fieldGroups: surviving.components,
  });

  return {
    manifest,
    merged,
    surviving,
    definitionFile,
    codeCollectionSlugs: config.collections.map(c => c.slug),
  };
}

/**
 * The definitions with the settings the file leaves out that the newest snapshot records
 * (`unsaid-settings`), and what was kept of each entity: the one reading `migrate:create`,
 * `migrate:check`, `nextly migrate` and a start that runs migrations compare and write from, so
 * none of them takes a setting the file merely does not mention for one somebody cleared.
 *
 * `judged` is the entity a Builder save writes: its entry is what the save decided, whole.
 */
export function definitionsWithUnsaidSettings(
  definitions: BuilderDefinitions,
  recorded: EntitySettingsRecord | undefined,
  judged?: JudgedEntity
): { definitions: BuilderDefinitions; kept: KeptSettings[] } {
  const { entries, kept } = entriesWithUnsaidSettings(
    definitions.surviving,
    recorded,
    judged
  );
  const { merged } = definitions;
  return {
    kept,
    definitions: {
      ...definitions,
      surviving: entries,
      merged: {
        collections: withSettingsOf(merged.collections, entries.collections),
        singles: withSettingsOf(merged.singles, entries.singles),
        components: withSettingsOf(merged.components, entries.components),
      },
    },
  };
}

/** `merged` with each Builder entity's settings taken from its entry of `entries`. */
function withSettingsOf(
  merged: readonly MinimalConfigEntity[],
  entries: readonly UiSchemaEntity[]
): MinimalConfigEntity[] {
  const bySlug = new Map(entries.map(entry => [entry.slug, entry]));
  return merged.map(entity => {
    const entry = bySlug.get(entity.slug);
    return entry === undefined || entity.settings?.source !== "builder"
      ? entity
      : {
          ...entity,
          settings: {
            ...entity.settings,
            settings: settingsOf(entry, "builder"),
          },
        };
  });
}

/**
 * Judge the Builder's definitions against the newest snapshot, as `migrate:create` and
 * `migrate:check` both do before planning or checking anything from them.
 *
 * A Builder entity the definition lost is refused first: an entry removed by hand that another
 * entry still relates to is that loss, and restoring the file is its fix, not creating the target.
 * Then the surviving entries' relationship targets.
 *
 * A Builder save writing one entity's migration (`judged`) has no loss to judge: it holds the
 * definition it writes, its own delete included. It judges the relationships of the entity it
 * saves alone, against every collection declared, before anything is written: an unrelated entry
 * is not its to refuse, and the next full run judges that one.
 */
export function judgeBuilderDefinitions(args: {
  definitions: BuilderDefinitions;
  /** The newest snapshot's settings record; absent where it has none. */
  recorded: EntitySettingsRecord | undefined;
  /** The one entity a Builder save writes; absent, every entity is judged. */
  judged?: JudgedEntity;
  /**
   * The collections a plugin taken out of the configuration keeps (`departedPluginEntities`):
   * their tables stay, so a Builder relationship may still name them.
   */
  keptCollections?: readonly string[];
}): void {
  const { definitions, recorded, judged } = args;
  if (judged === undefined) {
    assertBuilderDefinitionsKept({
      recorded,
      merged: definitions.merged,
      definitionFile: definitions.definitionFile,
    });
  }
  // Only the entries the merge kept: a shadowed one is ignored, its
  // relationships included.
  const { surviving } = definitions;
  assertRelationTargetsDeclared({
    codeCollectionSlugs: [
      ...definitions.codeCollectionSlugs,
      ...(args.keptCollections ?? []),
    ],
    manifest: { ...definitions.manifest, ...surviving },
    ...(judged === undefined
      ? {}
      : {
          judged: surviving[SURVIVING_KEY[judged.kind]].filter(
            e => e.slug === judged.slug
          ),
        }),
    definitionFile: definitions.definitionFile,
  });
}

/** Each kind's list among the surviving entries. */
const SURVIVING_KEY: Record<
  JudgedEntity["kind"],
  keyof BuilderDefinitions["surviving"]
> = {
  collection: "collections",
  single: "singles",
  fieldGroup: "components",
};

/**
 * Refuse a relationship or upload in the definition whose target neither the configuration nor
 * the definition declares, and that Nextly does not provide: a migration written with it would
 * hold a reference to a table that does not exist.
 */
export function assertRelationTargetsDeclared(args: {
  codeCollectionSlugs: string[];
  /** The definition; its collections are the Builder's valid targets. */
  manifest: UiSchemaManifest;
  /** The entries whose relationships are judged; absent, every entry. */
  judged?: ReadonlyArray<{ slug: string; fields: unknown }>;
  /** `db.uiSchemaFile`, as the configuration names it. */
  definitionFile: string;
}): void {
  const issues = validateCrossFile({
    codeCollectionSlugs: args.codeCollectionSlugs,
    manifest: args.manifest,
    ...(args.judged === undefined ? {} : { judged: args.judged }),
  });
  if (issues.length === 0) return;
  throw NextlyError.validation({
    errors: issues.map(issue => ({
      path: args.definitionFile,
      code: issue.code,
      message: issue.message,
    })),
    logContext: {
      reason: "builder-relation-target",
      definitionFile: args.definitionFile,
    },
  });
}

/**
 * Refuse when the newest snapshot records a Builder entity that neither the configuration nor the
 * definition file declares now: the file lost it, and a migration written from what is left would
 * drop its table and everything in it. An entity the configuration declares moved into code and
 * is kept. A snapshot written before snapshots recorded who declares each entity cannot tell a
 * Builder entity from a code-first one, so it refuses nothing.
 */
export function assertBuilderDefinitionsKept(args: {
  /** The newest snapshot's settings record; absent where it has none. */
  recorded: EntitySettingsRecord | undefined;
  /** What the configuration and the definition file declare now, merged. */
  merged: {
    readonly [K in keyof MergedEntities]: ReadonlyArray<{ slug: string }>;
  };
  /** `db.uiSchemaFile`, as the configuration names it. */
  definitionFile: string;
}): void {
  const { recorded, merged, definitionFile } = args;
  if (recorded === undefined) return;
  const lost: string[] = [];
  for (const { kind, record, merged: key } of KINDS) {
    const declared = new Set(merged[key].map(e => e.slug));
    for (const [slug, entry] of Object.entries(recorded[record])) {
      if (entry.source === "builder" && !declared.has(slug)) {
        lost.push(`${KIND_WORD[kind]} '${slug}'`);
      }
    }
  }
  if (lost.length === 0) return;
  throw NextlyError.validation({
    errors: lost.map(entity => ({
      path: definitionFile,
      code: BUILDER_DEFINITION_MISSING_ISSUE,
      message: entity,
    })),
    logContext: {
      reason: "builder-definition-missing",
      definitionFile,
      entities: lost,
    },
  });
}
