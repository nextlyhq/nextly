/**
 * A real site written as one `.nextly` file, on every dialect, and read back
 * through the reader.
 *
 * The site holds a translated collection with its own status per language
 * and a history, a translated Single, two media records of one file (one
 * with a stale fingerprint left by an earlier release, one with none), a
 * collection with a password field, the site's settings, and the fixture
 * plugins: one whose tables go through its archive hook, one with a table and
 * no hook. Each case writes the site with the options it is about and reads
 * the file back with `openArchive`, so every part it looks at has been
 * checked against its manifest and its schema on the way.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import sharp from "sharp";
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  defineCollection,
  defineSingle,
  password,
  text,
} from "../../../../config";
import { getInitializedPluginContext } from "../../../../di/register";
import {
  archivePlugin,
  ARCHIVE_PLUGIN,
  counters,
  NO_HOOK_PLUGIN,
  noHookPlugin,
  notes,
} from "../../../../plugins/__tests__/fixtures/archive-plugin";
import { userWhoMay } from "../../../../__tests__/fixtures/permission-holders";
import { describeEachDialect } from "../../../../plugins/__tests__/helpers/dialect-matrix";
import { collectPluginArchives } from "../../../../plugins/archive/collect";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { consoleLogger } from "../../../../shared/types";
import { LocalStorageAdapter } from "../../../../storage/adapters/local-adapter";
import { getMediaStorage } from "../../../../storage/storage";
import { getActiveExtensionSchema } from "../../../schema/extension/active-schema";
import { AI_ACCESS_META_KEY } from "../../../command-door/ai-access-level";
import { contentHashOf } from "../../../media/hash-backfill/content-hash";
import { MetaService } from "../../../meta/services/meta-service";
import { VersionsRepository } from "../../../versions/versions-repository";
import { findSeededSecrets } from "../../secrets/scan";
import { mediaFilePath } from "../format";
import { openArchive } from "../read-archive";
import type { ArchiveManifest } from "../schemas/manifest";
import {
  writeSiteArchive,
  type SiteArchiveOptions,
  type SiteArchiveSource,
} from "../site/site-archive";

import { bytesOf, tarFiles } from "./helpers/fixture-archive";

const LANGUAGES = { default: "en", all: ["en", "de"] };

/** Values seeded into places that must never leave in an export, by what they are. */
const SEEDS = {
  pluginSecret: `plugin-secret-${randomUUID()}`,
  pluginUnlabelled: `plugin-unlabelled-${randomUUID()}`,
  pluginSecretSetting: `plugin-setting-${randomUUID()}`,
  siteAddress: `https://site-${randomUUID()}.example`,
  adminEmail: `admin-${randomUUID()}@example.com`,
  memberPassword: `Pa55!${randomUUID()}`,
  // A value stored snapshots hold under a field that is a password now, as
  // one captured before the field became a password holds it.
  memberOldPin: `old-pin-${randomUUID()}`,
};

/** A field value no reader but a trusted one may read. */
const INTERNAL_NOTE = `internal-note-${randomUUID()}`;

/** German values of a collection no person may read in German. */
const GERMAN_NOTE = `german-note-${randomUUID()}`;
const GERMAN_DRAFT = `german-draft-${randomUUID()}`;

/** A value that must leave, so the scan is shown to see inside the file. */
const CONTENT_MARK = `content-mark-${randomUUID()}`;

interface Site {
  t: TestNextly;
  dialect: TestDialect;
  uploads: string;
  author: string;
  post: string;
  draftOnly: string;
  image: Buffer;
  media: { stale: string; none: string };
}

/** A small PNG, different on every call. */
function png(): Promise<Buffer> {
  return sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: Math.floor(Math.random() * 256), g: 40, b: 90 },
    },
  })
    .png()
    .toBuffer();
}

/**
 * Two uploads of one image, two records of one file's bytes: one left with
 * the fingerprint of a file it no longer holds, one with none, and a tag
 * list.
 */
