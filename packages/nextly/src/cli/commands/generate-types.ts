/**
 * Generate Types Command
 *
 * Implements the `nextly generate:types` command for generating TypeScript
 * type definitions and Zod validation schemas from collection and single
 * configurations.
 *
 * @module cli/commands/generate-types
 * @since 1.0.0
 *
 * @example
 * ```bash
 * # Generate TypeScript types and Zod schemas
 * nextly generate:types
 *
 * # Custom output path for types
 * nextly generate:types --output ./src/types/nextly-types.ts
 *
 * # Skip module declaration (for use in external projects)
 * nextly generate:types --no-declare
 *
 * # Skip Zod schema generation
 * nextly generate:types --no-zod
 * ```
 */

import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";

import type { Command } from "commander";

import type { CollectionConfig } from "../../collections/config/define-collection";
import { ZodGenerator } from "../../domains/schema/services/zod-generator";
import { readBuilderDefinitions } from "../../domains/schema/ui-schema/builder-definitions";
import { readUiSchema } from "../../domains/schema/ui-schema/loader";
import {
  collectionRowValues,
  componentRowValues,
  singleRowValues,
} from "../../domains/schema/ui-schema/metadata-sql";
import {
  resolveCollectionTableName,
  resolveComponentTableName,
} from "../../domains/schema/utils/resolve-table-name";
import { resolveSingleTableName } from "../../domains/singles/services/resolve-single-table-name";
import {
  builderWorkflowTargetsOfDefinition,
  judgeWorkflowAttachments,
  publishWorkflowJudgement,
  workflowFallbackWarning,
} from "../../domains/workflows/registry";
// Reserved-option refusals are reported through the canonical error shape, so
// the CLI renders them like any other declaration failure.
import { NextlyError } from "../../errors/nextly-error";
import type { FieldGroupConfig } from "../../field-groups/config/types";
import {
  describeUnbackedContribution,
  unbackedContributions,
} from "../../plugins/codegen/unbacked-contributions";
import {
  type ComponentMapWrite,
  planComponentMapFiles,
  writeComponentMapFiles,
} from "../../plugins/codegen/write-component-map";
// The option names the field identity would overwrite, refused here because a
// code-defined user field never passes through the manifest schema.
import type { DynamicCollectionRecord } from "../../schemas/dynamic-collections/types";
import type { DynamicFieldGroupRecord } from "../../schemas/dynamic-field-groups/types";
import type { DynamicSingleRecord } from "../../schemas/dynamic-singles/types";
import type { UserFieldDefinitionRecord } from "../../schemas/user-field-definitions/types";
import {
  generatedTypesFile,
  generatedZodDir,
} from "../../shared/lib/generated-output-paths";
import { toSingularLabel, toPluralLabel } from "../../shared/lib/pluralization";
import { carriedUserFieldOptions } from "../../shared/lib/user-field-plugin-options";
import type { SingleConfig } from "../../singles/config/types";
import type { UserFieldConfig } from "../../users/config/types";
import { createContext, type CommandContext } from "../context";
import { projectPath, reportDryRun, type DryRunChange } from "../dry-run";
import {
  CliError,
  configDeclarationError,
  exitWithError,
} from "../errors/index";
import { loadConfigOrExit } from "../utils/command-prerequisites";
import type { LoadConfigResult } from "../utils/config-loader";
import {
  formatDuration,
  formatCount,
  logWarnings,
  type Logger,
} from "../utils/logger";
import { oneTypeNameRefusal } from "../utils/refuse-one-type-name";
import {
  generateTypesFile,
  generatedOutputOrder,
  writeGeneratedOutput,
  type GeneratedFile,
  type GeneratedOutput,
} from "../utils/write-generated-types";

import { runComponentMapCheck } from "./component-map-check-command";
import {
  applyBlockManifestState,
  blockManifestDryRunChanges,
  readBlockManifestState,
} from "./generate-manifest";

// ============================================================================
// Types
// ============================================================================

/**
 * Options specific to the generate:types command
 */
export interface GenerateTypesCommandOptions {
  /**
   * Custom output path for the generated types file.
   * If not provided, uses the path from config, whose default is
   * ./src/types/generated/nextly-types.ts
   */
  output?: string;

  /**
   * Whether to include module declaration/augmentation: `--declare` or
   * `--no-declare`, left undefined when neither is given so that
   * `typescript.declare` decides (`writesModuleDeclaration`).
   */
  declare?: boolean;

  /**
   * Whether to generate Zod validation schemas: `--zod` or `--no-zod`, left
   * undefined when neither is given so that `typescript.zod` decides
   * (`writesZodSchemas`).
   */
  zod?: boolean;

  /**
   * Only check that the committed component map agrees with the config, writing nothing, and
   * exit with the verdict (`runComponentMapCheck`). For CI.
   */
  check?: boolean;

  /** Report every file the run would write or remove, and write none. */
  dryRun?: boolean;
}

/**
 * Combined options (global + command-specific)
 */
