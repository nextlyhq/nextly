/**
 * Workflow stranded commands
 *
 * Implements `nextly workflow:stranded`, which lists every part of a document
 * recorded in a stage its workflow no longer has (and that the definition
 * names nowhere for), and `nextly workflow:move-stranded`, which moves them to
 * a named stage in one transaction, recording one event per document as the
 * person `--as` names, with `--comment` as its note. `--dry-run` lists the
 * documents the move would take and what it would refuse, writing nothing.
 *
 * The workflows are the configuration's, checked as boot checks them; the
 * database is read and written through the workflows domain, which decides
 * what is stranded once for this list, the move and the `_strandedStage`
 * filter.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @module cli/commands/workflow-stranded
 * @example
 * ```bash
 * nextly workflow:stranded
 * nextly workflow:move-stranded --to drafting --as editor@example.com --comment "Legal check was retired"
 * ```
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Command } from "commander";

import { registerEntityRuntimeTables } from "../../di/register-runtime-tables";
import type { WorkflowTarget } from "../../domains/workflows/attachments";
import type {
  ConfiguredComponent,
  RegisteredWorkflow,
} from "../../domains/workflows/registry";
import {
  moveStrandedReviewStates,
  planMoveStrandedReviewStates,
  strandedReviewStates,
  type MovedStranded,
  type StrandedReviewState,
} from "../../domains/workflows/stranded-stages";
import type { Workflow } from "../../domains/workflows/types";
import { NextlyError } from "../../errors/nextly-error";
import type { FieldDefinition } from "../../schemas/dynamic-collections";
import type { CommandContext } from "../context";
import { reportDryRun, type DryRunPlan } from "../dry-run";
import { exitWithError } from "../errors";
import { issueLines } from "../errors/areas/general";
import {
  connectOrExit,
  requireDatabaseEnv,
} from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import { installRegistryResolver } from "../utils/registry-resolver";

import { commandRun } from "./command-run";

/** What both commands run on: the database, and the configuration's workflows. */
interface StrandedRun extends StrandedOptions {
  adapter: DrizzleAdapter;
  workflows: Iterable<RegisteredWorkflow>;
}

/** The scope both commands take: one collection's documents, or one Single's. */
interface StrandedOptions {
  collection?: string;
  single?: string;
}

/** The scope a command was given, with only the options it was given. */
function scopeOf(options: StrandedOptions): StrandedOptions {
  return {
    ...(options.collection !== undefined
      ? { collection: options.collection }
      : {}),
    ...(options.single !== undefined ? { single: options.single } : {}),
  };
}

/** The stranded parts, ordered by document and part. */
function runListStranded(run: StrandedRun): Promise<StrandedReviewState[]> {
  return strandedReviewStates(run.adapter, {
    workflows: run.workflows,
    ...scopeOf(run),
  });
}

/**
 * Moves the stranded parts to `to` as the person `as` names, with `comment`,
 * and answers the documents moved. Refused, moving nothing, as
 * `moveStrandedReviewStates` refuses.
 */
function runMoveStranded(
  run: StrandedRun & { to: string; as: string; comment: string }
) {
  return moveStrandedReviewStates(run.adapter, {
    workflows: run.workflows,
    ...scopeOf(run),
    to: run.to,
    as: run.as,
    comment: run.comment,
  });
}

/**
 * Loads the configuration's workflows, checked as boot checks them, connects
 * to the database and hands both to `work`, disconnecting after. A command
 * reads the components the configuration defines from their definitions; any
 * other is judged at boot.
 */