async function seedMedia(
  t: TestNextly
): Promise<{ image: Buffer; stale: string; none: string }> {
  // Two uploads of one image: two records, one file's bytes.
  const image = await png();
  const ids: string[] = [];
  for (const name of ["one.png", "two.png"]) {
    const item = await t.nextly.media.upload({
      file: { data: image, name, mimetype: "image/png", size: image.length },
    });
    ids.push(item.id);
  }
  const [stale, none] = ids;
  // Tags as a list on every database: the adapter stores and reads the tag
  // list the same way whichever database keeps it.
  await t.adapter.update(
    "media",
    { tags: ["hero", "brand"] },
    { and: [{ column: "id", op: "=", value: stale }] }
  );
  // An earlier release that replaced the file left the old fingerprint; and
  // a record stored before fingerprints existed has none.
  await t.adapter.update(
    "media",
    { sha256: "0".repeat(64) },
    {
      and: [{ column: "id", op: "=", value: stale }],
    }
  );
  await t.adapter.update(
    "media",
    { sha256: null },
    {
      and: [{ column: "id", op: "=", value: none }],
    }
  );
  return { image, stale, none };
}

/** The fixture plugin's own rows, the site's settings and a plugin's settings. */
async function seedPluginRowsAndSettings(t: TestNextly): Promise<void> {
  const ctx = getInitializedPluginContext(ARCHIVE_PLUGIN);
  if (!ctx) throw new Error("the fixture plugin did not start");
  await ctx.db.insert(counters, { slug: "visits", value: 3 });
  await ctx.db.insert(notes, {
    id: randomUUID(),
    title: "A note",
    apiToken: SEEDS.pluginSecret,
    scratch: SEEDS.pluginUnlabelled,
  });

  await t.adapter.insert("site_settings", {
    id: randomUUID(),
    applicationName: "Harbor Cafe",
    siteUrl: SEEDS.siteAddress,
    adminEmail: SEEDS.adminEmail,
    updatedAt: new Date(),
  });
  await t.adapter.insert("nextly_plugin_settings", {
    owner: ARCHIVE_PLUGIN,
    key: "greeting",
    value: JSON.stringify("Welcome aboard"),
    isSecret: false,
    updatedAt: new Date(),
  });
  // A key the plugin labels `settings`, beside `greeting`, which it labels
  // nothing.
  await t.adapter.insert("nextly_plugin_settings", {
    owner: ARCHIVE_PLUGIN,
    key: "siteTitle",
    value: JSON.stringify("Harbor"),
    isSecret: false,
    updatedAt: new Date(),
  });
  await t.adapter.insert("nextly_plugin_settings", {
    owner: ARCHIVE_PLUGIN,
    key: "token",
    value: SEEDS.pluginSecretSetting,
    isSecret: true,
    updatedAt: new Date(),
  });
}

/**
 * A version and a pending change of the member, each holding `pin` as a
 * snapshot captured before `pin` became a password field holds it: plain.
 */
async function seedOldPinSnapshots(
  t: TestNextly,
  memberId: string,
  author: string
): Promise<void> {
  const ref = {
    scopeKind: "collection" as const,
    scopeSlug: "members",
    entryId: memberId,
  };
  const snapshot = { name: "Member", pin: SEEDS.memberOldPin };
  const versions = new VersionsRepository(t.adapter);
  await versions.insertVersion({
    ref,
    versionNo: 1,
    status: "published",
    isAutosave: false,
    snapshot,
    locale: null,
    createdBy: author,
  });
  await versions.upsertWorkingDraft({
    ref,
    locale: null,
    snapshot,
    createdBy: author,
  });
}