interface ResolvedGenerateTypesOptions extends GenerateTypesCommandOptions {
  config?: string;
  verbose?: boolean;
  quiet?: boolean;
  cwd?: string;
}

/**
 * Result of type generation
 */
interface GenerationResult {
  /** Path to generated TypeScript types file */
  typesFile?: string;
  /** Path to the generated block manifest, when plugins declare blocks. */
  blockManifestFile?: string;
  /** Path to the generated admin component import map, when plugins contribute admin UI (D60) */
  componentImportMapFile?: string;
  /** Number of collection interfaces generated */
  collectionCount: number;
  /** Number of single interfaces generated */
  singleCount: number;
  /** Number of component interfaces generated */
  componentCount: number;
  /** Number of custom user fields included in User type */
  userFieldCount: number;
  /** Paths to generated Zod schema files */
  zodSchemaFiles: string[];
  /** Path to Zod index file */
  zodIndexFile?: string;
  /** Whether the types file carries the `declare module "nextly"` block. */
  declared: boolean;
  /** Milliseconds from generating the files to having written them */
  durationMs: number;
  /** Any warnings encountered */
  warnings: string[];
}

/**
 * Every file generation writes after the block manifest and the component
 * map, with its content: what a real run writes and a dry run names.
 */
interface GenerationPlan {
  /** The TypeScript types file. */
  types: GeneratedFile;
  /** One Zod schema per collection; none under `--no-zod`. */
  zodSchemas: GeneratedFile[];
  /** The Zod index; absent under `--no-zod`. */
  zodIndex?: GeneratedFile;
}

// ============================================================================
// Generate Types Command Implementation
// ============================================================================

/**
 * Write the admin component import map (D60) and its strings-only path list
 * beside the types file. Importing the map from the app self-registers every
 * plugin admin component, with no manual host imports. The admin's server
 * layout reads the list in development to write the pair again when it falls
 * behind, and `generate:types --check` reads it in CI.
 *
 * Both are written even when nothing contributes a component: the app imports
 * them, so removing them would break its build. An empty map imports nothing,
 * so a package that is no longer installed is not imported either.
 *
 * @returns the pair's paths, the map's first, and those this write changed
 */
async function settleImportMap(
  ...args: Parameters<typeof writeComponentMapFiles>
): Promise<ComponentMapWrite> {
  return writeComponentMapFiles(...args);
}

/**
 * Execute the generate:types command
 *
 * @param options - Combined global and command options
 * @param context - Command context with logger
 */
