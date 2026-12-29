import { realpathSync } from "node:fs";
import path from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import type { Command } from "commander";

import {
  storedKeysOn,
  collectionsSharingMediaPlace,
  findOrphanThumbnails,
  mediaPlaceIsExclusive,
  type MediaReferences,
  type ReferencedNow,
  ORPHAN_MIN_AGE_MS,
  removeOrphanThumbnails,
  type OrphanRemoval,
} from "../../domains/media/orphan-thumbnails";
import {
  errorForLog,
  storedPathForLog,
} from "../../domains/media/remove-stored-files";
import {
  retiredSizesReader,
  type RetiredSizesReader,
} from "../../domains/media/retired-image-sizes-store";
import {
  storedFilesOf,
  type MediaFilesRecord,
} from "../../domains/media/stored-files";
import type { ReindexUsageResult } from "../../domains/media/usage/reindex-usage";
import {
  initializeMediaStorage,
  type MediaStorage,
} from "../../storage/storage";
import type { IStorageAdapter } from "../../storage/types";
import { createContext } from "../context";
import { reportDryRun, type DryRunPlan } from "../dry-run";
import { plannedOrRefused } from "../dry-run-refusal";
import { environmentFilesRead, readFurtherEnvironment } from "../environment";
import { exitWithError, printCliError, type CliError } from "../errors";
import {
  mediaApplyOutsideProject,
  mediaConfigOutsideProject,
  mediaReindexOutsideProject,
  mediaStorageUnlistable,
  mediaThumbnailsNotRemoved,
} from "../errors/areas/commands";
import {
  createCliAdapter,
  openCommandAdapter,
  type CLIDatabaseAdapter,
} from "../utils/adapter";
import { databaseEnvOrThrow } from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import type { Logger } from "../utils/logger";
import { installRegistryResolver } from "../utils/registry-resolver";

export type { MediaReferences };

/** The project's configuration, as `loadConfig` answers it. */
type LoadedConfig = Awaited<ReturnType<typeof loadConfig>>;

/** What counts as a media item referring to a file. */
interface ReferenceOptions {
  /**
   * Whether the size files an item's retired `sizes` names count. They do for
   * every question but one: `nextly media remove-sizes` removes exactly those
   * files, so it asks only which a media item uses as an original or a
   * thumbnail, and leaves the column out.
   */
  withRetiredSizes?: boolean;
  /**
   * The reader of the retired sizes, shared by scans that run together (a
   * listing and the rechecks after it), so the column's provenance is asked
   * once for all of them. One of its own per scan when absent.
   */
  retiredSizes?: RetiredSizesReader;
}

/** The reader a scan reads the retired sizes through, or none when they do not count. */
function sizesReaderFor(
  adapter: Pick<DrizzleAdapter, "getDrizzle" | "dialect">,
  options: ReferenceOptions
): RetiredSizesReader | undefined {
  if (options.withRetiredSizes === false) return undefined;
  return (
    options.retiredSizes ??
    retiredSizesReader(adapter.getDrizzle(), adapter.dialect)
  );
}

/**
 * Every stored path a media item refers to, read a page of items at a time:
 * the one answer a delete uses for what an item's files are.
 *
 * Paged by id, each page starting after the last id read, not by offset: an
 * item deleted from an earlier page while this reads would move every later
 * item one place up, and a page read by offset would then skip one still
 * there, whose thumbnail would read as left behind.
 */
export async function referencedStoredPaths(
  adapter: Pick<DrizzleAdapter, "select" | "getDrizzle" | "dialect">,
  options: ReferenceOptions = {}
): Promise<MediaReferences> {
  const referenced = new Set<string>();
  const unlocated: string[] = [];
  const limit = 500;
  // One reader for every page: whether the column is the retired one is
  // asked once per scan, not once per page.
  const readSizes = sizesReaderFor(adapter, options);
  let after: string | undefined;
  for (;;) {
    const rows = await adapter.select<MediaFilesRecord & { id: string }>(
      "media",
      {
        ...(after === undefined
          ? {}
          : { where: { and: [{ column: "id", op: ">", value: after }] } }),
        orderBy: [{ column: "id", direction: "asc" }],
        limit,
      }
    );
    // The retired `sizes` column is not in the Drizzle definition the select
    // reads through: an item's size files count as referenced while it has
    // them, read from the column for as long as the database has it.
    const sizes =
      readSizes === undefined
        ? new Map<string, unknown>()
        : await readSizes(rows.map(row => row.id));
    for (const row of rows) {
      const files = storedFilesOf({ ...row, sizes: sizes.get(row.id) });
      for (const path of files.paths) referenced.add(path);
      unlocated.push(...files.unlocated);
    }
    if (rows.length < limit) return { paths: referenced, unlocated };
    after = rows[rows.length - 1].id;
  }
}