async function boot(dialect: TestDialect): Promise<Site> {
  const t = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    plugins: [archivePlugin, noHookPlugin],
    collections: [
      defineCollection({
        slug: "posts",
        localized: true,
        status: true,
        fields: [
          text({ name: "title", localized: false }),
          text({ name: "heading" }),
          // Read by no one but a trusted reader.
          text({
            name: "internalNote",
            localized: false,
            access: { read: () => false },
          }),
        ],
      }),
      defineCollection({
        slug: "members",
        fields: [text({ name: "name" }), password({ name: "pin" })],
      }),
      // A read rule that keeps one entry from anyone but a trusted reader.
      defineCollection({
        slug: "journal",
        status: true,
        access: { read: () => ({ title: { not_equals: "Hidden" } }) },
        fields: [text({ name: "title" })],
      }),
      // Readable in any language but German, by anyone but a trusted reader.
      defineCollection({
        slug: "diary",
        localized: true,
        status: true,
        access: {
          read: ({ locale }: { locale?: string }) => locale !== "de",
        },
        fields: [
          text({ name: "title", localized: false }),
          text({ name: "note" }),
        ],
      }),
      // Kept out of the admin's lists, as a plugin's saved sections are:
      // still the site's content.
      defineCollection({
        slug: "saved-sections",
        admin: { hidden: true },
        fields: [text({ name: "label" })],
      }),
      // A plugin's own records, closed to every reader but itself.
      defineCollection({
        slug: "retired-ids",
        internal: true,
        timestamps: false,
        access: {
          create: () => false,
          update: () => false,
          delete: () => false,
          read: () => false,
        },
        fields: [text({ name: "identity", localized: false })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "home",
        localized: true,
        fields: [text({ name: "headline" })],
      }),
      // Never saved: it has no document, and writing the archive must not
      // make one.
      defineSingle({ slug: "about", fields: [text({ name: "story" })] }),
      // A Single readable in any language but German.
      defineSingle({
        slug: "notice",
        localized: true,
        access: {
          read: ({ locale }: { locale?: string }) => locale !== "de",
        },
        fields: [text({ name: "message" })],
      }),
      // Kept out of the admin's navigation, as a plugin's site code is.
      defineSingle({
        slug: "site-code",
        admin: { hidden: true },
        fields: [text({ name: "head" })],
      }),
    ],
  });
  const uploads = await mkdtemp(path.join(tmpdir(), "nextly-archive-media-"));
  getMediaStorage().registerPlugin({
    name: `archive-test-${randomUUID()}`,
    type: "local",
    collections: { media: true },
    adapter: new LocalStorageAdapter({
      basePath: uploads,
      baseUrl: "/uploads",
    }),
  });

  const users = (await t.nextly.users.create({
    email: `author-${randomUUID()}@example.com`,
    password: "Str0ng!Passw0rd#2026",
    data: { name: "Author" },
  })) as unknown as { item?: { id?: string }; id?: string };
  const author = String(users.item?.id ?? users.id);

  const made = await t.nextly.create({
    collection: "posts",
    data: {
      title: CONTENT_MARK,
      heading: "Hello",
      internalNote: INTERNAL_NOTE,
      status: "published",
    },
    locale: "en",
    user: { id: author },
    overrideAccess: true,
  });
  const post = (made.item as { id: string }).id;
  await t.nextly.update({
    collection: "posts",
    id: post,
    data: { heading: "Hallo", _overwrite: true } as never,
    locale: "de",
    overrideAccess: true,
  });
  const draft = await t.nextly.create({
    collection: "posts",
    data: { title: "Draft only", heading: "Later", status: "draft" },
    locale: "en",
    overrideAccess: true,
  });
  const draftOnly = (draft.item as { id: string }).id;
  // A change to the published post not published yet: its working draft.
  await new VersionsRepository(t.adapter).upsertWorkingDraft({
    ref: { scopeKind: "collection", scopeSlug: "posts", entryId: post },
    locale: "en",
    snapshot: {
      title: CONTENT_MARK,
      heading: "Hello again",
      internalNote: INTERNAL_NOTE,
    },
    createdBy: author,
  });
  const member = await t.nextly.create({
    collection: "members",
    data: { name: "Member", pin: SEEDS.memberPassword },
    overrideAccess: true,
  });
  await seedOldPinSnapshots(t, (member.item as { id: string }).id, author);
  for (const title of ["Shown", "Hidden"]) {
    await t.nextly.create({
      collection: "journal",
      data: { title, status: "published" },
      overrideAccess: true,
    });
  }
  const diary = await t.nextly.create({
    collection: "diary",
    data: { title: "Day one", note: "Morning", status: "published" },
    locale: "en",
    overrideAccess: true,
  });
  const diaryId = (diary.item as { id: string }).id;
  await t.nextly.update({
    collection: "diary",
    id: diaryId,
    data: { note: GERMAN_NOTE, _overwrite: true } as never,
    locale: "de",
    overrideAccess: true,
  });
  await new VersionsRepository(t.adapter).upsertWorkingDraft({
    ref: { scopeKind: "collection", scopeSlug: "diary", entryId: diaryId },
    locale: "de",
    snapshot: { title: "Day one", note: GERMAN_DRAFT },
    createdBy: author,
  });
  await t.nextly.create({
    collection: "saved-sections",
    data: { label: "Hero" },
    overrideAccess: true,
  });
  await t.nextly.create({
    collection: "retired-ids",
    data: { identity: "card.subtitle" },
    overrideAccess: true,
  });
  await t.nextly.updateSingle({
    slug: "notice",
    data: { message: "Open today", _overwrite: true },
    locale: "en",
    overrideAccess: true,
  } as never);
  const notice = (await t
    .getService("singleEntryService")
    .get("notice", { overrideAccess: true })) as { data?: { id?: string } };
  for (const [locale, message] of [
    ["en", "Open late today"],
    ["de", GERMAN_DRAFT],
  ] as const) {
    await new VersionsRepository(t.adapter).upsertWorkingDraft({
      ref: {
        scopeKind: "single",
        scopeSlug: "notice",
        entryId: String(notice.data?.id),
      },
      locale,
      snapshot: { message },
      createdBy: author,
    });
  }
  await t.nextly.updateSingle({
    slug: "site-code",
    data: { head: "<meta name=x>", _overwrite: true },
    overrideAccess: true,
  } as never);
  await t.nextly.updateSingle({
    slug: "home",
    data: { headline: "Welcome", _overwrite: true },
    locale: "en",
    overrideAccess: true,
  } as never);

  const { image, stale, none } = await seedMedia(t);
  await seedPluginRowsAndSettings(t);
  return {
    t,
    dialect,
    uploads,
    author,
    post,
    draftOnly,
    image,
    media: { stale, none },
  };
}