export async function runGenerateTypes(
  options: ResolvedGenerateTypesOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  const startTime = Date.now();
  // Under `--dry-run` each change below is collected instead of made, from the
  // same state and the same generated content the real run writes.
  const dryRun = options.dryRun === true;
  const dryRunChanges: DryRunChange[] = [];

  logger.header("Generate Types");

  // Step 1: Load configuration
  logger.info("Loading configuration...");

  const configResult = await loadConfigOrExit(
    {
      configPath: options.config,
      cwd: options.cwd,
      debug: options.verbose,
    },
    logger
  );

  if (configResult.configPath) {
    logger.success(`Loaded config from ${configResult.configPath}`);
  } else {
    logger.warn("No config file found, using defaults");
  }

  if (
    !(await publishConfiguredWorkflows(
      configResult,
      logger,
      dryRun,
      options.cwd ?? process.cwd()
    ))
  ) {
    return;
  }

  // Every entity the types are written for, the Schema Builder's included, so
  // the counts below and the empty-schema return count an app whose schema is
  // all made in the Builder as having one.
  const records = await generationRecordsOf(
    configResult,
    options.cwd ?? process.cwd(),
    logger
  );
  // Before anything below writes: the block manifest and the import map are settled before the types
  // are generated, and a run that cannot write the types writes nothing.
  const refusal = await oneTypeNameRefusal(records, {
    migrationsDir: resolve(
      options.cwd ?? process.cwd(),
      configResult.config.db.migrationsDir
    ),
    writesTypes: true,
    command: "generate:types",
    say: line => logger.warn(line),
  });
  if (refusal !== undefined) {
    if (reportedAsRefusal(logger, refusal, dryRun)) return;
    exitWithError(logger, refusal);
  }
  const collectionCount = records.collections.length;
  const singleCount = records.singles.length;
  const componentCount = records.components.length;
  const userFieldCount = records.userFields.length;
  logger.keyValue("Collections", collectionCount);
  logger.keyValue("Singles", singleCount);
  logger.keyValue("Field groups", componentCount);
  if (userFieldCount > 0) {
    logger.keyValue("User Fields", userFieldCount);
  }

  // Planned before the first write too: a configuration the generators refuse, such as two plugins'
  // field types importing one name from two modules, leaves every file as it was. An app with
  // nothing to generate from has no plan, and returns below once its manifest and map are settled.
  const generationStart = Date.now();
  let plan: GenerationPlan | undefined;
  if (collectionCount + singleCount + componentCount + userFieldCount > 0) {
    try {
      plan = planGeneration(configResult, records, options, context);
    } catch (error) {
      return exitWithError(logger, error);
    }
  }

  // User fields alone are enough to generate for: the `User` interface carries
  // them, and stopping here would leave an app with no output, or a stale file
  // from a previous run.
  // Settled BEFORE the empty-schema return below, which exits without running
  // anything after it. An app whose only schema came from a page-builder plugin
  // reaches zero on every count the moment that plugin is removed, and that is
  // exactly when its manifest most needs deleting. The path is recorded and
  // reported on the result further down, where that object exists.
  // Settled through the same pair `generate:manifest` uses, so the command that
  // writes the file and the command that checks it cannot disagree about what
  // belongs on disk. `expected === null` is expressed by REMOVING any previous
  // manifest: writing nothing would leave the last run's file still advertising
  // blocks the app no longer has.
  // Fitted to the app's layout, as the types file it sits beside is below.
  const manifestCwd = options.cwd ?? process.cwd();
  const configuredTypesFile = generatedTypesFile(
    manifestCwd,
    configResult.config.typescript.outputFile
  );
  // Under an `-o` naming another types file, the run writes the types file and the Zod schemas
  // alone (`writesElsewhere`). Nextly reads the plugin import map and the block manifest from
  // beside the configured types file (the admin page imports the map from there, its check in
  // development looks there, and so does `generate:manifest --check`); the configured ones are
  // left as they are, and the run says so.
  const outputGiven = writesElsewhere(
    options,
    configResult.config,
    manifestCwd
  );
  const configuredFolder = `${projectPath(manifestCwd, dirname(configuredTypesFile))}/`;
  // Every file the run writes or removes, as a path in the project, listed when it ends: taken
  // from the same decisions each write is made from, so the list is what changed on disk.
  const changed: DryRunChange[] = [];
  let writtenManifestPath: string | undefined;
  if (outputGiven) {
    const typesFile = projectPath(
      manifestCwd,
      generatedTypesFile(
        manifestCwd,
        options.output ?? configResult.config.typescript.outputFile
      )
    );
    // Quoted where the path holds a space, so the command runs as it is shown.
    const shown = /\s/.test(typesFile) ? `"${typesFile}"` : typesFile;
    logger.info(
      `Block manifest not written: -o writes only the types file, and the Zod schemas where they are asked for, and \`nextly generate:manifest --check\` reads the manifest beside the configured types file, in ${configuredFolder}. To have one beside ${typesFile} too, run \`nextly generate:manifest -o ${shown}\`.`
    );
  } else {
    const manifestState = await readBlockManifestState(
      configResult.config.plugins ?? [],
      configuredTypesFile,
      manifestCwd
    );
    const manifestChanges = blockManifestDryRunChanges(
      manifestState,
      manifestCwd
    );
    if (dryRun) {
      dryRunChanges.push(...manifestChanges);
    } else {
      await applyBlockManifestState(manifestState);
      changed.push(...manifestChanges);
    }
    writtenManifestPath =
      dryRun || manifestState.expected === null
        ? undefined
        : manifestState.path;
    if (writtenManifestPath) {
      logger.debug(`Written block manifest to: ${writtenManifestPath}`);
    }
  }
  // The plugin component import map, settled before the same return and for
  // the same reason: an app whose schema is all made in the Schema Builder
  // declares nothing in code, yet still renders plugin admin components — its
  // plugins' pages and settings, and a document view offered on a field type.
  // Without the map a bundled admin cannot resolve them and draws an empty
  // slot. Beside the CONFIGURED types file, fitted to the app's layout; under
  // `-o` it is not written at all, as said above.
  const importMapArgs: Parameters<typeof planComponentMapFiles> = [
    configResult.config.plugins ?? [],
    configuredTypesFile,
    manifestCwd,
    // The config file it was loaded from, whose type the map imports to check each widget
    // component against its widget. None for a site running on the default config.
    configResult.configPath,
    configResult.config.admin?.dashboard,
    // The site's own collections, whose own views the map lists too.
    configResult.config.collections,
  ];
  let writtenImportMapPath: string | undefined;
  if (outputGiven) {
    logger.info(
      `Plugin admin import map not written: -o writes only the types file, and the Zod schemas where they are asked for, and the admin imports the map from beside the configured types file, in ${configuredFolder}.`
    );
  } else {
    // A dry run names each file of the pair the real run would rewrite, from the
    // plan the writer writes from.
    if (dryRun) {
      for (const each of await planComponentMapFiles(...importMapArgs)) {
        if (each.previous === each.code) continue;
        dryRunChanges.push({
          action: "write",
          target: projectPath(manifestCwd, each.file),
        });
      }
    }
    // Each contribution the map leaves out because its module is not there,
    // named, since its place then draws its fallback with no other sign.
    for (const each of unbackedContributions(
      configResult.config.plugins ?? [],
      importMapArgs[1],
      manifestCwd,
      configResult.config.admin?.dashboard
    )) {
      logger.warn(describeUnbackedContribution(each));
    }
    if (!dryRun) {
      const written = await settleImportMap(...importMapArgs);
      writtenImportMapPath = written.paths[0];
      changed.push(
        ...written.changed.map(file => ({
          action: "write",
          target: projectPath(manifestCwd, file),
        }))
      );
    }
    if (writtenImportMapPath) {
      logger.debug(
        `Written plugin admin import map to: ${writtenImportMapPath}`
      );
    }
  }

  if (plan === undefined) {
    logger.warn(
      "No collections, singles, or components defined in config or the Schema Builder"
    );
    logger.info(
      "Add collections, singles, or components to your nextly.config.ts, or make them in the Schema Builder, to generate types."
    );
    if (dryRun) reportDryRun(logger, { changes: dryRunChanges });
    else listChanges(logger, changed);
    return;
  }

  // Step 2: Generate types
  logger.newline();
  logger.info("Generating types...");

  try {
    if (dryRun) {
      reportDryRun(logger, {
        changes: [
          ...dryRunChanges,
          ...plannedFiles(plan).map(file => ({
            action: "write" as const,
            target: projectPath(manifestCwd, file.path),
          })),
        ],
      });
      return;
    }
    const result = await writeGeneration(
      plan,
      configResult,
      records,
      options,
      context
    );
    changed.push(
      ...plannedFiles(plan).map(file => ({
        action: "write" as const,
        target: projectPath(manifestCwd, file.path),
      }))
    );
    result.durationMs = Date.now() - generationStart;
    // Reported here because the manifest is settled earlier, before the
    // empty-schema return, while this object is built by the call above.
    result.blockManifestFile = writtenManifestPath;
    result.componentImportMapFile = writtenImportMapPath;

    // Step 3: Display results
    displayResults(result, options, context);
    listChanges(logger, changed);

    // Final summary
    const duration = Date.now() - startTime;
    logger.newline();
    logger.divider();
    logger.success(`Type generation completed in ${formatDuration(duration)}`);
  } catch (error) {
    exitWithError(logger, error);
  }
}