/**
 * Which of a batch of files a media item refers to now, read afresh from
 * the whole media table, as the listing reads it (`referencedStoredPaths`),
 * once per batch rather than once per file. `null`, so nothing more is
 * removed, when the table cannot be read, or when an item has come to have
 * a thumbnail whose stored location its record does not show: by a URL
 * under any name, it may refer to any listed file.
 *
 * Paths are compared as `storage` tells its files apart (`storedKeysOn`):
 * exactly where it keeps keys as written, where an item naming
 * `media/x.webp` does not use `media//x.webp`.
 */
export function referencedNowIn(
  adapter: Pick<DrizzleAdapter, "select" | "getDrizzle" | "dialect">,
  storage: Pick<IStorageAdapter, "getType">,
  options: ReferenceOptions = {}
): ReferencedNow {
  const keys = storedKeysOn(storage.getType());
  // One reader for every recheck, so the column's provenance is asked once
  // across them all rather than once per batch.
  const shared: ReferenceOptions = {
    ...options,
    retiredSizes: sizesReaderFor(adapter, options),
  };
  return async paths => {
    let now: MediaReferences;
    try {
      now = await referencedStoredPaths(adapter, shared);
    } catch (error) {
      console.warn(
        "[media orphans] Could not read what media items refer to:",
        errorForLog(error)
      );
      return null;
    }
    if (now.unlocated.length > 0) return null;
    const referenced = new Set([...now.paths].map(keys.path));
    return new Set(paths.filter(path => referenced.has(keys.path(path))));
  };
}

/**
 * Lists the media storage's left-behind upload-time thumbnails and, with
 * `apply`, removes them, naming each one removed and each one not. Says what
 * it did through `say`, and returns the exit code: 0, or 1 when the storage
 * cannot be listed or a removal failed.
 */
export async function mediaOrphans(options: {
  storage: IStorageAdapter;
  prefix?: string;
  /** Whether media's place in the storage is its own. */
  exclusive: boolean;
  /** The collections that keep media's place from being its own. */
  sharedWith?: readonly string[];
  referenced: () => Promise<MediaReferences>;
  /** Whether an item refers to a listed file now, asked just before its removal. */
  referencedNow: ReferencedNow;
  apply: boolean;
  say: (line: string) => void;
  /**
   * Says why the run fails, when it does, as the command's error. Without it the reason is
   * said through `say` with the rest.
   */
  fail?: (error: CliError) => void;
  now?: Date;
}): Promise<number> {
  const { storage, say, apply, fail } = options;
  // Before the media table is read: a storage that cannot list its files
  // cannot be searched, however its records read.
  if (!storage.list) return sayUnlistable(storage, say, fail);
  const references = await options.referenced();
  // A thumbnail in use that no path here can match may be any listed file,
  // so where there is one nothing is removed: the matches are listed.
  const unlocated = references.unlocated.length;
  const search = await findOrphanThumbnails(storage, {
    referenced: references.paths,
    prefix: options.prefix,
    exclusive: options.exclusive && unlocated === 0,
    now: options.now,
  });
  if (!search.listable) return sayUnlistable(storage, say, fail);
  const hours = ORPHAN_MIN_AGE_MS / 3_600_000;
  if (search.tooRecent > 0) {
    say(
      `${search.tooRecent} unreferenced thumbnail(s) were stored less than ${hours} hour(s) ago, or at a time the storage does not say, and are left: they may belong to an upload still in progress.`
    );
  }
  sayUnconfirmed(search.unconfirmed, {
    storage,
    unlocated,
    sharedWith: options.sharedWith ?? [],
    say,
  });
  if (search.orphans.length === 0) {
    if (search.unconfirmed.length === 0) {
      say("No left-behind thumbnails found.");
    }
    return 0;
  }
  if (!apply) {
    say(
      `${search.orphans.length} left-behind thumbnail(s), which no media item refers to:`
    );
    for (const path of search.orphans) say(`  ${storedPathForLog(path)}`);
    say("Nothing was changed. Run again with --apply to remove them.");
    return 0;
  }
  const result = await removeOrphanThumbnails(
    storage,
    search.orphans,
    options.referencedNow
  );
  sayRemoval(result, say, fail);
  return result.failed.length > 0 || result.stopped.length > 0 ? 1 : 0;
}