/** The site's services, as the archive reads it through them. */
function sourceOf(site: Site): SiteArchiveSource {
  const { t, dialect } = site;
  const plugins = [archivePlugin, noHookPlugin];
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
    languages: LANGUAGES,
    logger: t.getService("logger"),
    plugins: {
      installed: plugins.map(({ name, version }) => ({ name, version })),
      archives: collectPluginArchives({ plugins, schema }),
      contextOf: getInitializedPluginContext,
    },
  };
}

/** One archive of the site, read back whole through the reader. */
interface ReadBack {
  manifest: ArchiveManifest;
  bytes: Buffer;
  json: Map<string, unknown>;
  lines: Map<string, unknown[]>;
  files: Map<string, Buffer>;
  warnings: Awaited<ReturnType<typeof writeSiteArchive>>["warnings"];
}

async function archiveOf(
  site: Site,
  options: Pick<SiteArchiveOptions, "history" | "mediaFiles"> & {
    readAs?: SiteArchiveOptions["readAs"];
  }
): Promise<ReadBack> {
  const written = await writeSiteArchive(sourceOf(site), {
    readAs: { overrideAccess: true },
    ...options,
    madeBy: { kind: "person", id: site.author, name: "Author" },
    madeFor: null,
    site: { siteId: null, environment: "local" },
  });
  const bytes = await bytesOf(written.stream);
  const opened = await openArchive(Readable.from([bytes]));
  const out: ReadBack = {
    manifest: opened.manifest,
    bytes,
    json: new Map(),
    lines: new Map(),
    files: new Map(),
    warnings: written.warnings,
  };
  for await (const entry of opened.entries()) {
    if (entry.type === "json") out.json.set(entry.part.path, entry.value);
    if (entry.type === "lines") {
      const lines: unknown[] = [];
      for await (const line of entry.lines) lines.push(line);
      out.lines.set(entry.part.path, lines);
    }
    if (entry.type === "media-file") {
      out.files.set(entry.sha256, await bytesOf(entry.stream));
    }
  }
  expect(opened.manifest).toEqual(written.manifest);
  return out;
}

/** Every line of a part kind, across its parts. */
function linesOf(
  read: ReadBack,
  prefix: string
): Array<Record<string, unknown>> {
  return [...read.lines.entries()]
    .filter(([path]) => path.startsWith(prefix))
    .flatMap(([, lines]) => lines as Array<Record<string, unknown>>);
}

