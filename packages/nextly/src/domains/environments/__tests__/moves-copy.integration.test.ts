/**
 * A copy from one site to another, on a real database of each dialect: the
 * archive the source writes for it, and what the target does with it.
 *
 * - Secrets: the source keeps a secret in each place core keeps one for its
 *   settings (an email provider's key, a webhook's address and signing
 *   secret, an API key, the setup token) and in a plugin's settings and its
 *   own table. None is in the copy's archive, read part by part, in every
 *   encoding the scan knows. The control: the scan finds each in the
 *   source's own rows, and finds a content setting in the archive.
 * - Schema: the source has a field the target lacks. The target refuses the
 *   copy before writing anything, naming the field and saying to deploy the
 *   schema first. The control: the same archive fits the source it came from.
 * - Addresses: the source keeps its media at a path on its own site, its
 *   logo is a full address there, and a post's rich text shows the image by
 *   path and by full address. The target stores the file in storage of its
 *   own, under another address, and is written as an import writes: the
 *   entries first, still naming the source's addresses, then the content
 *   settings the copy may apply, then every reference rewritten by the
 *   copy's reference map. After it, no value the target keeps as content or
 *   settings names the source's site or storage, and the logo and both
 *   images name the target's file. The control: before the rewrite, the
 *   same search finds the source's addresses.
 *
 * One site at a time: `createTestNextly` keeps one database, so a case that
 * needs both sites writes the source's archive, closes it, then opens the
 * target.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { sql } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, expect, it } from "vitest";

import { SETUP_TOKEN_META_KEY } from "../../../auth/setup-token/setup-token";
import { defineCollection, richText, text } from "../../../config";
import { getInitializedPluginContext } from "../../../di/register";
import {
  archivePlugin,
  ARCHIVE_PLUGIN,
  notes,
} from "../../../plugins/__tests__/fixtures/archive-plugin";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { collectPluginArchives } from "../../../plugins/archive/collect";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { LocalStorageAdapter } from "../../../storage/adapters/local-adapter";
import { getMediaStorage } from "../../../storage/storage";
import {
  bytesOf,
  tarFiles,
} from "../../data/archive/__tests__/helpers/fixture-archive";
import { openArchive } from "../../data/archive/read-archive";
import type { ArchiveManifest } from "../../data/archive/schemas/manifest";
import { schemaPart } from "../../data/archive/site/schema-part";
import {
  writeSiteArchive,
  type SiteArchiveSource,
} from "../../data/archive/site/site-archive";
import { describeStoredContent } from "../../data/references/describe-stored-content";
import { rewriteStoredReferences } from "../../data/references/rewrite-stored-references";
import { CORE_LABELS } from "../../data/secrets/core-labels";
import { findSeededSecrets } from "../../data/secrets/scan";
import { getActiveExtensionSchema } from "../../schema/extension/active-schema";
import {
  copyReferenceMap,
  rewriteSettingAddresses,
  type MediaAddresses,
} from "../moves/address-pairs";
import {
  assertSchemaFits,
  carriedEntities,
  type DescribedSchema,
} from "../moves/schema-fit";
import { contentSettingsToApply } from "../moves/scope";

type Row = Record<string, unknown>;

const PLUGINS = [archivePlugin];

/** Where the source and the target answer, as a copy reaches them. */
const SOURCE_ORIGIN = "https://harborcafe.com";
const TARGET_ORIGIN = "https://staging-site.example";

/** Where the target's own storage serves its files from. */
const TARGET_STORAGE = "https://cdn.staging-site.example/media";

let open: { t: TestNextly; uploads: string } | undefined;

afterEach(async () => {
  await closeSite();
});

async function closeSite(): Promise<void> {
  const site = open;
  open = undefined;
  await site?.t.destroy();
  if (site) await rm(site.uploads, { recursive: true, force: true });
}