/** Says the storage cannot be searched, and answers the exit code, 1. */
function sayUnlistable(
  storage: IStorageAdapter,
  say: (line: string) => void,
  fail: ((error: CliError) => void) | undefined
): number {
  if (fail) {
    fail(mediaStorageUnlistable(storage.getType()));
    return 1;
  }
  say(
    `The media storage (${storage.getType()}) cannot list its files, so it cannot be searched for left-behind thumbnails. Nothing was changed.`
  );
  return 1;
}

/**
 * The unreferenced thumbnails nothing shows are media's, listed for the site
 * to check and left as they are even with --apply: by key, which tells apart
 * files uploaded under one name, and by that name where there is one.
 */
function sayUnconfirmed(
  unconfirmed: ReadonlyArray<{ path: string; name?: string }>,
  context: UnconfirmedContext
): void {
  if (unconfirmed.length === 0) return;
  const named = unconfirmed.some(file => file.name !== undefined);
  context.say(
    `${unconfirmed.length} unreferenced thumbnail(s) that nothing shows are media's. ${whyUnconfirmed(named, context)} They are left as they are, even with --apply; check each and remove the ones that are media's by hand:`
  );
  for (const { path, name } of unconfirmed) {
    context.say(
      name === undefined
        ? `  ${storedPathForLog(path)}`
        : `  ${storedPathForLog(path)} (uploaded as ${name})`
    );
  }
}

interface UnconfirmedContext {
  storage: IStorageAdapter;
  /** How many thumbnails in use have no stored location the record shows. */
  unlocated: number;
  /** The collections that keep media's place from being its own. */
  sharedWith: readonly string[];
  say: (line: string) => void;
}

/** Why the listed files are not shown to be media's, and what would. */
function whyUnconfirmed(
  named: boolean,
  { storage, unlocated, sharedWith }: UnconfirmedContext
): string {
  if (named) {
    return `The media storage (${storage.getType()}) keeps no folders, so another uploader to it can give a file the same name.`;
  }
  if (unlocated > 0) {
    return `${unlocated} media item(s) have a thumbnail whose stored location cannot be worked out from the record, so any of these may be one still in use.`;
  }
  if (sharedWith.length > 0) {
    const one = sharedWith.length === 1;
    return `Media's storage place is not its own: ${sharedWith.join(", ")} also use${one ? "s" : ""} it, or ha${one ? "s" : "ve"} no prefix, so a file of the same form there may not be media's. Give each of them a \`prefix\` of its own in the storage config to have later runs remove them.`;
  }
  return "The media collection has no storage prefix of its own, so another collection or upload can store a file of the same form in the same place. Set a `prefix` for media in its storage config to have later runs remove them.";
}

/**
 * What --apply did with each listed thumbnail. With `fail`, the files left
 * behind are named in the run's error, after the count, rather than among
 * the lines said.
 */
function sayRemoval(
  result: OrphanRemoval,
  say: (line: string) => void,
  fail?: (error: CliError) => void
): void {
  // A listed path can be a signed URL: printed without what can carry its
  // secret, as every path here is.
  for (const path of result.removed) say(`Removed ${storedPathForLog(path)}`);
  for (const path of result.kept) {
    say(`Kept ${storedPathForLog(path)}: a media item refers to it now.`);
  }
  const notRemoved = result.failed.map(
    // What the storage said can quote a signed URL or a token.
    ({ path, error }) =>
      `Could not remove ${storedPathForLog(path)}: ${errorForLog(error)}`
  );
  if (result.stopped.length > 0) {
    notRemoved.push(
      `Stopped before ${result.stopped.length} file(s): whether a media item refers to them could not be checked just before their removal. They are left as they are; run again to list them.`
    );
  }
  if (!fail) for (const line of notRemoved) say(line);
  say(
    `${result.removed.length} removed, ${result.kept.length} kept, ${result.failed.length} not removed.`
  );
  if (fail && notRemoved.length > 0) {
    fail(
      mediaThumbnailsNotRemoved(
        result.failed.length + result.stopped.length,
        notRemoved
      )
    );
  }
}

/**
 * How a command that changes the project's database refuses to run where it
 * cannot tell that the database and the config are the project's: from
 * another directory, and with a config from outside the project.
 */
interface ProjectGuard {
  outsideProject(cwd: string): CliError;
  configOutsideProject(configPath: string, cwd: string): CliError;
}

/**
 * `nextly media orphans --apply` and `nextly media remove-sizes --apply`,
 * which remove files.
 */
const MEDIA_APPLY: ProjectGuard = {
  outsideProject: mediaApplyOutsideProject,
  configOutsideProject: mediaConfigOutsideProject,
};

/**
 * `nextly media make-thumbnails` without `--dry-run`, which stores files and
 * records them on media items: refused from outside the project as `--apply`
 * is, in its own words.
 */
