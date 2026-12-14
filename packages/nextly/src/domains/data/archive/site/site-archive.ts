/**
 * Writing a whole site as one `.nextly` file.
 *
 * The site's parts are read through its services and written into a spool,
 * each checked against its schema and hashed: the schema, the settings that
 * move with content, every collection's entries a page at a time with every
 * language, every Single, the version history when asked for, the media
 * folders and records, and each plugin's own tables through its archive hook.
 * Then the manifest is made from what was written, and the file is put
 * together from the spool, with each media file read from storage once more.
 *
 * Everything that leaves goes through one outgoing filter, built for the
 * export profile with the plugins' labels, so a value leaves only when its
 * label lets it, and what a plugin left unlabelled stays home and is named in
 * the result. Collections, Singles and tables a plugin rebuilds rather than
 * archives are left out; a plugin whose tables the file cannot carry is named
 * in the manifest as not included.
 *
 * Which collections, which people and as whom are the caller's to decide: this
 * writes the site as the reader it is handed (`readAs`) can read it.
 *
 * @module domains/data/archive/site/site-archive
 */
import type { Readable } from "node:stream";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { canReadSystemResource } from "../../../../auth/resource-readable";
import type { PluginContextOf } from "../../../../plugins/archive/calls";
import type { PluginArchives } from "../../../../plugins/archive/collect";
import { getCoreVersion } from "../../../../plugins/core-version";
import type { Logger } from "../../../../shared/types";
import type { SiteEnvironment } from "../../../environments/environments";
import type { StoredFileReading } from "../../../media/hash-backfill/content-hash";
import { labelLeaves, type OutgoingProfile } from "../../secrets/labels";
import {
  createOutgoingFilter,
  type UnlabelledWarning,
} from "../../secrets/outgoing-filter";
import {
  ARCHIVE_FORMAT,
  ARCHIVE_FORMAT_VERSION,
  contentPartPath,
  SCHEMA_PATH,
  SETTINGS_PATHS,
  singlePartPath,
} from "../format";
import { countsOf } from "../part-kinds";
import { PartWriter } from "../part-writer";
import type { ArchiveActor, ArchiveManifest } from "../schemas/manifest";
import { createTempDirSpool, type ArchiveSpool } from "../spool";
import { writeArchive } from "../write-archive";

import type { ArchiveDb } from "./core-rows";
import {
  documentOf,
  entryPages,
  singleDocument,
  workingDraftsOf,
  type EntryListing,
  type ReadAs,
  type SingleReading,
  snapshotRedaction,
  type SiteLanguages,
  type SnapshotRedaction,
} from "./documents";
import { writePluginParts, writeVersionParts } from "./history-and-plugins";
import { writeMediaParts } from "./media-part";
import { schemaPart, type RegistryRecord } from "./schema-part";
import { settingsPart } from "./settings-part";

/** What the site is read through. */
export interface SiteArchiveSource {
  readonly dialect: SupportedDialect;
  /** The site's database, for the rows the services do not answer. */
  readonly db: ArchiveDb;
  readonly registries: {
    readonly collections: { getAllCollections(): Promise<RegistryRecord[]> };
    readonly singles: { getAllSingles(): Promise<RegistryRecord[]> };
    readonly fieldGroups: { getAllComponents(): Promise<RegistryRecord[]> };
  };
  /** The collection read (`collectionsHandler`). */
  readonly entries: EntryListing;
  /** The Single read (`singleEntryService`). */
  readonly singles: SingleReading;
  /** Where media files are stored. */
  readonly mediaStorage: StoredFileReading;
  /** The site's languages; `null` where it has none set up. */
  readonly languages: SiteLanguages | null;
  readonly plugins: {
    /** Every plugin the site runs, for the manifest. */
    readonly installed: ReadonlyArray<{ name: string; version: string }>;
    /** Their archive hooks, collected against the running schema. */
    readonly archives: PluginArchives;
    readonly contextOf: PluginContextOf;
  };
  /** The field-group registry's name on this database, where not the default. */
  readonly fieldGroupRegistryTable?: string;
  /** The release writing the file; this one unless a test pins it. */
  readonly nextlyVersion?: string;
  /** Where the site's operator is told of a failure that stops nothing. */
  readonly logger: Pick<Logger, "warn">;
}

/** How a site is written. */
export interface SiteArchiveOptions {
  /** Whether version history goes in. */
  readonly history: boolean;
  /** Whether media files go in, or only their records. */
  readonly mediaFiles: boolean;
  /** Who the content is read as. */
  readonly readAs: ReadAs;
  readonly madeBy: ArchiveActor | null;
  readonly madeFor: ArchiveActor | null;
  /** The site the file is made from. */
  readonly site: {
    readonly siteId: string | null;
    readonly environment: SiteEnvironment | null;
  };
  /** Where parts are kept until the file is put together; a temporary folder unless given. */
  readonly spool?: ArchiveSpool;
  readonly now?: () => Date;
}