/**
 * Check the configuration's attached workflows as boot checks them, plugins'
 * collections and password fields included, and publish them, so the types
 * generated next carry their stage and step names. A workflow that cannot be
 * attached ends the command, reported as a declaration failure. A command
 * reads no database, so the components an attached collection reaches are
 * judged at boot.
 */
export async function publishConfiguredWorkflows(
  configResult: LoadConfigResult,
  logger: Logger,
  dryRun = false,
  /** The project the definition file is read from, as the command resolves every other path. */
  projectRoot: string = process.cwd()
): Promise<boolean> {
  try {
    // The Schema Builder's collections and Singles from the definition file the deploy's `nextly
    // migrate` writes them from: one whose workflow cannot be used is a warning here, as at a start,
    // never a refusal.
    const definitionFile = configResult.config.db.uiSchemaFile;
    const { manifest } = await readUiSchema({
      projectRoot,
      uiSchemaFile: definitionFile,
    }).catch(() => ({ manifest: { collections: [], singles: [] } }));
    const judgement = await judgeWorkflowAttachments(
      configResult.config,
      configResult.configPath ?? null,
      // A command reads no database: the components the configuration
      // defines are judged from their definitions, and any other at boot.
      {
        components: configResult.config.fieldGroups ?? [],
        readRegistry: false,
      },
      builderWorkflowTargetsOfDefinition(manifest, configResult.config)
    );
    for (const fallback of judgement.fallbacks) {
      logger.warn(workflowFallbackWarning(fallback, definitionFile));
    }
    publishWorkflowJudgement(judgement);
    return true;
  } catch (error) {
    if (reportedAsRefusal(logger, error, dryRun)) return false;
    exitWithError(logger, configDeclarationError(error) ?? error);
  }
}

/**
 * A declaration the real run refuses, as a dry run names it: the
 * field-declaration check's issues, a workflow that cannot attach, or names that
 * give one generated type (`oneTypeNameRefusal`).
 * Undefined for anything else, which ends a dry run as it ends a real one.
 */
function declarationRefusalOf(error: unknown): string | undefined {
  const declared = configDeclarationError(error);
  if (declared) return `${declared.what} ${declared.why}`;
  if (error instanceof CliError && error.code === "CONFIG_INVALID") {
    return `${error.what} ${error.why}`;
  }
  if (!NextlyError.is(error) || error.code !== "VALIDATION_ERROR") {
    return undefined;
  }
  const data = error.publicData as
    | { errors?: Array<{ path?: string; message?: string }> }
    | undefined;
  const issues = (data?.errors ?? []).map(issue =>
    `${issue.path ?? ""}: ${issue.message ?? ""}`.trim()
  );
  return issues.length > 0 ? issues.join("; ") : error.publicMessage;
}

