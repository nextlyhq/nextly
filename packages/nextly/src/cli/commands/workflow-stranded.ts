/**
 * Workflow stranded commands
 *
 * Implements `nextly workflow:stranded`, which lists every part of a document
 * recorded in a stage its workflow no longer has (and that the definition
 * names nowhere for), and `nextly workflow:move-stranded`, which moves them to
 * a named stage in one transaction, recording one event per document as the
 * person the command line acts as, with `--comment` as its note. `--dry-run`
 * lists the documents the move would take and what it would refuse, writing
 * nothing.
 *
 * On a database on this machine both act as the person `nextly whoami` names:
 * the list shows only the collections and Singles that person may read, a
 * move needs their `update` permission on every collection and Single in its
 * scope, and `--as` may only name that same person, which is also what it
 * defaults to. On a database that is not on this machine `--as` names the
 * person each move is recorded as, as before.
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
 * nextly workflow:move-stranded --to drafting --comment "Legal check was retired"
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
import type { RuleContextConfig } from "../../init/code-rule-context";
import type { FieldDefinition } from "../../schemas/dynamic-collections";
import type { CommandContext } from "../context";
import { reportDryRun, type DryRunPlan } from "../dry-run";
import { exitWithError, type CliError } from "../errors";
import { issueLines } from "../errors/areas/general";
import {
  actingPersonNotPermitted,
  localOwnerExitStatus,
  moverNotLocalOwner,
} from "../errors/areas/local-owner";
import {
  entityKey,
  permittedEntities,
  unmetNeeds,
  type EntityRef,
} from "../local-owner/permitted";
import type { ActingPerson, ResolvedPerson } from "../local-owner/person";
import { runActingPerson } from "../local-owner/setup-only";
import {
  connectOrExit,
  requireDatabaseEnv,
} from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import { installRegistryResolver } from "../utils/registry-resolver";

import { commandRun } from "./command-run";

/**
 * What both commands run on: the database, the configuration's workflows, and the configuration,
 * whose access rules, closed collections and languages the person the command acts as is judged
 * by.
 */