const MAKE_THUMBNAILS_RUN = {
  ran: "nextly media make-thumbnails was run",
  to: "make its thumbnails",
};
const MAKE_THUMBNAILS: ProjectGuard = {
  outsideProject: cwd => mediaApplyOutsideProject(cwd, MAKE_THUMBNAILS_RUN),
  configOutsideProject: (configPath, cwd) =>
    mediaConfigOutsideProject(configPath, cwd, MAKE_THUMBNAILS_RUN),
};

/** `nextly media reindex-usage`, which rebuilds the database's usage record. */
const REINDEX_USAGE: ProjectGuard = {
  outsideProject: cwd => mediaReindexOutsideProject(cwd),
  configOutsideProject: (configPath, cwd) =>
    mediaReindexOutsideProject(cwd, configPath),
};

/**
 * Makes the project --cwd names the process's directory, and throws the
 * command's error when it may not go on. From inside the project: a storage factory in the
 * config, such as a local-disk plugin given a relative path, resolves that
 * path when the config loads, against the process's directory.
 *
 * The database settings were read before --cwd: from the environment files
 * where the CLI was run, from the shell or from a parent process, and may be
 * another project's. So from another directory a command with a `guard`, one
 * that changes the database or what it describes, is refused, and a listing
 * warns naming each environment file the run read there; the project's own
 * environment files, the ones Next.js reads for the run's mode, set what
 * nothing has set yet.
 */
function enterProject(
  cwd: string,
  guard: ProjectGuard | null,
  logger: Logger
): void {
  const ranIn = process.cwd();
  if (cwd !== ranIn) {
    // The database settings may come from another project's `.env`, from
    // the shell or from a parent process, none of which a `.env` loaded now
    // replaces: nothing ties them to this project, so nothing is changed.
    if (guard) throw guard.outsideProject(cwd);
    // Every file the run read, as the entry point's environment step recorded
    // it, not a guess at which of them exist.
    const loaded = environmentFilesRead();
    if (loaded.length > 0) {
      logger.warn(
        `The environment was read from ${loaded.join(", ")}, not from ${cwd}, so the database it names may be another project's.`
      );
    }
    // The project's own files, read as the CLI reads the folder it runs in.
    readFurtherEnvironment(cwd);
  }
  process.chdir(cwd);
}

/**
 * The project's config, loaded from inside it (`enterProject`). With a
 * `guard`, throws the command's error when it cannot go on: with a config,
 * given or discovered, that is not the project's own (`assertConfigInside`),
 * or from another directory.
 */
export async function projectConfig(
  cwd: string,
  configPath: string | undefined,
  guard: ProjectGuard | null,
  logger: Logger,
  /** `"refuse"` where the command reads the app's entities (`LoadConfigOptions.missing`). */
  missing: "defaults" | "refuse" = "defaults"
): Promise<Awaited<ReturnType<typeof loadConfig>>> {
  if (guard) assertConfigInside(cwd, configPath, guard);
  enterProject(cwd, guard, logger);
  // The loader discovers the config from the project; a path is passed
  // only when one was given.
  const loaded = await loadConfig({ configPath, cwd, missing });
  // The file the loader read, as discovery found it too: a project's own
  // config can be a link to another project's.
  if (guard) assertConfigInside(cwd, loaded.configPath, guard);
  return loaded;
}

/**
 * Throws unless the config a guarded command would read is the project's
 * own: a config outside `cwd` is another project's, which this project's
 * database settings would be read against.
 */
function assertConfigInside(
  cwd: string,
  configPath: string | undefined,
  guard: ProjectGuard
): void {
  if (configPath === undefined) return;
  // Compared as the loader reads them, through any link: a link inside the
  // project to another project's config is that config.
  const relative = path.relative(
    realPathOf(cwd),
    realPathOf(path.resolve(cwd, configPath))
  );
  if (!relative.startsWith("..") && !path.isAbsolute(relative)) return;
  throw guard.configOutsideProject(configPath, cwd);
}

/** `target` with its links followed, or as given when it does not exist. */
function realPathOf(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
}

/**
 * Every other collection that uploads to storage, by its prefix, whichever
 * storage it uses (mediaPlaceIsExclusive).
 */