/** Open one site, its media kept in a folder of its own under `baseUrl`. */
async function openSite(
  dialect: TestDialect,
  fields: Parameters<typeof defineCollection>[0]["fields"],
  baseUrl = "/uploads"
): Promise<TestNextly> {
  await closeSite();
  const t = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    plugins: PLUGINS,
    collections: [defineCollection({ slug: "posts", fields })],
  });
  const uploads = await mkdtemp(path.join(tmpdir(), "nextly-copy-media-"));
  open = { t, uploads };
  getMediaStorage().registerPlugin({
    name: `copy-test-${randomUUID()}`,
    type: "local",
    collections: { media: true },
    adapter: new LocalStorageAdapter({ basePath: uploads, baseUrl }),
  });
  return t;
}

/** The site as the archive writer reads it. */
function sourceOf(t: TestNextly, dialect: TestDialect): SiteArchiveSource {
  const schema = getActiveExtensionSchema(dialect);
  if (!schema) throw new Error("no extension schema");
  return {
    dialect,
    db: t.adapter,
    registries: {
      collections: t.getService("collectionRegistryService"),
      singles: t.getService("singleRegistryService"),
      fieldGroups: t.getService("fieldGroupRegistryService"),
    },
    entries: t.getService("collectionsHandler"),
    singles: t.getService("singleEntryService"),
    mediaStorage: getMediaStorage().getAdapterForCollection("media"),
    languages: null,
    logger: t.getService("logger"),
    plugins: {
      installed: PLUGINS.map(({ name, version }) => ({ name, version })),
      archives: collectPluginArchives({ plugins: PLUGINS, schema }),
      contextOf: getInitializedPluginContext,
    },
  };
}

/** A copy's archive as written and read back: its bytes, and each part by path. */
interface CopyArchive {
  manifest: ArchiveManifest;
  bytes: Buffer;
  json: Map<string, unknown>;
  lines: Map<string, Row[]>;
  files: Map<string, Buffer>;
}

/** The archive the source writes for a copy, read back through the reader. */
async function copyArchiveOf(
  t: TestNextly,
  dialect: TestDialect
): Promise<CopyArchive> {
  const written = await writeSiteArchive(sourceOf(t, dialect), {
    history: true,
    mediaFiles: true,
    readAs: { overrideAccess: true },
    madeBy: null,
    madeFor: null,
    site: { siteId: null, environment: null },
  });
  const bytes = await bytesOf(written.stream);
  const opened = await openArchive(Readable.from([bytes]));
  const out: CopyArchive = {
    manifest: opened.manifest,
    bytes,
    json: new Map(),
    lines: new Map(),
    files: new Map(),
  };
  for await (const entry of opened.entries()) {
    if (entry.type === "json") out.json.set(entry.part.path, entry.value);
    if (entry.type === "lines") {
      const lines: Row[] = [];
      for await (const line of entry.lines) lines.push(line as Row);
      out.lines.set(entry.part.path, lines);
    }
    if (entry.type === "media-file") {
      out.files.set(entry.sha256, await bytesOf(entry.stream));
    }
  }
  return out;
}

/** The site's schema, described as an archive describes one. */
async function describedSchemaOf(t: TestNextly): Promise<DescribedSchema> {
  return schemaPart({
    collections: await t
      .getService("collectionRegistryService")
      .getAllCollections(),
    singles: await t.getService("singleRegistryService").getAllSingles(),
    fieldGroups: await t
      .getService("fieldGroupRegistryService")
      .getAllComponents(),
  }) as DescribedSchema;
}

async function createPost(t: TestNextly, data: Row): Promise<string> {
  const made = await t
    .getService("collectionsHandler")
    .createEntry({ collectionName: "posts", overrideAccess: true }, data);
  expect(made.success).toBe(true);
  return String((made.data as { id: string }).id);
}

/** Every row of every table, as text, by table. */
async function everyRow(t: TestNextly): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const table of await t.adapter.listTables()) {
    const rows = await t.adapter.queryStatement<Row>(
      sql`SELECT * FROM ${sql.identifier(table)}`
    );
    out.set(
      table,
      JSON.stringify(rows, (_key, value: unknown) =>
        typeof value === "bigint" ? String(value) : value
      )
    );
  }
  return out;
}

