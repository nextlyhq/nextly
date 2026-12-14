/**
 * A small site held in memory, answering the archive's reads as the real
 * services and database do, so a whole archive can be written from fixed
 * values: the same bytes on every run, for the golden file.
 *
 * Rows of core tables are keyed by their drizzle property names, as the
 * adapter answers them; a collection's own table by column names, as the
 * adapter answers a table it has no drizzle definition for.
 */
import type {
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";

import { collectPluginArchives } from "../../../../../plugins/archive/collect";
import { DEFAULT_READ_MAX_BYTES } from "../../../../../storage/fetch-stored-bytes";
import type { ArchiveDb, Row } from "../../site/core-rows";
import type { SiteArchiveSource } from "../../site/site-archive";

export const T0 = "2026-11-02T08:00:00.000Z";
export const T1 = "2026-11-03T08:00:00.000Z";

/** One media file's bytes, stored under two records' paths. */
export const LOGO = Buffer.from("logo bytes");

/** A fingerprint no file has, left on a record by an earlier release. */
export const STALE_SHA256 = "0".repeat(64);

function isCondition(
  value: WhereCondition | WhereClause
): value is WhereCondition {
  return "column" in value;
}

/** The operators the archive's reads use, each as a test of a row's value. */
const OPERATORS = new Map<
  string,
  (value: unknown, operand: unknown) => boolean
>([
  ["=", (value, operand) => value === operand],
  [">", (value, operand) => String(value) > String(operand)],
  ["IN", (value, operand) => Array.isArray(operand) && operand.includes(value)],
  ["IS NULL", value => value === null || value === undefined],
  ["IS NOT NULL", value => value !== null && value !== undefined],
]);

/** Whether a row meets a where clause, over the operators the archive uses. */
function meets(row: Row, where: WhereClause | undefined): boolean {
  if (where === undefined) return true;
  return (where.and ?? []).every(each => {
    if (!isCondition(each)) return meets(row, each);
    const operator = OPERATORS.get(each.op);
    if (operator === undefined) {
      throw new Error(`the stub site does not read ${each.op}`);
    }
    return operator(row[each.column], each.value);
  });
}

/** The site's database: core tables by property, its collection table by column. */
export function stubDb(tables: Record<string, Row[]>): ArchiveDb & {
  updates: Array<{ table: string; data: Row }>;
} {
  const updates: Array<{ table: string; data: Row }> = [];
  return {
    updates,
    select: <T>(
      table: string,
      options: Parameters<ArchiveDb["select"]>[1] = {}
    ) => {
      let rows = (tables[table] ?? []).filter(row => meets(row, options.where));
      if (options.orderBy?.[0]?.column === "id") {
        rows = [...rows].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
      }
      if (options.limit !== undefined) rows = rows.slice(0, options.limit);
      const columns = options.columns;
      const out = columns
        ? rows.map(row =>
            Object.fromEntries(
              columns.filter(c => c in row).map(c => [c, row[c]])
            )
          )
        : rows;
      return Promise.resolve(out as T[]);
    },
    update: (table, data) => {
      updates.push({ table, data });
      return Promise.resolve();
    },
  };
}

/** A post as the collection read answers it, with both languages beside. */
function post(id: string, title: string, en: string, de: string | null) {
  return {
    id,
    status: "published",
    title,
    slug: title.toLowerCase(),
    heading: en,
    cover: "m1",
    createdAt: T0,
    updatedAt: T1,
    firstPublishedAt: T0,
    _allLocales: { heading: { en, de } },
    _translations: {
      en: { translated: true, status: "published" },
      de:
        de === null
          ? { translated: false }
          : { translated: true, status: "draft" },
    },
    _rev: "1.en:1",
  };
}

/** A version row of a post, by property name. */
function versionRow(id: string, entryId: string, versionNo: number | null) {
  return {
    id,
    scopeKind: "collection",
    scopeSlug: "posts",
    entryId,
    versionNo,
    status: versionNo === null ? "draft" : "published",
    isAutosave: false,
    snapshot: {
      title: "Hello",
      heading: versionNo === null ? "Hello again" : "Hello",
    },
    label: null,
    locale: "en",
    sourceVersionNo: null,
    draftKey: null,
    createdBy: "u1",
    createdAt: new Date(T0),
    updatedAt: new Date(T1),
    revision: 0,
    baseVersionNo: null,
    baseDraftRevision: null,
    fieldSources: null,
    changedLocales: ["en"],
    sharedChanged: true,
  };
}

/** A password default nothing may carry out of the site. */
export const PASSWORD_DEFAULT = "seeded-default-pin-0000";

/** The stub site's fields, by kind and slug: its registries' and its current schema. */
const STUB_FIELDS: Record<string, unknown[]> = {
  "collection:posts": [
    { name: "title", type: "text" },
    { name: "heading", type: "text", localized: true },
    { name: "cover", type: "upload", relationTo: "media" },
    {
      name: "access",
      type: "group",
      fields: [
        { name: "pin", type: "password", defaultValue: PASSWORD_DEFAULT },
      ],
    },
  ],
  "single:home": [{ name: "headline", type: "text", localized: true }],
  "single:posts": [{ name: "intro", type: "text" }],
};

/**
 * The stub site's current schema of a collection or Single, as the versions
 * API resolves it (`currentRedactionSchema`) on a running site, whose service
 * container a unit test does not start. Refuses one the stub does not have,
 * as the versions API does.
 */
export function stubRedactionSchema(
  scopeKind: string,
  slug: string
): Promise<{ fields: unknown[]; componentFields: Map<string, unknown[]> }> {
  const fields = STUB_FIELDS[`${scopeKind}:${slug}`];
  if (fields === undefined) {
    return Promise.reject(
      new Error(`the stub site has no ${scopeKind} ${slug}`)
    );
  }
  return Promise.resolve({ fields, componentFields: new Map() });
}

/** A media record, by property name, its tags the list every dialect's column answers. */
function mediaRow(
  id: string,
  filename: string,
  sha256: string | null,
  size: number
) {
  return {
    id,
    filename,
    originalFilename: "logo.png",
    mimeType: "image/png",
    size,
    width: 10,
    height: 10,
    duration: null,
    url: `/uploads/${filename}`,
    thumbnailUrl: null,
    thumbnail96Url: null,
    thumbnail320Url: null,
    focalX: null,
    focalY: null,
    altText: "The logo",
    caption: null,
    tags: ["brand"],
    folderId: "f1",
    uploadedBy: "u1",
    uploadedAt: new Date(T0),
    updatedAt: new Date(T0),
    sha256,
    mainColor: null,
  };
}

/** The small site: two posts, a Single, two media records of one file, its settings. */
export function stubSite(
  options: {
    /** More posts, after the two the golden file shows. */
    readonly extraPosts?: number;
    /** What the collection's read hooks do to a page the read answers. */
    readonly readHook?: (
      docs: Array<Record<string, unknown>>
    ) => Array<Record<string, unknown>>;
    /** Whether the site holds version history and working drafts. */
    readonly versions?: boolean;
    /** A Single with history, carrying the same slug as the posts collection. */
    readonly singleNamedPosts?: boolean;
    /** The bytes both media records' file holds; the logo unless given. */
    readonly mediaFile?: Buffer;
  } = {}
): {
  source: SiteArchiveSource;
  db: ReturnType<typeof stubDb>;
  /** What the site's operator was told. */
  warnings: Array<{ message: string; meta?: Record<string, unknown> }>;
} {
  const warnings: Array<{ message: string; meta?: Record<string, unknown> }> =
    [];
  const file = options.mediaFile ?? LOGO;
  const posts = [
    post("p1", "Hello", "Hello", "Hallo"),
    post("p2", "Second", "Second", null),
    ...Array.from({ length: options.extraPosts ?? 0 }, (_, i) => {
      const id = `p${String(i + 3).padStart(4, "0")}`;
      return post(id, `Post ${id}`, `Post ${id}`, null);
    }),
  ];
  const singleVersion = {
    ...versionRow("v3", "s1", 1),
    scopeKind: "single",
    scopeSlug: "posts",
  };
  const db = stubDb({
    dc_posts: posts.map(doc => ({
      id: doc.id,
      created_by: doc.id === "p1" ? "u1" : null,
    })),
    nextly_versions:
      options.versions === false
        ? []
        : [
            versionRow("v1", "p1", 1),
            versionRow("v2", "p1", null),
            ...(options.singleNamedPosts ? [singleVersion] : []),
          ],
    media_folders: [
      {
        id: "f1",
        name: "Brand",
        description: null,
        parentId: null,
        createdBy: "u1",
        createdAt: new Date(T0),
        updatedAt: new Date(T0),
      },
    ],
    media: [
      mediaRow("m1", "logo-1.png", STALE_SHA256, file.length),
      mediaRow("m2", "logo-2.png", null, file.length),
    ],
    site_settings: [
      {
        id: "s1",
        applicationName: "Harbor Cafe",
        siteUrl: "https://harbor.example",
        adminEmail: "owner@harbor.example",
        timezone: "UTC",
        dateFormat: null,
        timeFormat: null,
        logoUrl: null,
        logoUrlDark: null,
        customSidebarGroups: null,
        pluginPlacements: null,
        previewTokenGeneration: 3,
        updatedAt: new Date(T0),
      },
    ],
  });
  const source: SiteArchiveSource = {
    dialect: "sqlite",
    db,
    registries: {
      collections: {
        getAllCollections: () =>
          Promise.resolve([
            {
              slug: "posts",
              tableName: "dc_posts",
              fields: STUB_FIELDS["collection:posts"],
              localized: true,
              status: true,
              versions: { drafts: true },
              schemaHash: "posts-hash",
            },
          ]),
      },
      singles: {
        getAllSingles: () =>
          Promise.resolve([
            {
              slug: "home",
              tableName: "single_home",
              fields: STUB_FIELDS["single:home"],
              localized: true,
              status: false,
              schemaHash: "home-hash",
            },
            ...(options.singleNamedPosts
              ? [
                  {
                    slug: "posts",
                    tableName: "single_posts",
                    fields: STUB_FIELDS["single:posts"],
                    status: false,
                    schemaHash: "posts-single-hash",
                  },
                ]
              : []),
          ]),
      },
      fieldGroups: { getAllComponents: () => Promise.resolve([]) },
    },
    entries: {
      listEntries: params => {
        const ids = (params.where?.id as { in?: string[] } | undefined)?.in;
        const page = posts
          .filter(doc => ids === undefined || ids.includes(doc.id))
          .slice(0, params.limit);
        const docs = options.readHook ? options.readHook(page) : page;
        return Promise.resolve({
          success: true,
          statusCode: 200,
          data: { docs },
        });
      },
    },
    singles: {
      get: slug =>
        Promise.resolve(
          slug === "home"
            ? {
                success: true,
                statusCode: 200,
                data: {
                  id: "h1",
                  headline: "Welcome",
                  createdAt: T0,
                  updatedAt: T0,
                  _allLocales: {
                    headline: { en: "Welcome", de: "Willkommen" },
                  },
                  _translations: {
                    en: { translated: true },
                    de: { translated: true },
                  },
                },
              }
            : { success: true, statusCode: 200 }
        ),
    },
    mediaStorage: {
      // Read whole, as the local and Vercel Blob adapters read: refused past
      // the cap asked for, or the default cap for a fetched response.
      read: (path, readOptions) => {
        if (path !== "logo-1.png" && path !== "logo-2.png") {
          return Promise.resolve(null);
        }
        if (file.length > (readOptions?.maxBytes ?? DEFAULT_READ_MAX_BYTES)) {
          return Promise.reject(
            new Error("the stored file is larger than the read may take")
          );
        }
        return Promise.resolve(file);
      },
    },
    languages: { default: "en", all: ["en", "de"] },
    plugins: {
      installed: [{ name: "seo", version: "1.2.0" }],
      archives: collectPluginArchives({
        plugins: [],
        schema: { tables: [], entityColumns: new Map() },
      }),
      contextOf: () => undefined,
    },
    nextlyVersion: "0.0.0-golden",
    logger: { warn: (message, meta) => warnings.push({ message, meta }) },
  };
  return { source, db, warnings };
}