/** A site written as a `.nextly` file. */
export interface WrittenSiteArchive {
  readonly manifest: ArchiveManifest;
  /**
   * The file. Read it once, to its end; the parts kept for it are removed
   * when it ends, or fails.
   */
  readonly stream: Readable;
  /** What stayed home that the person should be told about. */
  readonly warnings: {
    /**
     * Collections, Singles, the media library and the settings left out
     * because the reader may not read them: only ever for a reader who is
     * not trusted. By kind as well as slug, so each says what it is.
     */
    readonly unreadable: readonly Unreadable[];
    /** Tables and columns kept home for want of a label. */
    readonly unlabelled: readonly UnlabelledWarning[];
    /** Media records whose file storage did not hold, by id. */
    readonly missingMediaFiles: readonly string[];
    /**
     * Columns plugins added to the media library whose labels let them leave,
     * which the file does not carry (`notCarried`).
     */
    readonly notCarried: readonly NotCarried[];
  };
}

/** A column a plugin added to a core table, which the file does not carry. */
export interface NotCarried {
  readonly table: string;
  readonly column: string;
}

/** Where an archive's rows go: another site, without people. */
const EXPORT_PROFILE: OutgoingProfile = {
  kind: "export",
  includePersonal: false,
};

/**
 * The columns plugins added to media, which the file does not carry yet:
 * media is read through its core table, which holds only the columns Nextly
 * declares, so no such column reaches the outgoing filter. Each is named
 * rather than left out unsaid: one whose label lets it leave as not carried,
 * one nobody labelled as unlabelled, as the filter names every other. Media
 * is the one table a plugin may add columns to that an export holds rows of.
 */
function mediaColumnsLeftOut(
  contributed: PluginArchives["labels"]["contributedColumns"]
): { notCarried: NotCarried[]; unlabelled: UnlabelledWarning[] } {
  const media = Object.hasOwn(contributed, "media") ? contributed.media : [];
  return {
    notCarried: media.flatMap(column =>
      column.label !== undefined && labelLeaves(column.label, EXPORT_PROFILE)
        ? [{ table: "media", column: column.name }]
        : []
    ),
    unlabelled: media.flatMap(column =>
      column.label === undefined
        ? [{ table: "media", column: column.name }]
        : []
    ),
  };
}

/**
 * The documents a reader was given, by collection or Single, so the history
 * carries versions of those alone: a reader whose read rules leave an entry
 * out must not find it in the history instead. A trusted reader is given
 * every document, so nothing is kept for one.
 */
interface Admitted {
  add(kind: EntityRef["kind"], slug: string, id: string): void;
  /** The documents of one collection or Single the reader was given; `undefined` for all of them. */
  of(kind: EntityRef["kind"], slug: string): ReadonlySet<string> | undefined;
}

function admittedFor(readAs: ReadAs): Admitted {
  if (readAs.overrideAccess) {
    return { add: () => undefined, of: () => undefined };
  }
  // Keyed by kind and slug: a collection and a Single may share a slug.
  const byEntity = new Map<string, Set<string>>();
  const key = (kind: string, slug: string) => `${kind}:${slug}`;
  return {
    add: (kind, slug, id) => {
      const ids = byEntity.get(key(kind, slug)) ?? new Set<string>();
      ids.add(id);
      byEntity.set(key(kind, slug), ids);
    },
    of: (kind, slug) => byEntity.get(key(kind, slug)) ?? new Set(),
  };
}

/** A collection or a Single, by kind and slug. */
export interface EntityRef {
  readonly kind: "collection" | "single";
  readonly slug: string;
}

/**
 * What a reader may not read: a collection, a Single, the media library, or
 * the site's settings.
 */
export type Unreadable =
  | EntityRef
  | { readonly kind: "media" }
  | { readonly kind: "settings" };

/** How many entries one content read asks for. */
const ENTRY_PAGE = 100;

