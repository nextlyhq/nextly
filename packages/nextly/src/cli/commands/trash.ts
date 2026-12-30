/**
 * `nextly trash list`, `nextly trash restore` and `nextly trash empty`.
 *
 * Each runs only against a database on this machine: one that is not is
 * refused before anything is read, as the run path refuses it
 * (`operations/run/cli.ts`), exit 2. It starts the application from its
 * `nextly.config.ts`, in this process, on the connection where the command
 * line's gate settled who it acts as (the local owner), and goes through the
 * Direct API's `trash` namespace as that person, never as trusted code. So it
 * is held to exactly the checks REST makes (`domains/trash/trash-service`):
 * the list shows only the collections whose deleted entries the person may
 * read; a restore reads the record, then needs `restore-<collection>` before
 * it writes; emptying needs `empty-<collection>`. A refusal names the
 * permission, changes nothing, and ends with exit 2. A restore puts an entry
 * back exactly as the admin's would: its rows in every language, its history
 * event, and the site's created event marked as a restore. The application is
 * shut down when the command ends.
 *
 * It serves the definitions the database stores and writes none: every start
 * here is `plan-only`, so a project whose code differs from the site's changes
 * nothing by listing. A restore and an emptying first compare the collections
 * they are about to change with the code, those of the entries a deletion took
 * with it included, and the field groups those collections use, and refuse
 * where the fields differ.
 *
 * A restore that finds a unique value taken since (another entry took the
 * slug) names it, writes nothing, and ends saying to free it and run the
 * restore again.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @experimental
 * @module cli/commands/trash
 * @example
 * ```bash
 * nextly trash list
 * nextly trash list --limit 20 --after <cursor>
 * nextly trash restore 6f1c…
 * nextly trash empty --collection posts
 * ```
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Command } from "commander";

import { buildUserContext } from "../../auth/user-context";
import type { Nextly } from "../../direct-api/nextly";
import type { UserContext } from "../../domains/collections/services/collection-types";
import type {
  NotPutBack,
  TrashConflict,
} from "../../domains/trash/restore-entry";
import { NextlyError } from "../../errors/nextly-error";
import { createContext, type CommandContext } from "../context";
import { databaseText } from "../database-target";
import { reportDryRun, type DryRunChange } from "../dry-run";
import { runDatabaseTarget } from "../environment";
import { CliError, exitWithError, failWithError } from "../errors";
import {
  actingPersonNotPermitted,
  localOwnerExitStatus,
} from "../errors/areas/local-owner";
import {
  operationLiveDatabaseRefused,
  operationNeedsPerson,
  operationOutsideProject,
} from "../errors/areas/operations";
import type { ResolvedPerson } from "../local-owner/person";
import { runGateAnswer } from "../local-owner/setup-only";
import { projectOutsideRun } from "../project-folder";
import { createCliAdapter } from "../utils/adapter";
import { databaseEnvOrThrow } from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";

/** The longest stored value a line of output shows. */
const MAX_SHOWN = 120;

/**
 * A stored value as one printable line: a label is content someone typed, and
 * a newline or a terminal escape in it would split a row or act on the
 * operator's terminal.
 */
function printable(value: unknown): string {
  const text = asText(value);
  const line = Array.from(text, char => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : char;
  })
    .join("")
    .replace(/ {2,}/g, " ")
    .trim();
  return line.length > MAX_SHOWN ? `${line.slice(0, MAX_SHOWN - 1)}…` : line;
}

/** A stored value as text: a scalar as itself, anything else as JSON. */
function asText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return `${value}`;
  }
  return JSON.stringify(value) ?? "";
}

/** A trash command, by the words that name it after `nextly`. */
type TrashCommand = "trash list" | "trash restore" | "trash empty";

/**
 * Refuses a run whose database is not on this machine, before anything is
 * read: the run path's own rule, read from the same reading of the run's
 * database, and its own refusal. On this machine a command acts as its local
 * owner; a live site's trash is reached through its admin or REST, as the
 * person signed in there.
 */
function refuseLiveDatabase(command: TrashCommand): void {
  const database = runDatabaseTarget();
  if (
    database !== undefined &&
    database.kind !== "none" &&
    database.place === "live"
  ) {
    throw operationLiveDatabaseRefused(
      command.split(" "),
      databaseText(database),
      false
    );
  }
}

/**
 * The person the command line's gate settled for this run. Any other answer
 * is refused rather than run as trusted code: before any administrator
 * exists the gate has already refused a command on the site's data, and a
 * gate that did not run has settled no one.
 */