function otherUploaders(
  mediaStorage: MediaStorage
): Array<{ slug: string; prefix?: string }> {
  const others: Array<{ slug: string; prefix?: string }> = mediaStorage
    .getConfiguredCollections()
    .filter(slug => slug !== "media")
    .map(slug => ({
      slug,
      prefix: mediaStorage.getCollectionConfig(slug)?.prefix,
    }));
  // A collection with no storage plugin uploads to local disk through the
  // fallback, at the root of its folder. Where media is on a local disk
  // plugin, nothing shows that folder is not the same one.
  const media = mediaStorage.getAdapterForCollection("media");
  if (
    media !== mediaStorage.getDefaultAdapter() &&
    media.getType() === "local"
  ) {
    others.push({ slug: "collections with no storage plugin" });
  }
  return others;
}

/** The action of `nextly media orphans`, loaded when it runs. */
export async function mediaOrphansAction(
  cmdOptions: { apply?: boolean },
  cmd: Command
): Promise<void> {
  const apply = cmdOptions.apply === true;
  await runMediaCommand(
    cmd,
    apply ? MEDIA_APPLY : null,
    ({ context, drizzle, mediaStorage }) => {
      const storage = mediaStorage.getAdapterForCollection("media");
      const prefix = mediaStorage.getCollectionConfig("media")?.prefix;
      const others = otherUploaders(mediaStorage);
      // One reader for the listing and every recheck after it, so the
      // retired column's provenance is asked once for the whole run.
      const readSizes = retiredSizesReader(
        drizzle.getDrizzle(),
        drizzle.dialect
      );
      return mediaOrphans({
        storage,
        prefix,
        exclusive: mediaPlaceIsExclusive(
          prefix,
          others.map(other => other.prefix)
        ),
        sharedWith: collectionsSharingMediaPlace(prefix, others),
        referenced: () =>
          referencedStoredPaths(drizzle, { retiredSizes: readSizes }),
        referencedNow: referencedNowIn(drizzle, storage, {
          retiredSizes: readSizes,
        }),
        apply,
        say: line => console.log(line),
        // The run's failing code is its exit status, so the reason is printed in the error
        // shape here and the exit keeps the code `mediaOrphans` answers.
        fail: error => {
          printCliError(context.logger, error);
        },
      });
    }
  );
}

/** The action of `nextly media remove-sizes`, loaded when it runs. */
export async function mediaRemoveSizesAction(
  cmdOptions: { apply?: boolean; drop?: boolean },
  cmd: Command
): Promise<void> {
  const apply = cmdOptions.apply === true;
  await runMediaCommand(
    cmd,
    apply ? MEDIA_APPLY : null,
    ({ drizzle, dialect, mediaStorage }) => {
      const storage = mediaStorage.getAdapterForCollection("media");
      return runRemoveSizes({
        db: drizzle.getDrizzle(),
        dialect,
        storage,
        apply,
        drop: cmdOptions.drop === true,
        // The question `media orphans` asks just before its removals,
        // without the retired sizes: those are the files being removed.
        referencedNow: referencedNowIn(drizzle, storage, {
          withRetiredSizes: false,
        }),
        executeSql: statement => drizzle.executeQuery(statement),
        dropUnderLock: dropSizesUnderSchemaLock(drizzle),
        say: line => console.log(line),
      });
    }
  );
}

/**
 * The action of `nextly media make-thumbnails`, loaded when it runs: gives
 * image items uploaded before admin thumbnails existed their thumbnails and
 * main color. A real run writes files and rows, so it refuses from outside
 * the project; `--dry-run` only reads, over a read-only connection.
 */
export async function mediaMakeThumbnailsAction(
  cmdOptions: { dryRun?: boolean },
  cmd: Command
): Promise<void> {
  const dryRun = cmdOptions.dryRun === true;
  await runMediaCommand(
    cmd,
    dryRun ? null : MAKE_THUMBNAILS,
    async ({ context, drizzle, mediaStorage }) => {
      const { runMakeThumbnails } = await import(
        "../../domains/media/make-thumbnails"
      );
      const { getImageProcessor } = await import(
        "../../storage/image-processor"
      );
      return runMakeThumbnails(
        {
          adapter: drizzle,
          storage: mediaStorage,
          source: mediaStorage.getAdapterForCollection("media"),
          images: getImageProcessor(),
          logger: context.logger,
        },
        { dryRun, say: line => console.log(line) }
      );
    },
    { readOnly: dryRun }
  );
}