/**
 * Under `--dry-run`, reports a declaration refusal as the real run's refusal
 * and answers true, so the caller ends the run with exit 0. Answers false for
 * a real run, or an error that is no declaration refusal.
 */
export function reportedAsRefusal(
  logger: Logger,
  error: unknown,
  dryRun: boolean
): boolean {
  const refusal = dryRun ? declarationRefusalOf(error) : undefined;
  if (refusal === undefined) return false;
  reportDryRun(logger, { changes: [], refusals: [refusal] });
  return true;
}

/**
 * Generate the TypeScript types and Zod schemas, writing nothing: the files
 * and their content, which a real run writes and a dry run names.
 */
function planGeneration(
  configResult: LoadConfigResult,
  records: GenerationRecords,
  options: ResolvedGenerateTypesOptions,
  context: CommandContext
): GenerationPlan {
  const { logger } = context;
  const { config } = configResult;
  const cwd = options.cwd ?? process.cwd();

  // Generate TypeScript types
  const generateDeclare = writesModuleDeclaration(options.declare, config);
  logger.debug(`Generating TypeScript types (declare: ${generateDeclare})`);

  // `config` is the already-merged config (plugin contributions folded by
  // loadConfig); `config.plugins` is the resolved plugin list.
  const types = generateTypesFile({
    cwd,
    outputFile: options.output ?? config.typescript.outputFile,
    config,
    plugins: config.plugins ?? [],
    ...records,
    moduleAugmentation: generateDeclare,
  });

  if (!writesZodSchemas(options.zod, config)) return { types, zodSchemas: [] };

  logger.debug("Generating Zod validation schemas...");
  // Under `-o`, beside the types file it names, so every file the run writes is where it was told
  // to write.
  const zodOutputDir = writesElsewhere(options, config, cwd)
    ? resolve(dirname(types.path), "zod")
    : generatedZodDir(cwd, config.db.schemasDir);
  return { types, ...planZodSchemas(records.collections, zodOutputDir) };
}

/**
 * The Zod schema of each of `collections` and their index, in `zodOutputDir`: the one plan both
 * `generate:types` and `build` write, in `zod/` under `db.schemasDir` fitted to the app's layout
 * (`generatedZodDir`), or, under `generate:types -o`, in a `zod` folder beside the types file it
 * names.
 */
export function planZodSchemas(
  collections: DynamicCollectionRecord[],
  zodOutputDir: string
): { zodSchemas: GeneratedFile[]; zodIndex: GeneratedFile } {
  const zodGenerator = new ZodGenerator({
    generateTypes: true,
    includeComments: true,
  });
  const indexFile = zodGenerator.generateIndexFile(collections);
  return {
    zodSchemas: zodGenerator.generateAllSchemas(collections).map(schema => ({
      path: resolve(zodOutputDir, schema.filename),
      code: schema.code,
    })),
    zodIndex: {
      path: resolve(zodOutputDir, indexFile.filename),
      code: indexFile.code,
    },
  };
}

/**
 * Whether a run writes the `declare module "nextly"` block: as `--declare` or
 * `--no-declare` says where one is given, else as `typescript.declare` says.
 * A site that opts out in its config stays opted out on every plain run of
 * `generate:types` and `build`.
 */
export function writesModuleDeclaration(
  flag: boolean | undefined,
  config: Pick<LoadConfigResult["config"], "typescript">
): boolean {
  return flag ?? config.typescript.declare;
}

/**
 * Whether a run writes the Zod schemas: as `--zod` or `--no-zod` says where
 * one is given, else as `typescript.zod` says (off by default).
 */
export function writesZodSchemas(
  flag: boolean | undefined,
  config: Pick<LoadConfigResult["config"], "typescript">
): boolean {
  return flag ?? config.typescript.zod;
}

/**
 * Said by a run that writes no Zod schemas while the folder they go to is there: earlier versions
 * wrote them on every run, and this one leaves the folder as it is, since an app may import it.
 * None when the folder is not there.
 */
export function earlierZodSchemasNotice(
  cwd: string,
  config: Pick<LoadConfigResult["config"], "db">
): string | undefined {
  const dir = generatedZodDir(cwd, config.db.schemasDir);
  if (!existsSync(dir)) return undefined;
  return `${projectPath(cwd, dir)} holds Zod schemas an earlier run wrote, left as they are: Zod schemas are written only when asked for. Delete the folder if nothing imports it, or set typescript.zod: true (or pass --zod) to keep it up to date.`;
}

/**
 * Said by a run under `-o`, whose Zod schemas go to `zod/` beside the types file it names, while
 * the folder a run without `-o` writes them to is there: an app may go on importing that one, which
 * this run does not update. None when that folder is not there, or is the one beside the file.
 */
function zodSchemasLeftBehindNotice(
  cwd: string,
  config: Pick<LoadConfigResult["config"], "db">,
  typesFile: string
): string | undefined {
  const dir = generatedZodDir(cwd, config.db.schemasDir);
  const beside = resolve(dirname(typesFile), "zod");
  if (dir === beside || !existsSync(dir)) return undefined;
  return `${projectPath(cwd, dir)} holds Zod schemas an earlier run wrote, which this run did not update: under -o they go to ${projectPath(cwd, beside)}, where they are asked for. Delete the folder if nothing imports it.`;
}