function actingPerson(command: TrashCommand): ResolvedPerson {
  const gate = runGateAnswer();
  if (gate.kind === "person") return gate.person;
  throw operationNeedsPerson(command.split(" "));
}

/**
 * `person` as the trash judges a caller, built as REST builds a signed-in
 * caller (`buildUserContext`), with their role slugs, so a code-defined rule
 * judges them as it judges their request in the admin.
 */
async function callerOf(person: ResolvedPerson): Promise<UserContext> {
  const { resolveRoleSlugs } = await import("../../services/lib/permissions");
  const roles = await resolveRoleSlugs({
    userId: person.userId,
    roles: [],
    authMethod: "session",
  });
  return buildUserContext({
    id: person.userId,
    name: person.name,
    email: person.email,
    roles,
  });
}

/**
 * `error`, where the trash refused the person for want of a permission it
 * names, as the command line's refusal naming it (exit 2); any other error
 * as it is.
 */
function namingPermission(
  error: unknown,
  person: ResolvedPerson,
  command: TrashCommand
): unknown {
  if (!NextlyError.is(error) || error.code !== "FORBIDDEN") return error;
  const data = error.publicData as { permission?: unknown } | undefined;
  return typeof data?.permission === "string"
    ? actingPersonNotPermitted(person.name, command, [data.permission])
    : error;
}

/** The trash, as the person a command acts as reaches it. */
interface TrashAsPerson {
  /**
   * Refuses, changing nothing, where the project's code describes one of the
   * collections these items hold entries of, or a field group one uses,
   * differently than the database does.
   */
  assertCodeDescribes: (
    items: readonly Pick<ListedItem, "id" | "scopeSlug">[]
  ) => Promise<void>;
  /** The Direct API, checked as the person. */
  nextly: Nextly;
  /** The person, as every call names its caller. */
  user: UserContext;
}

/**
 * The collections these trashed items hold entries of: each item's own, and
 * those of the entries its deletion took with it, which are restored and
 * removed for good with it. One gone since is left out: nothing of it is left
 * to compare, and the trash itself refuses to restore into it.
 */
async function collectionsIn(
  adapter: DrizzleAdapter,
  items: readonly Pick<ListedItem, "id" | "scopeSlug">[]
): Promise<Set<string>> {
  const [{ deletedWithOf }, { collectionsNowOf }] = await Promise.all([
    import("../../domains/trash/trash-records"),
    import("../../domains/trash/collections-now"),
  ]);
  const taken = await deletedWithOf(
    adapter,
    items.map(item => item.id)
  );
  const now = await collectionsNowOf([...taken.values()].flat());
  const slugs = new Set(items.map(item => item.scopeSlug));
  for (const collection of now.values()) {
    if (collection !== undefined) slugs.add(collection.slug);
  }
  return slugs;
}

/**
 * Start the application from its configuration on the connection where the
 * command line's gate settled who the run acts as, run `work` as that person,
 * then stop it. A database not on this machine is refused before anything is
 * read. It starts plan-only, a dry run or not: the start writes nothing of its
 * own, and what `work` changes is all that changes.
 */