async function withStrandedRun<T>(
  options: { config?: string; cwd?: string } & StrandedOptions,
  context: CommandContext,
  work: (run: StrandedRun) => Promise<T>
): Promise<T> {
  const configResult = await loadConfig({
    // Reads the app's entities: with no configuration file it refuses rather than act on none.
    missing: "refuse",
    configPath: options.config,
    cwd: options.cwd,
  });
  const dbValidation = requireDatabaseEnv(context.logger);
  const adapter = await connectOrExit(
    {
      dialect: dbValidation.dialect,
      databaseUrl: dbValidation.databaseUrl,
    },
    context.logger
  );
  try {
    const drizzleAdapter = adapter as unknown as DrizzleAdapter;
    const workflows = await strandedRunWorkflows(drizzleAdapter, configResult);
    await installStrandedRunResolver(drizzleAdapter, workflows);
    return await work({
      adapter: drizzleAdapter,
      workflows,
      ...scopeOf(options),
    });
  } finally {
    await adapter.disconnect();
  }
}

/**
 * The workflows a stranded-parts run reads: the configuration's, checked as boot checks them, and
 * those the Schema Builder's collections and Singles name, as the database's registry holds them
 * (`judgeWorkflowsWithBuilderRows`), so a Builder collection's stranded parts are listed and moved
 * as a code one's are. The components the configuration defines are read from their definitions.
 */
export async function strandedRunWorkflows(
  adapter: DrizzleAdapter,
  configResult: {
    config: {
      collections?: readonly WorkflowTarget[];
      singles?: readonly WorkflowTarget[];
      workflows?: readonly Workflow[];
      fieldGroups?: readonly ConfiguredComponent[];
    };
    configPath?: string | null;
  }
): Promise<RegisteredWorkflow[]> {
  // Loaded when the run starts: the registry read reaches the service graph, which no command
  // loads at import.
  const { judgeWorkflowsWithBuilderRows } = await import(
    "../../di/load-dynamic-tables"
  );
  const judgement = await judgeWorkflowsWithBuilderRows(
    adapter,
    configResult.config,
    configResult.configPath ?? null,
    { components: configResult.config.fieldGroups ?? [], readRegistry: false }
  );
  return [...judgement.registered.values()];
}

/** A registry row as a command reads it to register its entity's tables. */
interface EntityRow {
  slug: string;
  tableName: string;
  fields: unknown;
  status: unknown;
  localized: unknown;
}

/** A registry's stored `fields`, from either form a driver returns. */
function storedFields(value: unknown): FieldDefinition[] {
  const parsed: unknown =
    typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(parsed) ? (parsed as FieldDefinition[]) : [];
}

/**
 * Installs the table resolver a stranded-stage command reads and writes through: the system
 * tables, and the tables of every collection and Single `workflows` are attached to, read from
 * their registry rows. A move locks each document's own row, and a command has no boot to have
 * registered those tables.
 */
export async function installStrandedRunResolver(
  adapter: DrizzleAdapter,
  workflows: Iterable<RegisteredWorkflow>
): Promise<void> {
  const attached = [...workflows];
  await installEntityTablesResolver(adapter, {
    collections: attached.flatMap(each => each.collections),
    singles: attached.flatMap(each => each.singles),
  });
}

/**
 * Installs the table resolver a command reads and writes documents through: the system tables,
 * and the tables of the collections and Singles named, read from their registry rows.
 */
export async function installEntityTablesResolver(
  adapter: DrizzleAdapter,
  entities: { collections: readonly string[]; singles: readonly string[] }
): Promise<void> {
  const schemaRegistry = installRegistryResolver(adapter);
  const { dialect } = adapter.getCapabilities();
  const registries = [
    ["dynamic_collections", [...new Set(entities.collections)]],
    ["dynamic_singles", [...new Set(entities.singles)]],
  ] as const;
  for (const [registry, slugs] of registries) {
    if (slugs.length === 0) continue;
    const rows = await adapter.select<EntityRow>(registry, {
      columns: ["slug", "tableName", "fields", "status", "localized"],
      where: { and: [{ column: "slug", op: "IN", value: [...slugs] }] },
    });
    for (const row of rows) {
      registerEntityRuntimeTables(
        schemaRegistry,
        {
          slug: row.slug,
          tableName: row.tableName,
          fields: storedFields(row.fields),
          status: Boolean(row.status),
          localized: Boolean(row.localized),
        },
        dialect
      );
    }
  }
}