/**
 * Writes the configured types file as `generate:types` writes it, from the same records and with
 * the same `typescript.declare`, for a command that writes it beside other work (`db:sync
 * --types`): a sync writing it from its own collections alone dropped every Single, field group
 * and Schema Builder entity the other commands had typed. Answers the file's path.
 */
export async function writeConfiguredTypes(
  configResult: LoadConfigResult,
  cwd: string,
  logger: { warn(message: string): void }
): Promise<string> {
  const { config } = configResult;
  const records = await generationRecordsOf(configResult, cwd, logger);
  const types = generateTypesFile({
    cwd,
    outputFile: config.typescript.outputFile,
    config,
    plugins: config.plugins ?? [],
    ...records,
    moduleAugmentation: writesModuleDeclaration(undefined, config),
  });
  await writeGeneratedOutput(
    { zod: [], types },
    {
      cwd,
      outputFile: config.typescript.outputFile,
      warn: message => logger.warn(message),
    }
  );
  return types.path;
}

/**
 * The records the types and Zod schemas are generated from, for `generate:types` and `build`
 * alike: every entity the configuration declares, plugins' contributions included, then every
 * Schema Builder entity in `db.uiSchemaFile` that no code-first entity of its kind shadows.
 */
export interface GenerationRecords {
  collections: DynamicCollectionRecord[];
  singles: DynamicSingleRecord[];
  components: DynamicFieldGroupRecord[];
  userFields: UserFieldDefinitionRecord[];
}

/**
 * Reads the Schema Builder's definitions as `migrate:create` reads them (`readBuilderDefinitions`:
 * the plugin extends that target a Builder entity applied, a shadowed entry warned of and left
 * out), and gives each surviving entity the registry row `nextly migrate` writes for it, which is
 * what the running site reads. A site with no definition file has no Builder entities.
 */
export async function generationRecordsOf(
  configResult: LoadConfigResult,
  /** The project `db.uiSchemaFile` is read from, as the command resolves every other path. */
  cwd: string,
  logger: { warn(message: string): void }
): Promise<GenerationRecords> {
  const { config } = configResult;
  const { surviving } = await readBuilderDefinitions({
    config,
    deferredExtends: configResult.deferredExtends,
    projectRoot: cwd,
    logger,
  });
  return {
    collections: [
      ...convertToRecords(config.collections),
      ...surviving.collections.map(entity => ({
        ...collectionRowValues(entity),
        // The registry column's default, which the Builder's rows keep: a
        // Builder collection has createdAt and updatedAt.
        timestamps: true,
        ...BUILDER_RECORD_BOOKKEEPING,
      })),
    ],
    singles: [
      ...convertToSingleRecords(config.singles ?? []),
      ...surviving.singles.map(entity => ({
        ...singleRowValues(entity),
        ...BUILDER_RECORD_BOOKKEEPING,
      })),
    ],
    components: [
      ...convertToComponentRecords(config.fieldGroups ?? []),
      ...surviving.components.map(entity => ({
        ...componentRowValues(entity),
        ...BUILDER_RECORD_BOOKKEEPING,
      })),
    ],
    userFields: convertToUserFieldRecords(config.users?.fields ?? []),
  };
}

/**
 * The record columns the database fills in and type generation never reads, for a Builder
 * entity's record; a code-first one fills them the same way in its converter below.
 */
const BUILDER_RECORD_BOOKKEEPING = {
  locked: false,
  schemaVersion: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
} as const;

/** The plan's files as the writer takes them. */
function outputOf(plan: GenerationPlan): GeneratedOutput {
  return {
    zod: plan.zodIndex ? [...plan.zodSchemas, plan.zodIndex] : [],
    types: plan.types,
  };
}

/** The plan's files in the order a real run writes them. */
function plannedFiles(plan: GenerationPlan): GeneratedFile[] {
  return generatedOutputOrder(outputOf(plan));
}

/** Write the planned files, and answer what was written for the summary. */
async function writeGeneration(
  plan: GenerationPlan,
  configResult: LoadConfigResult,
  records: GenerationRecords,
  options: ResolvedGenerateTypesOptions,
  context: CommandContext
): Promise<GenerationResult> {
  const { logger } = context;
  const { config } = configResult;
  const cwd = options.cwd ?? process.cwd();

  const result: GenerationResult = {
    collectionCount: records.collections.length,
    singleCount: records.singles.length,
    componentCount: records.components.length,
    userFieldCount: records.userFields.length,
    zodSchemaFiles: [],
    declared: writesModuleDeclaration(options.declare, config),
    durationMs: 0,
    warnings: [],
  };
  const zodNotice = writesElsewhere(options, config, cwd)
    ? zodSchemasLeftBehindNotice(cwd, config, plan.types.path)
    : plan.zodIndex === undefined
      ? earlierZodSchemasNotice(cwd, config)
      : undefined;
  if (zodNotice !== undefined) result.warnings.push(zodNotice);

  await writeGeneratedOutput(outputOf(plan), {
    cwd,
    outputFile: options.output ?? config.typescript.outputFile,
    warn: message => logger.warn(message),
  });
  result.typesFile = plan.types.path;
  result.zodSchemaFiles.push(...plan.zodSchemas.map(schema => schema.path));
  result.zodIndexFile = plan.zodIndex?.path;
  logger.debug(`Written types to: ${plan.types.path}`);

  return result;
}