/** The action of `nextly media reindex-usage`, loaded when it runs. */
export async function mediaReindexUsageAction(
  cmdOptions: { dryRun?: boolean; acceptRemoved?: boolean },
  cmd: Command
): Promise<void> {
  const accepted = { acceptRemoved: cmdOptions.acceptRemoved === true };
  const context = createContext(cmd.optsWithGlobals());
  let adapter: CLIDatabaseAdapter | null = null;
  try {
    const cwd = path.resolve(context.cwd);
    // It empties and rewrites the database's record from the config's
    // collections, so both must be the project's, as for `--apply`.
    const loaded = await projectConfig(
      cwd,
      context.configPath,
      // From here it connects as `runMediaCommand` does, but keeps the whole
      // loaded config and sets up no media storage, so the two stay separate.
      // fallow-ignore-next-line code-duplication
      REINDEX_USAGE,
      context.logger,
      // It rewrites the record from the configured collections, so a missing configuration refuses.
      "refuse"
    );
    const db = databaseEnvOrThrow();
    if (cmdOptions.dryRun === true) {
      // Read-only, and nothing booted: the plan is read from the registries
      // and the record as they stand. A database that is not there, or a
      // record `nextly migrate` has not made yet, is the refusal named.
      const opened = await openCommandAdapter(
        {
          dialect: db.dialect,
          databaseUrl: db.databaseUrl,
          logger: context.options.verbose ? context.logger : undefined,
          dryRun: true,
        },
        context.logger
      );
      if (opened === undefined) process.exit(0);
      adapter = opened;
      const readOnly = opened as unknown as DrizzleAdapter;
      installRegistryResolver(readOnly);
      reportDryRun(
        context.logger,
        await plannedOrRefused(() =>
          reindexUsagePlan(loaded.config, readOnly, context.logger, accepted)
        )
      );
      await opened.disconnect();
      process.exit(0);
    }
    adapter = await createCliAdapter({
      dialect: db.dialect,
      databaseUrl: db.databaseUrl,
      logger: context.options.verbose ? context.logger : undefined,
    });
    const drizzle = adapter as unknown as DrizzleAdapter;
    installRegistryResolver(drizzle);
    const result = await reindexUsageWithServices(
      loaded,
      drizzle,
      context.logger,
      accepted
    );
    console.log(
      `Read ${result.documents} document(s); the record holds ${result.rows} use(s) of media items.`
    );
    await adapter.disconnect();
    process.exit(0);
  } catch (error) {
    if (adapter) await adapter.disconnect();
    exitWithError(context.logger, error);
  }
}

/**
 * `media reindex-usage --dry-run`: the rebuild's plan (`planMediaUsageReindex`),
 * the collections and Singles read from their registries without booting the
 * services. It names the record replaced, with the rows it holds now, and the
 * sources the rebuild reads; what the rebuilt record holds is not simulated,
 * since a rebuild reads each document to find it.
 */
async function reindexUsagePlan(
  config: LoadedConfig["config"],
  adapter: DrizzleAdapter,
  logger: Logger,
  accepted: { acceptRemoved: boolean }
): Promise<DryRunPlan> {
  const [
    { assertUsageTableExists, planMediaUsageReindex },
    { CollectionRegistryService },
    { SingleRegistryService },
    { assertCodeDescribesDatabase },
  ] = await Promise.all([
    import("../../domains/media/usage/reindex-usage"),
    import("../../domains/collections/services/collection-registry-service"),
    import("../../domains/singles/services/single-registry-service"),
    import("./media-reindex-definitions"),
  ]);
  await assertUsageTableExists(adapter);
  const notes = await assertCodeDescribesDatabase(
    config,
    adapter,
    logger,
    accepted
  );
  const plan = await planMediaUsageReindex({
    adapter,
    collections: {
      slugs: async () =>
        (
          await new CollectionRegistryService(
            adapter,
            logger
          ).getAllCollections()
        ).map(collection => collection.slug),
    },
    singles: {
      slugs: async () =>
        (await new SingleRegistryService(adapter, logger).getAllSingles()).map(
          single => single.slug
        ),
    },
  });
  const named = (names: readonly string[]) =>
    names.length > 0 ? ` (${names.join(", ")})` : "";
  return {
    changes: [
      {
        action: "replace",
        target:
          `the media usage record (${String(plan.rowsNow)} use(s) now) with one rebuilt from ` +
          `${String(plan.collections.length)} collection(s)${named(plan.collections)}, ` +
          `${String(plan.singles.length)} Single(s)${named(plan.singles)} and ` +
          `${String(plan.templates)} email template(s)`,
      },
    ],
    notes: [
      ...notes,
      "The rebuilt record's count is not simulated: a real run reads each document to find its uses.",
    ],
  };
}

/** What a `nextly media` command runs against, once the project is entered. */
interface MediaCommandRun {
  context: ReturnType<typeof createContext>;
  drizzle: DrizzleAdapter;
  dialect: SupportedDialect;
  mediaStorage: MediaStorage;
}