async function withTrashAs<T>(
  context: CommandContext,
  command: TrashCommand,
  work: (trash: TrashAsPerson) => Promise<T>
): Promise<T> {
  // The database settings were read in the folder the run was run in: from
  // another project's, its configuration would work on this folder's
  // database. Refused before anything is read, as the run path refuses it.
  const outside = projectOutsideRun(context.options.cwd);
  if (outside !== undefined) {
    throw operationOutsideProject(
      command.split(" "),
      outside.project,
      outside.ranIn
    );
  }
  refuseLiveDatabase(command);
  const loaded = await loadConfig({
    // Reads the app's entities: with no configuration file it refuses rather
    // than act on none.
    missing: "refuse",
    configPath: context.options.config,
    cwd: context.options.cwd,
  });
  const database = databaseEnvOrThrow();
  // The gate settles who the run acts as at this first connection, or ends
  // the run with its refusal.
  const adapter = (await createCliAdapter({
    dialect: database.dialect,
    databaseUrl: database.databaseUrl,
  })) as unknown as DrizzleAdapter;
  try {
    const person = actingPerson(command);
    const [
      { withBootedPlugins },
      { getEventBus },
      { LOCAL_SITE },
      { assertCodeDescribesCollections },
    ] = await Promise.all([
      import("./plugin-hook-boot"),
      import("../../events/event-bus"),
      import("../../operations/run/local-site"),
      import("./media-reindex-definitions"),
    ]);
    const cause = Symbol(command);
    try {
      // Started from the config as the app wrote it (`appConfig`), with
      // migrations off, as every command that starts the runtime keeps them:
      // a trash command changes no schema.
      const { value } = await withBootedPlugins(
        {
          appConfig: loaded.appConfig,
          pluginConsent: loaded.pluginConsent,
          adapter,
          logger: context.logger,
          projectRoot: loaded.projectRoot,
          mode: "plan-only",
          running: { name: `\`nextly ${command}\``, logContext: { command } },
        },
        cause,
        () =>
          getEventBus().runCaused(cause, async () =>
            work({
              // The run path's own handle for a person: checked, never
              // trusted.
              nextly: LOCAL_SITE.forAccess({
                kind: "person",
                person: { id: person.userId, name: person.name },
              }).nextly,
              user: await callerOf(person),
              assertCodeDescribes: async items =>
                assertCodeDescribesCollections(
                  loaded.config,
                  adapter,
                  context.logger,
                  await collectionsIn(adapter, items)
                ),
            })
          )
      );
      return value;
    } catch (error) {
      throw namingPermission(error, person, command);
    }
  } finally {
    await adapter.disconnect().catch(() => {});
  }
}

/**
 * The exit status a trash command ends `error` with: 2 for a refusal that
 * names something to fix first (another project's folder, a database not on
 * this machine, code that is not the database's, no person to act as, the
 * gate's refusals, a permission the person lacks), else 1.
 */
function exitStatusOf(error: unknown): 1 | 2 {
  // The trash refusing a collection whose permission a workflow's step made
  // first: fixed by renaming that step, so a refusal.
  if (
    NextlyError.is(error) &&
    error.code === "TRASH_PERMISSION_HELD_BY_ANOTHER"
  ) {
    return 2;
  }
  if (
    error instanceof CliError &&
    (error.code === "CODE_DIFFERS_FROM_DATABASE" ||
      error.code === "OPERATION_LIVE_DATABASE_REFUSED" ||
      error.code === "OPERATION_OUTSIDE_PROJECT" ||
      error.code === "OPERATION_NEEDS_PERSON")
  ) {
    return 2;
  }
  return localOwnerExitStatus(error);
}

/** Who deleted an item, as a line names them. */
function deletedBy(item: {
  trashedByKind: string | null;
  trashedByName: string | null;
  trashedById: string | null;
}): string {
  if (item.trashedByName) return printable(item.trashedByName);
  if (item.trashedByKind === "apiKey")
    return `API key ${printable(item.trashedById)}`;
  if (item.trashedByKind === "user") return printable(item.trashedById);
  return item.trashedByKind === "principal" ? "a site member" : "the system";
}

/** A positive whole number from an option, or the refusal naming it. */
function wholeNumber(
  option: string,
  value: string | undefined,
  fallback: number
): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw NextlyError.validation({
      errors: [
        {
          path: option,
          code: "invalid",
          message: `--${option} takes a whole number from 1.`,
        },
      ],
    });
  }
  return number;
}

/** The options `nextly trash list` takes. */
interface TrashListOptions {
  collection?: string;
  limit?: string;
  after?: string;
}

/**
 * `nextly trash list` as typed again for its next page: its words, then the
 * options given but `--after`, so the line can be run as it is.
 */
function nextPageLine(options: TrashListOptions, next: string): string {
  const words = ["nextly", "trash", "list"];
  if (options.collection !== undefined) {
    words.push("--collection", printable(options.collection));
  }
  if (options.limit !== undefined) words.push("--limit", options.limit);
  return `${words.join(" ")} --after ${next}`;
}