describeEachDialect("a site written as one .nextly file", dialect => {
  let site: Site;

  beforeAll(async () => {
    site = await boot(dialect);
  });

  afterAll(async () => {
    await site?.t.destroy();
    if (site) await rm(site.uploads, { recursive: true, force: true });
  });

  it("writes each entry once, with every language and its status, its dates and its author, and no history unless asked", async () => {
    const read = await archiveOf(site, { history: false, mediaFiles: true });
    const posts = linesOf(read, "content/posts/");
    const post = posts.find(line => line.id === site.post);
    expect(posts.map(line => line.id).sort()).toEqual(
      [site.post, site.draftOnly].sort()
    );
    expect(post).toMatchObject({
      status: "published",
      createdBy: site.author,
      values: { title: CONTENT_MARK },
      languages: {
        en: { values: { heading: "Hello" }, status: "published" },
        de: { values: { heading: "Hallo" }, status: "draft" },
      },
    });
    expect(post?.workingDrafts).toEqual([
      expect.objectContaining({
        locale: "en",
        snapshot: {
          title: CONTENT_MARK,
          heading: "Hello again",
          internalNote: INTERNAL_NOTE,
        },
        createdBy: site.author,
      }),
    ]);
    expect(typeof post?.createdAt).toBe("string");
    expect(typeof post?.updatedAt).toBe("string");
    expect(posts.find(line => line.id === site.draftOnly)).toMatchObject({
      status: "draft",
      createdBy: null,
    });
    expect(read.json.get("singles/home.json")).toMatchObject({
      languages: { en: { values: { headline: "Welcome" } } },
    });
    expect(read.json.has("singles/about.json")).toBe(false);
    // Hidden from the admin, and still the site's: a hidden collection, a
    // collection only its plugin may read, and a hidden Single all go.
    expect(linesOf(read, "content/saved-sections/")).toEqual([
      expect.objectContaining({
        values: expect.objectContaining({ label: "Hero" }),
      }),
    ]);
    expect(linesOf(read, "content/retired-ids/")).toEqual([
      expect.objectContaining({
        values: expect.objectContaining({ identity: "card.subtitle" }),
      }),
    ]);
    expect(read.json.get("singles/site-code.json")).toMatchObject({
      values: { head: "<meta name=x>" },
    });
    const about = (
      await site.t.getService("singleRegistryService").getAllSingles()
    ).find(record => record.slug === "about");
    expect(await site.t.adapter.select(String(about?.tableName), {})).toEqual(
      []
    );
    expect(read.manifest.options.history).toBe(false);
    expect(read.manifest.parts.some(part => part.kind === "versions")).toBe(
      false
    );
    expect(read.manifest.counts.versions).toBe(0);
    expect(read.manifest.counts.entries).toEqual({
      posts: 2,
      members: 1,
      journal: 2,
      diary: 1,
      "saved-sections": 1,
      "retired-ids": 1,
    });
    expect(
      (
        read.json.get("schema/schema.json") as {
          collections: Array<{ slug: string }>;
        }
      ).collections
        .map(each => each.slug)
        .sort()
    ).toEqual([
      "archive-items",
      "diary",
      "journal",
      "members",
      "posts",
      "retired-ids",
      "saved-sections",
    ]);
    expect(read.manifest.source.database).toBe(dialect);
    expect(read.manifest.languages).toEqual(LANGUAGES);
  });

  it("writes the version history when asked", async () => {
    const read = await archiveOf(site, { history: true, mediaFiles: false });
    const versions = linesOf(read, "versions/collections/posts/");
    expect(versions.length).toBeGreaterThan(0);
    // The working draft goes with its entry, never into the history.
    expect(JSON.stringify(versions)).not.toContain("Hello again");
    expect(
      versions.every(
        line => line.entryId === site.post || line.entryId === site.draftOnly
      )
    ).toBe(true);
    expect(versions).toContainEqual(
      expect.objectContaining({
        entryId: site.post,
        versionNo: 1,
        status: "published",
      })
    );
    expect(read.manifest.counts.versions).toBe(
      linesOf(read, "versions/").length
    );
  });

  it("stores a file two records share once, under the SHA-256 of its bytes, whatever a record says", async () => {
    const read = await archiveOf(site, { history: false, mediaFiles: true });
    const real = contentHashOf(site.image);
    const records = linesOf(read, "media/index.ndjson");
    expect(records.map(record => [record.id, record.sha256]).sort()).toEqual(
      [
        [site.media.stale, real],
        [site.media.none, real],
      ].sort()
    );
    expect([...read.files.keys()]).toEqual([real]);
    // Tags are a list whichever database kept them.
    expect(
      records.find(record => record.id === site.media.stale)?.tags
    ).toEqual(["hero", "brand"]);
    expect(read.files.get(real)).toEqual(site.image);
    expect(read.manifest.counts.media).toMatchObject({ records: 2, files: 1 });
    expect(
      (await tarFiles(read.bytes)).filter(
        file => file.name === mediaFilePath(real)
      )
    ).toHaveLength(1);
    // The record with no fingerprint has the one the archive read; the one
    // with a stale fingerprint keeps its own, which no archive relies on.
    const rows = (await site.t.adapter.select("media", {})) as Array<{
      id: string;
      sha256: string | null;
    }>;
    expect(rows.find(row => row.id === site.media.none)?.sha256).toBe(real);
    expect(rows.find(row => row.id === site.media.stale)?.sha256).toBe(
      "0".repeat(64)
    );
  });

  it("keeps the records and leaves the files out when asked", async () => {
    const read = await archiveOf(site, { history: false, mediaFiles: false });
    expect(read.files.size).toBe(0);
    expect(read.manifest.options.mediaFiles).toBe(false);
    expect(read.manifest.counts.media).toMatchObject({
      records: 2,
      files: 0,
      fileBytes: 0,
    });
    expect(
      linesOf(read, "media/index.ndjson")
        .map(record => record.id)
        .sort()
    ).toEqual([site.media.stale, site.media.none].sort());
    expect(
      (await tarFiles(read.bytes)).some(file =>
        file.name.startsWith("media/files/")
      )
    ).toBe(false);
  });

  it("never writes a credential, a secret, a setting of this site alone or an unlabelled plugin column", async () => {
    const ctx = getInitializedPluginContext(ARCHIVE_PLUGIN);
    const members = (
      await site.t.getService("collectionRegistryService").getAllCollections()
    ).find(record => record.slug === "members");
    // The password is stored as a hash: the hash is what could leak.
    const [member] = (await site.t.adapter.select(
      String(members?.tableName),
      {}
    )) as Array<Record<string, unknown>>;
    const seeds = [
      ...Object.entries(SEEDS).map(([label, value]) => ({ label, value })),
      { label: "memberPasswordHash", value: String(member?.pin) },
    ];
    expect(String(member?.pin)).not.toBe(SEEDS.memberPassword);
    // The control: every seed reached the database, and the scan sees it there.
    const stored = [
      ...(await Promise.all(
        [
          "site_settings",
          "nextly_plugin_settings",
          String(members?.tableName),
          "nextly_versions",
        ].map(async table => ({
          where: table,
          content: JSON.stringify(await site.t.adapter.select(table, {})),
        }))
      )),
      {
        where: "notes",
        content: JSON.stringify(await ctx?.db.select(notes).all()),
      },
    ];
    expect(
      new Set(findSeededSecrets(stored, seeds).map(found => found.label))
    ).toEqual(
      new Set([
        ...Object.keys(SEEDS).filter(label => label !== "memberPassword"),
        "memberPasswordHash",
      ])
    );
    for (const history of [false, true]) {
      const read = await archiveOf(site, { history, mediaFiles: true });
      const parts = (await tarFiles(read.bytes)).map(file => ({
        where: file.name,
        content: file.body,
      }));
      expect(findSeededSecrets(parts, seeds)).toEqual([]);
      // And the scan reads inside the file: a content value is found.
      expect(
        findSeededSecrets(parts, [{ label: "content", value: CONTENT_MARK }])
          .length
      ).toBeGreaterThan(0);
      expect(read.warnings.unlabelled).toContainEqual(
        expect.objectContaining({ column: "scratch" })
      );
      // The plugin labels its settings keys, and the writer applies those
      // labels: `siteTitle`, labelled `settings`, moves with content;
      // `greeting`, which a plugin that labels its keys leaves unlabelled,
      // stays home and is named among the unlabelled, rather than moving as
      // every setting not declared secret did before the labels reached the
      // writer; `token` is still a declared secret.
      const settings = read.json.get("settings/content.json") as {
        tables: Record<string, Array<Record<string, unknown>>>;
      };
      expect(
        settings.tables.nextly_plugin_settings?.map(row => row.key)
      ).toEqual(["siteTitle"]);
      expect(read.warnings.unlabelled).toContainEqual({
        table: "nextly_plugin_settings",
        row: `${ARCHIVE_PLUGIN}: greeting`,
      });
    }
  });

  it("never writes the site's AI access level, which stays with the site it was set on", async () => {
    const meta = new MetaService(site.t.adapter, consoleLogger);
    const mark = `ai-access-change-${randomUUID()}`;
    await meta.set(AI_ACCESS_META_KEY, {
      changeId: mark,
      level: "full",
      changedAt: new Date().toISOString(),
      changedBy: null,
      via: "settings",
    });
    try {
      const seeds = [{ label: "aiAccessLevel", value: mark }];
      // The control: the database holds it, and the scan sees it there.
      const stored = await site.t.adapter.select("nextly_meta", {});
      expect(
        findSeededSecrets(
          [{ where: "nextly_meta", content: JSON.stringify(stored) }],
          seeds
        ).map(found => found.label)
      ).toContain("aiAccessLevel");
      const read = await archiveOf(site, { history: true, mediaFiles: false });
      const parts = (await tarFiles(read.bytes)).map(file => ({
        where: file.name,
        content: file.body,
      }));
      expect(findSeededSecrets(parts, seeds)).toEqual([]);
      expect(
        parts.filter(part => String(part.content).includes(AI_ACCESS_META_KEY))
      ).toEqual([]);
    } finally {
      await meta.delete(AI_ACCESS_META_KEY);
    }
  });

  it("carries for a person only what the person may read, in entries, pending changes and history alike", async () => {
    const editor = await userWhoMay(site.t, randomUUID(), "read", [
      "posts",
      "members",
      "journal",
      "diary",
      "notice",
    ]);
    const control = await archiveOf(site, { history: true, mediaFiles: false });
    // The control: a trusted archive holds the value in the entry, its
    // pending change and its history.
    const found = (read: ReadBack) =>
      findSeededSecrets(
        [{ where: "archive", content: read.bytes }],
        [{ label: "internal", value: INTERNAL_NOTE }]
      ).length;
    expect(found(control)).toBeGreaterThan(0);
    expect(
      JSON.stringify(linesOf(control, "versions/collections/posts/"))
    ).toContain(INTERNAL_NOTE);

    const read = await archiveOf(site, {
      history: true,
      mediaFiles: false,
      readAs: { overrideAccess: false, user: { id: editor } },
    });
    expect(found(read)).toBe(0);
    const post = linesOf(read, "content/posts/").find(
      line => line.id === site.post
    );
    expect(post?.values).toMatchObject({ title: CONTENT_MARK });
    expect(post?.workingDrafts).toEqual([
      expect.objectContaining({
        snapshot: { title: CONTENT_MARK, heading: "Hello again" },
      }),
    ]);
    expect(linesOf(read, "versions/collections/posts/").length).toBeGreaterThan(
      0
    );
    // An entry a read rule keeps from the person is in neither the content
    // nor the history, though a trusted archive holds both.
    const titles = (read: ReadBack) =>
      linesOf(read, "content/journal/").map(
        line => (line.values as { title: string }).title
      );
    const journalHistory = (read: ReadBack) =>
      new Set(
        linesOf(read, "versions/collections/journal/").map(line => line.entryId)
      );
    expect(titles(control).sort()).toEqual(["Hidden", "Shown"]);
    expect(journalHistory(control).size).toBe(2);
    expect(titles(read)).toEqual(["Shown"]);
    const shown = linesOf(read, "content/journal/")[0].id;
    expect([...journalHistory(read)]).toEqual([shown]);
    // A document the person may read in English but not in German: its German
    // versions and its German pending change go only in a trusted archive.
    const germanOf = (read: ReadBack) => ({
      versions: linesOf(read, "versions/collections/diary/").filter(
        line => line.locale === "de"
      ).length,
      drafts: linesOf(read, "content/diary/")
        .flatMap(
          line => (line.workingDrafts as Array<{ locale: string | null }>) ?? []
        )
        .filter(draft => draft.locale === "de").length,
    });
    expect(germanOf(control)).toEqual({ versions: 1, drafts: 1 });
    expect(germanOf(read)).toEqual({ versions: 0, drafts: 0 });
    expect(
      linesOf(read, "versions/collections/diary/").some(
        line => line.locale === "en"
      )
    ).toBe(true);
    expect(read.bytes.includes(Buffer.from(GERMAN_DRAFT))).toBe(false);
    // The same for a Single's pending changes: the English one goes, the
    // German one only to a trusted reader.
    const noticeDrafts = (read: ReadBack) =>
      (
        (read.json.get("singles/notice.json") as {
          workingDrafts: Array<{ locale: string | null }>;
        }) ?? { workingDrafts: [] }
      ).workingDrafts
        .map(draft => draft.locale)
        .sort();
    expect(noticeDrafts(control)).toEqual(["de", "en"]);
    expect(noticeDrafts(read)).toEqual(["en"]);
    // What the person may not read at all is left out and named.
    expect(read.warnings.unreadable).toEqual(
      expect.arrayContaining([
        { kind: "collection", slug: "retired-ids" },
        { kind: "collection", slug: "saved-sections" },
        { kind: "media" },
      ])
    );
    // Media is read by its own permission, which this person lacks: no
    // record, folder or file, though a trusted archive holds them.
    expect(control.manifest.counts.media.records).toBe(2);
    expect(read.manifest.counts.media).toEqual({
      records: 0,
      folders: 0,
      files: 0,
      fileBytes: 0,
    });
    const mediaReader = await userWhoMay(site.t, randomUUID(), "read", [
      "media",
    ]);
    const withMedia = await archiveOf(site, {
      history: false,
      mediaFiles: true,
      readAs: { overrideAccess: false, user: { id: mediaReader } },
    });
    expect(withMedia.manifest.counts.media).toMatchObject({
      records: 2,
      files: 1,
    });
    expect(withMedia.warnings.unreadable).not.toContainEqual({ kind: "media" });
    expect(read.manifest.counts.entries).not.toHaveProperty("retired-ids");
    // Settings have read rules of their own, which their labels do not say:
    // a person's archive carries none and names them, though the trusted
    // archive carries the site's.
    const settingsOf = (archive: ReadBack) =>
      (
        archive.json.get("settings/content.json") as {
          tables: Record<string, unknown>;
        }
      ).tables;
    expect(Object.keys(settingsOf(control))).toContain("site_settings");
    expect(settingsOf(read)).toEqual({});
    expect(read.warnings.unreadable).toContainEqual({ kind: "settings" });
  });

  it("writes each plugin's tables through its hook, and names the plugin with a table and no hook as not included", async () => {
    const read = await archiveOf(site, { history: false, mediaFiles: false });
    const notesRows = linesOf(
      read,
      `plugins/${encodeURIComponent(ARCHIVE_PLUGIN)}/`
    );
    expect(notesRows).toContainEqual(
      expect.objectContaining({ title: "A note" })
    );
    expect(notesRows).toContainEqual(
      expect.objectContaining({ slug: "visits", value: 3 })
    );
    expect(read.manifest.notIncluded).toEqual([
      expect.objectContaining({
        plugin: NO_HOOK_PLUGIN,
        reason: "no-archive-hook",
      }),
    ]);
    // The derived collection is rebuilt by its plugin, never archived.
    expect(
      read.manifest.parts.some(
        part => part.kind === "content" && part.collection === "archive-cache"
      )
    ).toBe(false);
    expect(read.manifest.plugins.map(plugin => plugin.name)).toEqual([
      ARCHIVE_PLUGIN,
      NO_HOOK_PLUGIN,
    ]);
  });
});