/**
 * Runs one `nextly media` command against the project: enters it from --cwd
 * (with a `guard`, refusing from outside it, since the database settings may
 * then be another project's), connects to its database, sets up its media
 * storage, and exits with the status `body` answers, disconnecting either way.
 * With `readOnly`, the database is opened as a dry run opens it
 * (`openCommandAdapter`): nothing is made, and one that is not there is
 * reported as the real run's refusal, with exit 0.
 */
async function runMediaCommand(
  cmd: Command,
  guard: ProjectGuard | null,
  body: (run: MediaCommandRun) => Promise<number>,
  options: { readOnly?: boolean } = {}
): Promise<void> {
  const context = createContext(cmd.optsWithGlobals());
  let adapter: CLIDatabaseAdapter | null = null;
  try {
    // Resolved once, from where the command was run: a relative --cwd
    // read again after the change would name a folder inside itself.
    const cwd = path.resolve(context.cwd);
    const { config } = await projectConfig(
      cwd,
      context.configPath,
      guard,
      context.logger
    );
    const db = databaseEnvOrThrow();
    const connection = {
      dialect: db.dialect,
      databaseUrl: db.databaseUrl,
      logger: context.options.verbose ? context.logger : undefined,
    };
    if (options.readOnly === true) {
      const opened = await openCommandAdapter(
        { ...connection, dryRun: true },
        context.logger
      );
      if (opened === undefined) process.exit(0);
      adapter = opened;
    } else {
      // A failure here already carries its code: `createCliAdapter` gives it one.
      adapter = await createCliAdapter(connection);
    }
    const drizzle = adapter as unknown as DrizzleAdapter;
    installRegistryResolver(drizzle);
    // Local disk is where the app keeps it, `.nextly/uploads` in the
    // project (and `public/uploads` until a site moves its files), resolved
    // from --cwd rather than from where this runs.
    const mediaStorage = initializeMediaStorage({
      plugins: config.storage,
      local: {
        uploadDir: path.resolve(cwd, ".nextly/uploads"),
        previousUploadDir: path.resolve(cwd, "public/uploads"),
      },
    });
    const code = await body({
      context,
      drizzle,
      dialect: db.dialect,
      mediaStorage,
    });
    await adapter.disconnect();
    process.exit(code);
  } catch (error) {
    if (adapter) await adapter.disconnect();
    exitWithError(context.logger, error);
  }
}

/**
 * Boot the services on this command's connection and rebuild the media usage
 * record through them: every collection's entries, every Single and every
 * email template, read the way a write reads them.
 *
 * The code and the database are compared first (`assertCodeDescribesDatabase`).
 * Then booted `plan-only`, with the config as the app wrote it: the stored
 * definitions are served as they are, and nothing of the schema is written.
 * No plugin starts, since the rebuild asks nothing of one, so a site's secret
 * is not needed. Torn down in a `finally`, so a rebuild that fails leaves no
 * readiness read the boot began still running: the connection stays open for
 * the caller to close, which it does at once.
 */
async function reindexUsageWithServices(
  loaded: LoadedConfig,
  adapter: DrizzleAdapter,
  logger: Logger,
  accepted: { acceptRemoved: boolean }
): Promise<ReindexUsageResult> {
  const { registerServices, clearServices, destroyRegisteredPlugins } =
    await import("../../di/register");
  const { getService } = await import("../../di");
  const { buildServiceConfig } = await import(
    "../../init/build-service-config"
  );
  const { getImageProcessor } = await import("../../storage/image-processor");
  const { getHookRegistry } = await import("../../hooks/hook-registry");
  const { assertUsageTableExists, reindexMediaUsage } = await import(
    "../../domains/media/usage/reindex-usage"
  );
  const { fieldGroupLanguages } = await import(
    "../../domains/media/usage/stored-languages"
  );
  const { assertCodeDescribesDatabase } = await import(
    "./media-reindex-definitions"
  );
  const { stopCompanionReadinessWarmUp } = await import(
    "../../init/warm-companion-readiness"
  );
  const { appConfig, config, pluginConsent, projectRoot } = loaded;
  await assertUsageTableExists(adapter);
  for (const note of await assertCodeDescribesDatabase(
    config,
    adapter,
    logger,
    accepted
  )) {
    logger.warn(note);
  }
  try {
    await registerServices(
      {
        ...buildServiceConfig({
          config: {
            ...appConfig,
            db: { ...appConfig.db, runMigrationsOnBoot: false },
          },
          pluginConsent,
          adapter,
          imageProcessor: getImageProcessor(),
          hookRegistry: getHookRegistry(),
          logger,
        }),
        appRoot: projectRoot,
      },
      { mode: "plan-only", startPlugins: false }
    );
    return await reindexMediaUsage({
      adapter,
      collections: {
        slugs: async () =>
          (
            await getService("collectionRegistryService").getAllCollections()
          ).map(collection => collection.slug),
        rebuild: (slug, heldLanguages) =>
          getService("collectionService").rebuildMediaUsage(
            slug,
            heldLanguages
          ),
      },
      singles: {
        slugs: async () =>
          (await getService("singleRegistryService").getAllSingles()).map(
            single => single.slug
          ),
        rebuild: (slug, heldLanguages) =>
          getService("singleEntryService").rebuildMediaUsage(
            slug,
            heldLanguages
          ),
      },
      heldLanguages: () => fieldGroupLanguages(adapter, logger),
      meta: getService("metaService"),
      say: line => console.log(line),
    });
  } finally {
    // Before the teardown, while the command's connection is still open.
    await stopCompanionReadinessWarmUp();
    await destroyRegisteredPlugins();
    clearServices();
  }
}