/** Execute `nextly trash list`. */
export async function runTrashListCommand(
  options: TrashListOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  logger.header("Deleted entries");
  await withTrashAs(context, "trash list", async ({ nextly, user }) => {
    const page = await nextly.trash.list({
      user,
      ...(options.collection === undefined
        ? {}
        : { collection: options.collection }),
      limit: wholeNumber("limit", options.limit, 20),
      // The command line's own `--after <cursor>`, as every list's next-page
      // line names it, is the trash's `before`: the list is newest first, so
      // the next page holds the entries trashed before the last one shown.
      ...(options.after === undefined ? {} : { before: options.after }),
    });
    if (page.items.length === 0 && options.after === undefined) {
      logger.info("The trash is empty.");
      return;
    }
    logger.table(
      [
        "Id",
        "Collection",
        "Entry",
        "Deleted by",
        "Deleted",
        "Removed for good",
      ],
      page.items.map(item => [
        printable(item.itemId),
        printable(item.scopeSlug),
        printable(item.label ?? ""),
        deletedBy(item),
        item.trashedAt.toISOString(),
        item.purgeAt.toISOString(),
      ])
    );
    // How many of how many, and the command for the next page where there
    // is one, as every list from the operation list ends.
    const shown = `${page.items.length} of ${page.meta.total}.`;
    const next = page.meta.nextBefore;
    logger.info(
      next === undefined
        ? `${shown} Bring one back with \`nextly trash restore <id>\`.`
        : `${shown} Next page: \`${nextPageLine(options, next)}\``
    );
  });
}

/** A conflict as a line names it. */
function conflictLine(conflict: TrashConflict): string {
  const where =
    conflict.locale === undefined ? "" : ` (${printable(conflict.locale)})`;
  // A value behind a field read rule is not answered, so not named.
  const value =
    conflict.value === undefined
      ? "its value"
      : `"${printable(conflict.value)}"`;
  return `${printable(conflict.field)}${where}: ${value} is taken by another entry`;
}

/** What a restore could not put back as it was, said plainly. */
function reportNotPutBack(
  logger: CommandContext["logger"],
  notPutBack: NotPutBack | undefined
): void {
  if (notPutBack === undefined) return;
  if (notPutBack.links > 0) {
    logger.warn(
      `${notPutBack.links} link(s) to or from entries deleted since were not put back.`
    );
  }
  for (const field of notPutBack.relationsCleared) {
    logger.warn(
      `${printable(field)} pointed at an entry deleted since, and is empty now.`
    );
  }
  // A release would have published it; it came back a draft instead.
  for (const release of notPutBack.releases) {
    logger.warn(
      release.cancelled
        ? `Release "${printable(release.title)}" held only this entry, and is cancelled.`
        : `Taken out of release "${printable(release.title)}", which would have published it.`
    );
  }
}

/** A trashed item as a dry run lists it. */
interface ListedItem {
  /** Its trash record's own id. */
  id: string;
  itemId: string;
  scopeSlug: string;
  label: string | null;
  /**
   * How many entries its deletion took with it, which go for good with it, in
   * collections this person may read.
   */
  deletedWith?: number;
  /** That it took others besides, in collections this person may not read. */
  deletedWithMore?: true;
}

/**
 * The entries an item's deletion took with it, which an emptying removes with
 * it, named: counted where this person may read them, and said to be more
 * where there are others besides.
 */
function withTaken(item: ListedItem): string {
  const count = item.deletedWith ?? 0;
  const more = item.deletedWithMore === true;
  if (count === 0) {
    return more ? ", and entries deleted with it," : "";
  }
  const counted = count === 1 ? "1 entry" : `${count} entries`;
  return more
    ? `, and ${counted} deleted with it, and more,`
    : `, and ${counted} deleted with it,`;
}

/** A trashed item as a dry run's line names it. */
function itemTarget(item: ListedItem): string {
  const label = item.label ? ` "${printable(item.label)}"` : "";
  return `${printable(item.scopeSlug)} entry ${printable(item.itemId)}${label}`;
}

/**
 * The entry a restore of `id` would bring back, refused as the restore is, and
 * where the project's code describes its collection differently.
 */
async function restorable(
  { nextly, user, assertCodeDescribes }: TrashAsPerson,
  id: string,
  collection: string | undefined
): Promise<ListedItem> {
  const { item } = await nextly.trash.restore({
    user,
    id,
    ...(collection === undefined ? {} : { collection }),
    describe: true,
  });
  await assertCodeDescribes([item]);
  return item;
}

/**
 * `nextly trash restore --dry-run`: the entry the restore would bring back,
 * answered by the trash as the restore itself decides it (`describe`), so a
 * refusal is the real run's: an entry not in the trash for this person, an
 * id two collections trashed, or `restore-<collection>` not held. Whether a
 * value it held is taken since is found by the real run, which names it and
 * writes nothing.
 */