/** Registry rows in slug order, without the ones a plugin rebuilds. */
function kept(
  records: RegistryRecord[],
  derived: ReadonlySet<string>
): RegistryRecord[] {
  return records
    .filter(record => !derived.has(record.slug))
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** Write every collection's entries, a page at a time. */
async function writeEntries(args: {
  readonly source: SiteArchiveSource;
  readonly options: SiteArchiveOptions;
  readonly writer: PartWriter;
  readonly filter: ReturnType<typeof createOutgoingFilter>;
  readonly collections: RegistryRecord[];
  readonly redact: SnapshotRedaction;
  readonly unreadable: Unreadable[];
  readonly admitted: Admitted;
}): Promise<void> {
  const { source, writer } = args;
  for (const collection of args.collections) {
    const lines = writer.lines({
      description: { kind: "content", collection: collection.slug },
      pathOf: n => contentPartPath(collection.slug, n),
    });
    for await (const page of entryPages({
      entries: source.entries,
      db: source.db,
      collection: collection.slug,
      table: collection.tableName,
      readAs: args.options.readAs,
      pageSize: ENTRY_PAGE,
      refused: () =>
        args.unreadable.push({ kind: "collection", slug: collection.slug }),
    })) {
      const docs = page.docs;
      const ids = docs.map(doc => String(doc.id));
      // Who made an entry is never disclosed to a reader who is not trusted
      // (a read leaves it out for anyone but its maker), so it goes only
      // with a trusted read; a person's own read carries no author.
      const owners: ReadonlyMap<string, string | null> = args.options.readAs
        .overrideAccess
        ? page.owners
        : new Map();
      const drafts = await workingDraftsOf({
        db: source.db,
        dialect: source.dialect,
        filter: args.filter,
        scopeKind: "collection",
        scopeSlug: collection.slug,
        ids,
        redact: args.redact,
      });
      for (const doc of docs) {
        args.admitted.add("collection", collection.slug, String(doc.id));
        const document = documentOf(
          doc,
          source.languages,
          collection.status === true
        );
        await lines.add({
          ...document,
          createdBy: owners.get(document.id) ?? null,
          workingDrafts: drafts.get(document.id) ?? [],
        });
      }
    }
    await lines.end();
  }
}

/** Write every Single the site has made. */
async function writeSingles(args: {
  readonly source: SiteArchiveSource;
  readonly options: SiteArchiveOptions;
  readonly writer: PartWriter;
  readonly filter: ReturnType<typeof createOutgoingFilter>;
  readonly singles: RegistryRecord[];
  readonly redact: SnapshotRedaction;
  readonly unreadable: Unreadable[];
  readonly admitted: Admitted;
}): Promise<void> {
  const { source } = args;
  for (const single of args.singles) {
    const doc = await singleDocument({
      singles: source.singles,
      slug: single.slug,
      readAs: args.options.readAs,
      refused: () =>
        args.unreadable.push({ kind: "single", slug: single.slug }),
    });
    if (doc === undefined) continue;
    args.admitted.add("single", single.slug, String(doc.id));
    const document = documentOf(doc, source.languages, single.status === true);
    const drafts = await workingDraftsOf({
      db: source.db,
      dialect: source.dialect,
      filter: args.filter,
      scopeKind: "single",
      scopeSlug: single.slug,
      ids: [document.id],
      redact: args.redact,
    });
    await args.writer.json(
      { kind: "single", single: single.slug },
      singlePartPath(single.slug),
      { ...document, workingDrafts: drafts.get(document.id) ?? [] }
    );
  }
}

/** Write every part into the writer, and answer what the manifest needs besides. */
async function writeParts(
  source: SiteArchiveSource,
  options: SiteArchiveOptions,
  writer: PartWriter
): Promise<{
  media: Awaited<ReturnType<typeof writeMediaParts>>;
  unlabelled: UnlabelledWarning[];
  notCarried: NotCarried[];
  unreadable: Unreadable[];
}> {
  const { archives } = source.plugins;
  const filter = createOutgoingFilter({
    dialect: source.dialect,
    profile: EXPORT_PROFILE,
    fieldGroupRegistryTable: source.fieldGroupRegistryTable,
    otherTables: archives.labels.otherTables,
    contributedColumns: archives.labels.contributedColumns,
  });
  const collections = kept(
    await source.registries.collections.getAllCollections(),
    archives.derivedCollections
  );
  const singles = kept(
    await source.registries.singles.getAllSingles(),
    archives.derivedSingles
  );
  const fieldGroups = kept(
    await source.registries.fieldGroups.getAllComponents(),
    new Set()
  );
  await writer.json(
    { kind: "schema" },
    SCHEMA_PATH,
    schemaPart({ collections, singles, fieldGroups })
  );
  const unreadable: Unreadable[] = [];
  // An export carries only the settings that move with content; the site's
  // own settings travel in a backup of it alone. A person gets none: each
  // settings table has a read rule of its own (email templates theirs, the
  // site's settings theirs), and the labels say only what may leave the
  // site, not who may read it.
  if (!options.readAs.overrideAccess) unreadable.push({ kind: "settings" });
  await writer.json(
    { kind: "settings", mark: "content" },
    SETTINGS_PATHS.content,
    options.readAs.overrideAccess
      ? await settingsPart({
          db: source.db,
          dialect: source.dialect,
          filter,
          mark: "content",
        })
      : { tables: {} }
  );
  // Stored snapshots (pending changes, history) are judged field by field
  // for a reader who is not trusted, as their live reads are.
  const redact = snapshotRedaction(options.readAs);
  const admitted = admittedFor(options.readAs);
  const shared = {
    source,
    options,
    writer,
    filter,
    redact,
    unreadable,
    admitted,
  };
  await writeEntries({ ...shared, collections });
  await writeSingles({ ...shared, singles });
  if (options.history) {
    for (const [scopeKind, list] of [
      ["collection", collections],
      ["single", singles],
    ] as const) {
      // A collection or Single the reader may not read has no history to
      // carry either.
      const refused = (slug: string) =>
        unreadable.some(
          each =>
            each.kind === scopeKind && "slug" in each && each.slug === slug
        );
      for (const record of list.filter(each => !refused(each.slug))) {
        await writeVersionParts({
          db: source.db,
          dialect: source.dialect,
          filter,
          writer,
          scopeKind,
          slug: record.slug,
          redact,
          entries: admitted.of(scopeKind, record.slug),
        });
      }
    }
  }
  // The media library is a system resource: a person reads it by the
  // `read-media` permission, judged as every read of it is.
  const mediaReadable =
    options.readAs.overrideAccess ||
    (await canReadSystemResource("media", options.readAs.user.id));
  if (!mediaReadable) unreadable.push({ kind: "media" });
  const media = mediaReadable
    ? await writeMediaParts({
        db: source.db,
        dialect: source.dialect,
        filter,
        storage: source.mediaStorage,
        writer,
        includeFiles: options.mediaFiles,
      })
    : { files: [], missing: [] };
  await writePluginParts({
    archives,
    contextOf: source.plugins.contextOf,
    filter,
    writer,
  });
  const leftOut = mediaColumnsLeftOut(archives.labels.contributedColumns);
  return {
    media,
    unlabelled: [...filter.warnings(), ...leftOut.unlabelled],
    notCarried: leftOut.notCarried,
    unreadable,
  };
}

/**
 * Write the site as a `.nextly` file of the export profile: its content in
 * every language, its media, the settings that move with content and each
 * plugin's data, never a credential or a secret.
 */
export async function writeSiteArchive(
  source: SiteArchiveSource,
  options: SiteArchiveOptions
): Promise<WrittenSiteArchive> {
  const spool = options.spool ?? (await createTempDirSpool());
  try {
    const writer = new PartWriter(spool);
    const { media, unlabelled, notCarried, unreadable } = await writeParts(
      source,
      options,
      writer
    );
    const parts = writer.parts();
    const schema = parts.find(part => part.kind === "schema");
    const files = media.files;
    const manifest: ArchiveManifest = {
      format: ARCHIVE_FORMAT,
      formatVersion: ARCHIVE_FORMAT_VERSION,
      profile: "export",
      encryption: null,
      nextlyVersion: source.nextlyVersion ?? getCoreVersion(),
      madeAt: (options.now ?? (() => new Date()))().toISOString(),
      madeBy: options.madeBy,
      madeFor: options.madeFor,
      source: {
        database: source.dialect,
        siteId: options.site.siteId,
        environment: options.site.environment,
      },
      // The schema part's own SHA-256: a site that describes its schema the
      // same way gets the same hash, so one comparison says whether it fits.
      schemaHash: schema?.sha256 ?? "",
      languages:
        source.languages === null
          ? null
          : {
              default: source.languages.default,
              all: [...source.languages.all],
            },
      plugins: source.plugins.installed.map(({ name, version }) => ({
        name,
        version,
      })),
      notIncluded: source.plugins.archives.notIncluded.map(each => ({
        plugin: each.plugin,
        tables: [...each.tables],
        reason: each.reason,
      })),
      options: { history: options.history, mediaFiles: options.mediaFiles },
      counts: countsOf(parts, {
        files: files.length,
        fileBytes: files.reduce((sum, file) => sum + file.size, 0),
      }),
      parts: [...parts],
    };
    const stream = writeArchive({ manifest, spool, mediaFiles: files });
    // The parts are kept until the file has been read from them, however
    // its reading ends.
    // A spool that cannot be removed leaves the site's data where it was
    // kept: the site's operator is told, while the reader of the file, who
    // has it whole, is not stopped.
    stream.once("close", () => {
      spool.dispose().catch((error: unknown) => {
        source.logger.warn(
          "The parts kept while an archive was written could not be removed.",
          { error: error instanceof Error ? error.message : String(error) }
        );
      });
    });
    return {
      manifest,
      stream,
      warnings: {
        unreadable,
        unlabelled,
        missingMediaFiles: media.missing,
        notCarried,
      },
    };
  } catch (error) {
    await spool.dispose();
    throw error;
  }
}