/**
 * The tables that keep content or settings: every table but the ones core
 * labels as the site's own working state and logs, which hold what was done
 * rather than what the site shows.
 */
function contentTables(rows: Map<string, string>): Map<string, string> {
  return new Map(
    [...rows].filter(
      ([table]) =>
        !Object.hasOwn(CORE_LABELS, table) ||
        CORE_LABELS[table].rest !== "runtime"
    )
  );
}

/** The tables where any of `needles` appears. */
function tablesHolding(
  rows: Map<string, string>,
  needles: readonly string[]
): string[] {
  return [...rows]
    .filter(([, text]) => needles.some(needle => text.includes(needle)))
    .map(([table]) => table)
    .sort();
}

/** A small PNG, different on every call. */
function png(): Promise<Buffer> {
  return sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: Math.floor(Math.random() * 256), g: 90, b: 40 },
    },
  })
    .png()
    .toBuffer();
}

describeEachDialect("a copy between two sites", dialect => {
  it("carries no secret of core's settings or a plugin's", async () => {
    const t = await openSite(dialect, [text({ name: "title" })]);
    const secret = (place: string) => ({
      label: place,
      value: `${place}-${randomUUID()}`,
    });
    const seeds = [
      secret("email-provider-key"),
      secret("webhook-address"),
      secret("webhook-signing-secret"),
      secret("api-key"),
      secret("setup-token"),
      secret("plugin-setting"),
      secret("plugin-table"),
    ];
    const value = (label: string) =>
      seeds.find(seed => seed.label === label)?.value ?? "";
    const owner = (await t.nextly.users.create({
      email: `owner-${randomUUID()}@example.com`,
      password: "Str0ng!Passw0rd#2026",
      data: { name: "Owner" },
    })) as unknown as { item?: { id?: string }; id?: string };
    const ownerId = String(owner.item?.id ?? owner.id);
    const now = new Date();
    const applicationName = `Harbor Café ${randomUUID()}`;

    await t.adapter.insert("site_settings", {
      id: randomUUID(),
      application_name: applicationName,
      updated_at: now,
    });
    await t.adapter.insert("email_providers", {
      id: randomUUID(),
      name: "Production mail",
      type: "resend",
      from_email: "hello@harborcafe.com",
      configuration: { apiKey: value("email-provider-key") },
      is_default: true,
      created_at: now,
      updated_at: now,
    });
    await t.adapter.insert("nextly_webhooks", {
      id: randomUUID(),
      name: "Orders",
      url: `https://hooks.example/${value("webhook-address")}`,
      event_types: ["entry.created"],
      secret_hash: [value("webhook-signing-secret")],
      secret_prefix: "whsec",
      created_at: now,
      updated_at: now,
    });
    await t.adapter.insert("api_keys", {
      id: randomUUID(),
      name: "Deploys",
      key_hash: value("api-key"),
      key_prefix: "nx_live",
      token_type: "read-only",
      user_id: ownerId,
      created_at: now,
      updated_at: now,
    });
    await t.adapter.insert("nextly_meta", {
      key: SETUP_TOKEN_META_KEY,
      value: JSON.stringify(value("setup-token")),
      updated_at: now,
    });
    await t.adapter.insert("nextly_plugin_settings", {
      owner: ARCHIVE_PLUGIN,
      key: "token",
      value: value("plugin-setting"),
      is_secret: true,
      updated_at: now,
    });
    const ctx = getInitializedPluginContext(ARCHIVE_PLUGIN);
    if (!ctx) throw new Error("the fixture plugin did not start");
    await ctx.db.insert(notes, {
      id: randomUUID(),
      title: "A note",
      apiToken: value("plugin-table"),
      scratch: "scratch",
    });
    await createPost(t, { title: "Hello" });

    // The control: every secret reached the source's rows, where the scan
    // finds it.
    const stored = [...(await everyRow(t))].map(([where, content]) => ({
      where,
      content,
    }));
    expect(
      new Set(findSeededSecrets(stored, seeds).map(found => found.label))
    ).toEqual(new Set(seeds.map(seed => seed.label)));

    const archive = await copyArchiveOf(t, dialect);
    const parts = (await tarFiles(archive.bytes)).map(file => ({
      where: file.name,
      content: file.body,
    }));
    expect(findSeededSecrets(parts, seeds)).toEqual([]);
    // And the scan reads inside the archive: the site's name is a content
    // setting, and it is there.
    expect(
      findSeededSecrets(parts, [{ label: "name", value: applicationName }])
        .length
    ).toBeGreaterThan(0);
  });

  it("is refused before anything is written when the target lacks a field the content needs", async () => {
    const source = await openSite(dialect, [
      text({ name: "title" }),
      text({ name: "subtitle" }),
    ]);
    await createPost(source, { title: "Hello", subtitle: "From the sea" });
    const archive = await copyArchiveOf(source, dialect);
    const copy = archive.json.get("schema/schema.json") as DescribedSchema;
    const carried = carriedEntities(archive.manifest);
    expect(carried.collections).toContain("posts");
    // The control: the copy fits the site it came from, described as the
    // target is described below.
    const sourceSchema = await describedSchemaOf(source);
    expect(() =>
      assertSchemaFits({ copy, target: sourceSchema, carried })
    ).not.toThrow();

    const target = await openSite(dialect, [text({ name: "title" })]);
    await createPost(target, { title: "The target's own" });
    const before = contentTables(await everyRow(target));
    let refusal: unknown;
    try {
      assertSchemaFits({
        copy,
        target: await describedSchemaOf(target),
        carried,
      });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeDefined();
    const message = (refusal as { publicMessage?: string }).publicMessage;
    expect(message).toContain('the field "subtitle" of the collection "posts"');
    expect(message).toMatch(/deploy the schema first/i);
    expect(contentTables(await everyRow(target))).toEqual(before);
  });

  it("leaves nothing on the target pointing at the source's files", async () => {
    const source = await openSite(dialect, [
      text({ name: "title" }),
      richText({ name: "body" }),
    ]);
    const image = await png();
    const uploaded = await source.nextly.media.upload({
      file: {
        data: image,
        name: "logo.png",
        mimetype: "image/png",
        size: image.length,
      },
    });
    const sourcePath = uploaded.url;
    expect(sourcePath.startsWith("/uploads/")).toBe(true);
    const sourceFull = `${SOURCE_ORIGIN}${sourcePath}`;
    await source.adapter.insert("site_settings", {
      id: randomUUID(),
      application_name: "Harbor Café",
      site_url: SOURCE_ORIGIN,
      logo_url: sourceFull,
      updated_at: new Date(),
    });
    const body = {
      root: {
        type: "root",
        children: [
          { type: "image", src: sourcePath, altText: "Logo" },
          { type: "image", src: sourceFull, altText: "Logo again" },
          // The item's route on the source's site, asked with a version.
          {
            type: "image",
            src: `${SOURCE_ORIGIN}/api/media/${uploaded.id}/raw?v=1a2b`,
            altText: "Logo by its route",
          },
        ],
      },
    };
    await createPost(source, { title: "Hello", body });
    const archive = await copyArchiveOf(source, dialect);
    const records = archive.lines.get("media/index.ndjson") ?? [];
    expect(records.map(record => record.id)).toEqual([uploaded.id]);
    const posts = [...archive.lines]
      .filter(([where]) => where.startsWith("content/posts/"))
      .flatMap(([, lines]) => lines);
    const settings = archive.json.get("settings/content.json") as {
      tables: Record<string, Row[]>;
    };

    const target = await openSite(
      dialect,
      [text({ name: "title" }), richText({ name: "body" })],
      TARGET_STORAGE
    );
    // The import's first pass: the file in the target's own storage, the
    // entries as the archive holds them, still naming the source's files.
    const record = records[0] as unknown as MediaAddresses & {
      sha256: string;
    };
    const file = archive.files.get(record.sha256);
    if (!file) throw new Error("the archive holds no file for the record");
    const stored = await target.nextly.media.upload({
      file: {
        data: file,
        name: "logo.png",
        mimetype: "image/png",
        size: file.length,
      },
    });
    const [targetRecord] = (await target.adapter.select("media", {
      where: { and: [{ column: "id", op: "=", value: stored.id }] },
    })) as unknown as MediaAddresses[];
    expect(targetRecord.url.startsWith(TARGET_STORAGE)).toBe(true);
    for (const post of posts) {
      await createPost(target, post.values as Row);
    }
    const applied = contentSettingsToApply(settings.tables, {
      dialect,
      // The secrets the target's plugins declare, as the target runs them.
      secretSettings: Object.fromEntries(
        PLUGINS.map(plugin => [plugin.name, plugin.capabilities?.secrets ?? []])
      ),
    });
    const map = copyReferenceMap(
      [{ source: record, target: { ...targetRecord, id: stored.id } }],
      { source: SOURCE_ORIGIN, target: TARGET_ORIGIN }
    );
    // Written over the target's own row column by column, as an import
    // writes settings, or as its row where it has none yet.
    const [own] = (await target.adapter.select("site_settings", {})) as Row[];
    for (const row of rewriteSettingAddresses(applied, map).site_settings ??
      []) {
      // The archive holds values as JSON; an import converts each for its
      // database, which here is only the time of the write.
      const { id, ...columns }: Row = { ...row, updated_at: new Date() };
      if (own === undefined) {
        await target.adapter.insert("site_settings", { id, ...columns });
      } else {
        await target.adapter.update("site_settings", columns, {
          and: [{ column: "id", op: "=", value: String(own.id) }],
        });
      }
    }

    const sourceAddresses = [SOURCE_ORIGIN, sourcePath];
    // The controls: the settings the copy applies named the source's logo
    // before their addresses moved, and until the rewrite the target's posts
    // still name the source's file, where the search sees it.
    expect(JSON.stringify(applied)).toContain(sourceFull);
    const beforeRewrite = tablesHolding(
      contentTables(await everyRow(target)),
      sourceAddresses
    );
    expect(beforeRewrite.some(table => table.includes("posts"))).toBe(true);

    const site = await describeStoredContent({
      collections: target.getService("collectionRegistryService"),
      singles: target.getService("singleRegistryService"),
      fieldGroups: target.getService("fieldGroupRegistryService"),
      tableExists: table => target.adapter.tableExists(table),
    });
    await target.adapter.transaction(tx =>
      rewriteStoredReferences(
        {
          db: tx,
          site,
          maxParamsPerQuery: target.adapter.getCapabilities().maxParamsPerQuery,
        },
        // The copy's map carries the media ids, as the import's would.
        map
      )
    );

    expect(
      tablesHolding(contentTables(await everyRow(target)), sourceAddresses)
    ).toEqual([]);
    const settingsRows = (await target.adapter.select(
      "site_settings",
      {}
    )) as Row[];
    expect(settingsRows).toHaveLength(1);
    expect(settingsRows[0].logoUrl).toBe(targetRecord.url);
    // The target keeps its own address: the copy never carries the source's.
    expect(settingsRows[0].siteUrl ?? null).toBe(own?.siteUrl ?? null);
    // Both images in the post now show the target's file.
    const postsTable = site.collections.find(c => c.slug === "posts")?.table;
    const postRows = (await everyRow(target)).get(String(postsTable)) ?? "";
    expect(postRows.split(targetRecord.url).length - 1).toBe(2);
    expect(postRows).toContain(
      `${TARGET_ORIGIN}/api/media/${stored.id}/raw?v=1a2b`
    );
  });
});