/** Runs a drop holding the schema lock, answering the drop's exit status. */
export type DropUnderLock = (drop: () => Promise<number>) => Promise<number>;

/**
 * The schema lock as `remove-sizes --apply --drop` holds it: around the
 * drop's fresh checks and both drops, and not the file removal before them,
 * which can run long. `nextly migrate` and a Schema Builder change hold the
 * same lock, so neither reads the media table while its `sizes` column goes,
 * and nothing comes to depend on the table between the checks and its drop.
 * A held lock is waited for as `nextly migrate` waits, then the run stops
 * naming the holder, having dropped nothing.
 */
export function dropSizesUnderSchemaLock(
  adapter: DrizzleAdapter,
  waitMs?: number
): DropUnderLock {
  return async drop => {
    // Loaded for a drop, not with the command.
    const [{ withMigrateLock }, { DROP_SIZES_COMMAND }, { NextlyError }] =
      await Promise.all([
        import("../../domains/schema/pipeline/locks"),
        import("../../domains/media/retired-image-sizes-constants"),
        import("../../errors/nextly-error"),
      ]);
    const outcome = await withMigrateLock(adapter, adapter.dialect, drop, {
      command: DROP_SIZES_COMMAND,
      mode: "wait",
      waitMs,
    });
    // Only a wait given `isSettled` ends without running, and this one is not.
    if (!outcome.ran) {
      throw NextlyError.internal({
        logContext: { reason: "the sizes drop ended without running" },
      });
    }
    return outcome.value;
  };
}

/**
 * `nextly media remove-sizes [--apply] [--drop]` over a database: says there
 * is nothing to remove once the column is gone, and otherwise lists, or with
 * `apply` removes, the size files its items name. With `apply` and `drop`, and
 * only once that left no item holding sizes, it then drops the column and the
 * table (`dropRetiredImageSizes`) inside `dropUnderLock`. Returns the exit
 * status.
 */
export async function runRemoveSizes(options: {
  db: unknown;
  dialect: SupportedDialect;
  storage: IStorageAdapter;
  apply: boolean;
  drop?: boolean;
  referencedNow: ReferencedNow;
  executeSql: (statement: string) => Promise<unknown>;
  /** Holds the schema lock around the drop (`dropSizesUnderSchemaLock`). */
  dropUnderLock: DropUnderLock;
  say: (line: string) => void;
}): Promise<number> {
  const { db, dialect, say } = options;
  const [
    { dropRetiredImageSizes, readRetiredObjects, sqlRetiredSizesStore },
    { removeStoredImageSizes },
  ] = await Promise.all([
    import("../../domains/media/retired-image-sizes-store"),
    import("../../domains/media/retired-image-sizes"),
  ]);
  const objects = await readRetiredObjects(db, dialect);
  let code = 0;
  if (objects.column) {
    ({ code } = await removeStoredImageSizes({
      store: sqlRetiredSizesStore(db, dialect),
      storage: options.storage,
      objects,
      apply: options.apply,
      referencedNow: options.referencedNow,
      say,
    }));
  } else {
    say(
      "The media table has no sizes column: no item names an image size file, so there is nothing to remove."
    );
  }
  if (options.drop !== true) return code;
  if (!options.apply) {
    say(
      "--drop drops nothing without --apply; with it, the column and the table go once no item names a size file."
    );
    return code;
  }
  if (code !== 0) {
    say(
      "Dropped nothing: the items above still name size files. Fix what stopped them and run again."
    );
    return code;
  }
  return options.dropUnderLock(() =>
    dropRetiredImageSizes({
      db,
      dialect,
      executeSql: options.executeSql,
      say,
    })
  );
}