interface StrandedRun extends StrandedOptions {
  adapter: DrizzleAdapter;
  /** A list, not a one-pass iterator: the person's check reads it, then the list or the move. */
  workflows: readonly RegisteredWorkflow[];
  config: RuleContextConfig;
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
    return await work(
      strandedRunOn(drizzleAdapter, workflows, configResult.config, options)
    );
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

/**
 * The run both commands work on, from the configuration's workflows, the access rules it declares
 * and the scope given.
 *
 * @experimental
 */
export function strandedRunOn(
  adapter: DrizzleAdapter,
  workflows: Iterable<RegisteredWorkflow>,
  config: RuleContextConfig,
  options: StrandedOptions
): StrandedRun {
  return {
    adapter,
    // Kept as a list: the registry hands a one-pass iterator, which the person's check would
    // otherwise use up before the list or the move reads it.
    workflows: [...workflows],
    config,
    ...scopeOf(options),
  };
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

/** The person the run acts as, when it resolved one: on a database on this machine. */
function actingPersonOf(
  person: ActingPerson | undefined
): ResolvedPerson | undefined {
  return person?.kind === "person" ? person : undefined;
}

/**
 * The stranded parts `person` may see: those of the collections and Singles their gate lets them
 * read, every entry of it, as the admin's Needs attention shows them. A read rule that allows
 * only some entries hides the collection here, since the list cannot narrow itself to them.
 * Every part where no person is resolved.
 *
 * @experimental
 */
export async function strandedSeenBy(
  run: StrandedRun,
  person: ResolvedPerson | undefined
): Promise<StrandedReviewState[]> {
  const stranded = await runListStranded(run);
  if (person === undefined) return stranded;
  const readable = await permittedEntities(
    run.adapter,
    person,
    "read",
    stranded.map(state => ({ kind: state.scopeKind, slug: state.scopeSlug })),
    run.config
  );
  return stranded.filter(state =>
    readable.has(entityKey({ kind: state.scopeKind, slug: state.scopeSlug }))
  );
}

/** The action of `nextly workflow:stranded`, loaded when it runs. */
export async function workflowStrandedAction(
  cmdOptions: StrandedOptions,
  cmd: Command
): Promise<void> {
  const { context, options } = commandRun(cmdOptions, cmd);
  try {
    context.logger.header("Stranded documents");
    const stranded = await withStrandedRun(options, context, run =>
      strandedSeenBy(run, actingPersonOf(runActingPerson()))
    );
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
    // `--as` is needed only where no person is acted as: a database not on this machine.
    context.logger.info(
      actingPersonOf(runActingPerson()) === undefined
        ? "Move them with `nextly workflow:move-stranded --to <stage> --as <email> --comment <why>`."
        : "Move them with `nextly workflow:move-stranded --to <stage> --comment <why>`."
    );
  } catch (error) {
    exitWithError(context.logger, error, localOwnerExitStatus(error));
  }
}

/** What a move names besides its scope. */
interface MoveOptions {
  to: string;
  /** Who each move is recorded as; on a database on this machine, the person acted as. */
  as?: string;
  comment: string;
}

/** The emails as sign-in compares them. */
function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Who a move is recorded as: the person the command line acts as on a database on this machine,
 * whom `--as` may only repeat; else the person `--as` names, or undefined where it names none.
 *
 * @experimental
 */
export function moverOf(
  given: string | undefined,
  person: ResolvedPerson | undefined
): string | undefined {
  if (person === undefined) return given;
  if (given !== undefined && !sameEmail(given, person.email)) {
    throw moverNotLocalOwner(given, person.email);
  }
  return person.email;
}

/**
 * The collections and Singles a move may reach: those its scope names, or every one a workflow
 * is attached to. Judged whole rather than by what is stranded now, so a part stranded after the
 * check is still covered by it.
 */
function moveScope(run: StrandedRun): EntityRef[] {
  if (run.collection !== undefined) {
    return [{ kind: "collection", slug: run.collection }];
  }
  if (run.single !== undefined) return [{ kind: "single", slug: run.single }];
  return [...run.workflows].flatMap(each => [
    ...each.collections.map(slug => ({ kind: "collection" as const, slug })),
    ...each.singles.map(slug => ({ kind: "single" as const, slug })),
  ]);
}

/**
 * Refuses a move by `person` unless their gate lets them update every entry of each collection
 * and Single it may reach, code rules included, before anything is read for the move or written:
 * an edit of the document is what a move is. Allowed where no person is resolved.
 *
 * @experimental
 */
export async function refuseMoveUnlessPermitted(
  run: StrandedRun,
  person: ResolvedPerson | undefined
): Promise<void> {
  if (person === undefined) return;
  const missing = await unmetNeeds(
    run.adapter,
    person,
    moveScope(run).map(entity => ({
      kind: "entity" as const,
      action: "update" as const,
      entity,
    })),
    run.config
  );
  if (missing.length > 0) {
    throw actingPersonNotPermitted(
      person.name,
      "workflow:move-stranded",
      missing
    );
  }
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
  run: Omit<StrandedRun, "config"> & MoveOptions & { as: string }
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
    // The move's preconditions, once connected and the person is known: who it is recorded as,
    // and that they may make it. A refusal of either is the real run's, and a dry run's.
    const mover = async (run: StrandedRun): Promise<string> => {
      const person = actingPersonOf(runActingPerson());
      const as = moverOf(cmdOptions.as, person);
      // Required where no person is acted as, in Commander's own words for a missing option.
      if (as === undefined) {
        cmd.error("error: required option '--as <email>' not specified");
      }
      await refuseMoveUnlessPermitted(run, person);
      return as;
    };
    if (cmdOptions.dryRun === true) {
      const plan = await withStrandedRun(options, context, async run => {
        let as: string;
        try {
          as = await mover(run);
        } catch (error) {
          if (localOwnerExitStatus(error) !== 2) throw error;
          return { changes: [], refusals: [(error as CliError).what] };
        }
        return strandedMoveDryRun({ ...run, ...cmdOptions, as });
      });
      reportDryRun(context.logger, plan);
      return;
    }
    const moved = await withStrandedRun(options, context, async run =>
      runMoveStranded({ ...run, ...cmdOptions, as: await mover(run) })
    );
    context.logger.success(
      `Moved ${moved.length} ${moved.length === 1 ? "document" : "documents"} to "${cmdOptions.to}".`
    );
  } catch (error) {
    exitWithError(context.logger, error, localOwnerExitStatus(error));
  }
}