/**
 * Convert CollectionConfig[] to DynamicCollectionRecord[] format
 */
function convertToRecords(
  collections: CollectionConfig[]
): DynamicCollectionRecord[] {
  return collections.map(collection => ({
    id: collection.slug, // Use slug as temporary ID
    slug: collection.slug,
    labels: {
      singular: collection.labels?.singular ?? toSingularLabel(collection.slug),
      plural: collection.labels?.plural ?? toPluralLabel(collection.slug),
    },
    // The runtime's own resolution, `dbName` included, as the singles and
    // components below resolve theirs.
    tableName: resolveCollectionTableName(collection.slug, collection.dbName),
    fields: collection.fields,
    timestamps: collection.timestamps ?? true,
    // Why: status from defineCollection() input if present, otherwise false.
    status: (collection as { status?: boolean }).status === true,
    localized: (collection as { localized?: boolean }).localized === true,
    // The admin's description, else the collection's own, as the other kinds read theirs.
    description: collection.admin?.description ?? collection.description,
    source: "code" as const,
    locked: true, // Code-first collections are locked
    schemaHash: "", // Not needed for type generation
    schemaVersion: 1,
    migrationStatus: "synced" as const,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
}

/**
 * Convert SingleConfig[] to DynamicSingleRecord[] format
 */
function convertToSingleRecords(
  singles: SingleConfig[]
): DynamicSingleRecord[] {
  return singles.map(single => ({
    id: single.slug, // Use slug as temporary ID
    slug: single.slug,
    label: single.label?.singular ?? toTitleCase(single.slug),
    tableName: resolveSingleTableName({
      slug: single.slug,
      dbName: single.dbName,
    }),
    fields: single.fields,
    description: single.description ?? single.admin?.description,
    admin: single.admin,
    source: "code" as const,
    locked: true, // Code-first singles are locked
    // Why: same as collections — opt-in via defineSingle({ status: true }).
    status: (single as { status?: boolean }).status === true,
    localized: (single as { localized?: boolean }).localized === true,
    schemaHash: "", // Not needed for type generation
    schemaVersion: 1,
    migrationStatus: "synced" as const,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
}

/**
 * Convert FieldGroupConfig[] to DynamicFieldGroupRecord[] format
 */
function convertToComponentRecords(
  components: FieldGroupConfig[]
): DynamicFieldGroupRecord[] {
  return components.map(component => ({
    id: component.slug, // Use slug as temporary ID
    slug: component.slug,
    label: component.label?.singular ?? toTitleCase(component.slug),
    // Canonical resolution keeps generated table names aligned with the
    // registry and runtime schema for the same component.
    tableName: resolveComponentTableName(component.slug),
    fields: component.fields,
    description: component.description ?? component.admin?.description,
    admin: component.admin,
    source: "code" as const,
    locked: true, // Code-first components are locked
    // Preserve the component's localization flag in the generated record so the
    // emitted types match the runtime schema (a localized component omits
    // translatable columns from its main table and carries a companion table).
    localized: (component as { localized?: boolean }).localized === true,
    schemaHash: "", // Not needed for type generation
    schemaVersion: 1,
    migrationStatus: "synced" as const,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
}

/**
 * Convert UserFieldConfig[] to UserFieldDefinitionRecord[] format.
 * Code-first fields are marked with `source: "code"` for precise type generation.
 */
export function convertToUserFieldRecords(
  fields: UserFieldConfig[]
): UserFieldDefinitionRecord[] {
  return fields.map((field, index) => {
    const selectOrRadio = field as {
      options?: Array<{ value: string; label: string } | string>;
    };

    // Normalize options to { label, value } format
    const options =
      selectOrRadio.options?.map(opt =>
        typeof opt === "string" ? { label: opt, value: opt } : opt
      ) ?? null;

    return {
      id: field.name, // Use name as temporary ID
      name: field.name,
      label: ("label" in field && (field.label as string)) || field.name,
      type: field.type,
      required: "required" in field ? Boolean(field.required) : false,
      defaultValue:
        "defaultValue" in field
          ? String(field.defaultValue ?? "") || null
          : null,
      options,
      pluginOptions: carriedUserFieldOptions(field),
      hasMany: "hasMany" in field ? Boolean(field.hasMany) : null,
      minLength:
        "minLength" in field ? ((field.minLength as number) ?? null) : null,
      maxLength:
        "maxLength" in field ? ((field.maxLength as number) ?? null) : null,
      minValue: "min" in field ? ((field.min as number) ?? null) : null,
      maxValue: "max" in field ? ((field.max as number) ?? null) : null,
      placeholder:
        ("placeholder" in field ? (field.placeholder as string) : undefined) ??
        ("admin" in field
          ? ((field.admin as { placeholder?: string })?.placeholder ?? null)
          : null),
      description:
        ("description" in field ? (field.description as string) : undefined) ??
        ("admin" in field
          ? ((field.admin as { description?: string })?.description ?? null)
          : null),
      sortOrder: index,
      source: "code" as const,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  });
}

/**
 * Convert slug to title case label
 * e.g., "site-settings" -> "Site Settings"
 */
function toTitleCase(slug: string): string {
  return slug
    .split(/[-_]/)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Whether `-o` names a types file other than the configured one: then the run writes that types
 * file and the Zod schemas beside it, and nothing else. An `-o` naming the configured file is the
 * configured run.
 */
function writesElsewhere(
  options: ResolvedGenerateTypesOptions,
  config: LoadConfigResult["config"],
  cwd: string
): boolean {
  return (
    options.output !== undefined &&
    generatedTypesFile(cwd, options.output) !==
      generatedTypesFile(cwd, config.typescript.outputFile)
  );
}

/**
 * Lists every file the run wrote or removed, each by its path in the project, in the order the run
 * changed them. The types and the Zod schemas are written on every run, so they are always listed;
 * a manifest or import map already as it should be is not written, so it is left out.
 */
function listChanges(logger: Logger, changes: readonly DryRunChange[]): void {
  if (changes.length === 0) {
    logger.info("No file was written or removed.");
    return;
  }
  logger.info(`${formatCount(changes.length, "file")} written or removed:`);
  for (const change of changes) {
    logger.item(
      `${change.action === "remove" ? "Removed" : "Wrote"} ${change.target}`,
      1
    );
  }
}

/**
 * Display generation results to the user
 */
function displayResults(
  result: GenerationResult,
  options: ResolvedGenerateTypesOptions,
  context: CommandContext
): void {
  const { logger } = context;

  // TypeScript types
  if (result.typesFile) {
    // +1 for the User interface (always generated)
    const totalInterfaces =
      result.collectionCount + result.singleCount + result.componentCount + 1;
    const parts: string[] = [];

    if (result.collectionCount > 0) {
      parts.push(formatCount(result.collectionCount, "collection"));
    }
    if (result.singleCount > 0) {
      parts.push(formatCount(result.singleCount, "single"));
    }
    if (result.componentCount > 0) {
      parts.push(formatCount(result.componentCount, "component"));
    }
    parts.push(
      `1 user${result.userFieldCount > 0 ? ` + ${formatCount(result.userFieldCount, "custom field")}` : ""}`
    );

    const summary = parts.join(", ");
    logger.success(
      `Generated ${formatCount(totalInterfaces, "interface")} (${summary}) → ${result.typesFile}`
    );

    if (!result.declared) {
      logger.info(
        options.declare === false
          ? "Module declaration skipped (--no-declare)"
          : "Module declaration skipped (typescript.declare: false)"
      );
    }
  }

  // Zod schemas
  if (result.zodSchemaFiles.length > 0) {
    const zodDir = dirname(result.zodSchemaFiles[0]);
    logger.success(
      `Generated ${formatCount(result.zodSchemaFiles.length, "Zod schema")} → ${zodDir}/`
    );

    if (options.verbose) {
      for (const file of result.zodSchemaFiles) {
        logger.item(file, 1);
      }
      if (result.zodIndexFile) {
        logger.item(result.zodIndexFile, 1);
      }
    }
  } else if (options.zod === false) {
    logger.info("Zod schemas skipped (--no-zod)");
  }

  // Warnings
  logWarnings(logger, result.warnings);

  // Duration (verbose only)
  logger.debug(`Generation completed in ${formatDuration(result.durationMs)}`);
}

// ============================================================================
// Command Action
// ============================================================================

/** The action of `nextly generate:types`, loaded when it runs. */
export async function generateTypesAction(
  cmdOptions: GenerateTypesCommandOptions,
  cmd: Command
) {
  const globalOpts = cmd.optsWithGlobals();
  const context = createContext(globalOpts);

  const resolvedOptions: ResolvedGenerateTypesOptions = {
    ...cmdOptions,
    config: globalOpts.config,
    verbose: globalOpts.verbose,
    quiet: globalOpts.quiet,
    cwd: globalOpts.cwd,
  };

  // The check writes nothing and runs nothing else: it answers with its exit status alone.
  if (cmdOptions.check === true) {
    process.exit(await runComponentMapCheck(resolvedOptions, context));
  }
  try {
    await runGenerateTypes(resolvedOptions, context);
  } catch (error) {
    exitWithError(context.logger, error);
  }
}