async function dryRunRestore(
  trash: TrashAsPerson,
  id: string,
  collection: string | undefined,
  logger: CommandContext["logger"]
): Promise<void> {
  const item = await restorable(trash, id, collection);
  reportDryRun(logger, {
    changes: [{ action: "restore", target: itemTarget(item) }],
    notes: [
      "A published entry comes back as a draft.",
      "Whether a value it held is taken by another entry since is checked by the real run, which names it and writes nothing.",
    ],
  });
}

/** Execute `nextly trash restore`. */
export async function runTrashRestoreCommand(
  id: string,
  options: { collection?: string; dryRun?: boolean },
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  logger.header("Restore a deleted entry");
  const dryRun = options.dryRun === true;
  await withTrashAs(context, "trash restore", async trash => {
    if (dryRun) {
      await dryRunRestore(trash, id, options.collection, logger);
      return;
    }
    // The record is read first, as the person may see it; then
    // `restore-<collection>` is asked, and the code compared, before anything
    // is written.
    const { id: trashId } = await restorable(trash, id, options.collection);
    // By its trash record, not its own id again: the record compared, never
    // another one trashed under that id since.
    const { item: result } = await trash.nextly.trash.restore({
      user: trash.user,
      trashId,
    });
    if (result.restored) {
      logger.success(
        `Restored ${printable(result.id)} to ${printable(result.collection)}, as a draft where it had been published.`
      );
      reportNotPutBack(logger, result.notPutBack);
      return;
    }
    for (const conflict of result.conflicts) {
      logger.warn(conflictLine(conflict));
    }
    const again = `nextly trash restore ${printable(id)}`;
    logger.info(
      `Nothing was restored. Free each value named (change it on the entry that holds it now), then run \`${again}\` again.`
    );
    // In the error shape every command ends with, its run left to end.
    failWithError(
      logger,
      new CliError("INPUT_REFUSED", {
        what: "Nothing was restored: a value it held is taken by another entry.",
        why: "Each value named above must be unique, and another entry has it now.",
        next: `Free each value named, then run \`${again}\` again.`,
      })
    );
  });
}

/** Execute `nextly trash empty`. */
export async function runTrashEmptyCommand(
  options: { collection?: string; dryRun?: boolean },
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  logger.header("Empty the trash");
  const dryRun = options.dryRun === true;
  await withTrashAs(context, "trash empty", async trash => {
    // What the emptying would remove, as the trash decides it for this
    // person (`describe`): the collections they may empty alone, and the
    // real run's refusal where they name one they may not.
    const {
      item: { removed: would },
    } = await trash.nextly.trash.empty({
      user: trash.user,
      ...(options.collection === undefined
        ? {}
        : { collection: options.collection }),
      describe: true,
    });
    await trash.assertCodeDescribes(would);
    if (dryRun) {
      const changes: DryRunChange[] = would.map(item => ({
        action: "remove",
        target: `${itemTarget(item)}${withTaken(item)} for good`,
      }));
      reportDryRun(logger, { changes });
      return;
    }
    // Exactly the records compared: one deleted since stays in the trash, its
    // collection not compared with the code.
    const {
      item: { removed },
    } = await trash.nextly.trash.empty({
      user: trash.user,
      ...(options.collection === undefined
        ? {}
        : { collection: options.collection }),
      ids: would.map(record => record.id),
    });
    logger.success(
      removed.length === 1
        ? "Removed 1 entry for good."
        : `Removed ${removed.length} entries for good.`
    );
  });
}

/** The action of `nextly trash list`, loaded when it runs. */
export async function trashListAction(
  options: TrashListOptions,
  cmd: Command
): Promise<void> {
  const context = createContext(cmd.optsWithGlobals());
  try {
    await runTrashListCommand(options, context);
  } catch (error) {
    exitWithError(context.logger, error, exitStatusOf(error));
  }
}

/** The action of `nextly trash restore`, loaded when it runs. */
export async function trashRestoreAction(
  id: string,
  options: { collection?: string; dryRun?: boolean },
  cmd: Command
): Promise<void> {
  const context = createContext(cmd.optsWithGlobals());
  try {
    await runTrashRestoreCommand(id, options, context);
  } catch (error) {
    exitWithError(context.logger, error, exitStatusOf(error));
  }
}

/** The action of `nextly trash empty`, loaded when it runs. */
export async function trashEmptyAction(
  options: { collection?: string; dryRun?: boolean },
  cmd: Command
): Promise<void> {
  const context = createContext(cmd.optsWithGlobals());
  try {
    await runTrashEmptyCommand(options, context);
  } catch (error) {
    exitWithError(context.logger, error, exitStatusOf(error));
  }
}