/** One stranded part as a table row: its document, part, stage and workflow. */
function strandedRow(state: StrandedReviewState): string[] {
  return [
    `${state.scopeKind} ${state.scopeSlug}`,
    state.entryId,
    state.part ?? "shared",
    state.message,
    state.workflow,
  ];
}

/** The action of `nextly workflow:stranded`, loaded when it runs. */
export async function workflowStrandedAction(
  cmdOptions: StrandedOptions,
  cmd: Command
): Promise<void> {
  const { context, options } = commandRun(cmdOptions, cmd);
  try {
    context.logger.header("Stranded documents");
    const stranded = await withStrandedRun(options, context, runListStranded);
    if (stranded.length === 0) {
      context.logger.success(
        "No document is in a stage its workflow no longer has."
      );
      return;
    }
    context.logger.table(
      ["Collection", "Document", "Part", "Why", "Workflow"],
      stranded.map(strandedRow)
    );
    context.logger.info(
      "Move them with `nextly workflow:move-stranded --to <stage> --as <email> --comment <why>`."
    );
  } catch (error) {
    exitWithError(context.logger, error);
  }
}

/** What a move names besides its scope. */
interface MoveOptions {
  to: string;
  as: string;
  comment: string;
}

/** One document a move would take, as a dry run names it. */
function dryRunChange(moved: MovedStranded, to: string) {
  const { scopeKind, scopeSlug, entryId } = moved.document;
  const parts = moved.parts.map(part => part ?? "shared").join(", ");
  return {
    action: "move",
    target: `${scopeKind} ${scopeSlug} ${entryId} (${parts}) from ${moved.from.map(stage => `"${stage}"`).join(", ")} to "${to}"`,
  };
}

/**
 * The dry run of a move: the documents it would take, judged as the move judges them, or, where
 * the move would be refused, the refusal in the words the real run prints. Writes nothing.
 */
export async function strandedMoveDryRun(
  run: StrandedRun & MoveOptions
): Promise<DryRunPlan> {
  try {
    const moved = await planMoveStrandedReviewStates(run.adapter, {
      workflows: run.workflows,
      ...scopeOf(run),
      to: run.to,
      as: run.as,
      comment: run.comment,
    });
    return {
      changes: moved.map(each => dryRunChange(each, run.to)),
      notes:
        moved.length > 0
          ? [
              `Each move would be recorded as ${run.as}, with the comment, and leave its approval behind.`,
            ]
          : [],
    };
  } catch (error) {
    // A refusal is part of what the real run would do; any other failure ends the dry run too.
    if (NextlyError.is(error) && error.code === "VALIDATION_ERROR") {
      return { changes: [], refusals: issueLines(error) };
    }
    throw error;
  }
}

/** The action of `nextly workflow:move-stranded`, loaded when it runs. */
export async function workflowMoveStrandedAction(
  cmdOptions: MoveOptions & StrandedOptions & { dryRun?: boolean },
  cmd: Command
): Promise<void> {
  const { context, options } = commandRun(cmdOptions, cmd);
  try {
    context.logger.header("Move stranded documents");
    if (cmdOptions.dryRun === true) {
      const plan = await withStrandedRun(options, context, run =>
        strandedMoveDryRun({ ...run, ...cmdOptions })
      );
      reportDryRun(context.logger, plan);
      return;
    }
    const moved = await withStrandedRun(options, context, run =>
      runMoveStranded({ ...run, ...cmdOptions })
    );
    context.logger.success(
      `Moved ${moved.length} ${moved.length === 1 ? "document" : "documents"} to "${cmdOptions.to}".`
    );
  } catch (error) {
    exitWithError(context.logger, error);
  }
}
