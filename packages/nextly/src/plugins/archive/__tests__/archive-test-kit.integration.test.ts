/**
 * The fixture plugin's archive hook run through `archiveTestKit`, from the
 * `nextly/testing` entry, the way a plugin package's own test runs it, on
 * every dialect.
 *
 * What the labels must do, each against a value seeded to be found:
 *
 * - a table's rows labelled by their key: a settings row travels, a runtime
 *   row a backup carries travels only in a backup, a runtime row and a row
 *   of a key nobody labelled never do (the last with a warning);
 * - a table carried in backups only, whose export is told the profile;
 * - a collection's personal field, its field that describes this site, a
 *   wholly personal collection, a runtime collection carried in backups, a
 *   collection labelled nothing (content), and a Single's site address;
 * - settings keys: runtime, personal, a declared secret that stays secret
 *   whatever its label says, and a key left unlabelled (home, with a
 *   warning).
 *
 * The control for each "not found" is the backup or the export with people,
 * where the same scan finds the values those profiles carry.
 *
 * Then the round trip: the tables out a page of two rows at a time, into
 * another site with an ID map, again as a run that stopped part-way would,
 * and the rebuild; and an entry's id in a text field rewritten by the field
 * reference the plugin declares.
 *
 * And the kit's entries against the site's archive writer's: a collection
 * labelled nothing, with a draft, a published entry with a pending change and
 * history, and a password field, and a collection labelled field by field
 * (personal, runtime, backup only), must come out of both field for field,
 * with nothing the labels hold back in either, the writer's history included.
 */
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import { asc } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";

import { getInitializedPluginContext } from "../../../di/register";
import {
  bytesOf,
  tarFiles,
} from "../../../domains/data/archive/__tests__/helpers/fixture-archive";
import { openArchive } from "../../../domains/data/archive/read-archive";
import { writeSiteArchive } from "../../../domains/data/archive/site/site-archive";
import { VersionsRepository } from "../../../domains/versions/versions-repository";
import { getMediaStorage } from "../../../storage/storage";
import { activeExtensionSchema } from "../../../domains/schema/extension/active-schema";
import type { ReferenceMap } from "../../../domains/data/references/reference-map";
import {
  archivePlugin,
  ARCHIVE_PLUGIN,
  counters,
  entriesPlugin,
  ENTRIES_PLUGIN,
  NO_HOOK_PLUGIN,
  noHookPlugin,
  notes,
  noteUsage,
  options,
  tablelessPlugin,
  TWIN_PLUGIN,
  twinPlugin,
  twinSaw,
  undoFragments,
} from "../../__tests__/fixtures/archive-plugin";
import { describeEachDialect } from "../../__tests__/helpers/dialect-matrix";
import type { PluginContext } from "../../plugin-context";
// The `nextly/testing` entry itself, the module a plugin package reaches
// through `@nextlyhq/plugin-sdk/testing`.
import {
  archiveTestKit,
  createTestNextly,
  findSeededSecrets,
  type ArchivePart,
  type ArchiveTestKit,
  type TestDialect,
  type TestNextly,
} from "../../../testing";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(
  dialect: TestDialect
): Promise<{ t: TestNextly; ctx: PluginContext }> {
  const t = await createTestNextly({
    dialect,
    plugins: [archivePlugin, noHookPlugin, entriesPlugin],
  });
  current = t;
  const ctx = getInitializedPluginContext(ARCHIVE_PLUGIN);
  if (!ctx) throw new Error("the fixture plugin did not start");
  return { t, ctx };
}

/** A value long enough for the scan, unique to this run. */
function seed(name: string): string {
  return `${name}-${randomUUID()}`;
}

/** The parts as text, for the scan. */
function scanned(parts: readonly ArchivePart[]) {
  return parts.map(part => ({
    where: part.where,
    content: JSON.stringify(part.rows),
  }));
}

/** Which seeds the scan finds in `parts`, by name. */
function found(
  parts: readonly ArchivePart[],
  seeds: Record<string, string>
): string[] {
  const sightings = findSeededSecrets(
    scanned(parts),
    Object.entries(seeds).map(([label, value]) => ({ label, value }))
  );
  return [...new Set(sightings.map(each => each.label))].sort();
}

function part(
  parts: readonly ArchivePart[],
  kind: ArchivePart["kind"],
  name: string
): readonly Record<string, unknown>[] {
  return parts
    .filter(each => each.kind === kind && each.name === name)
    .flatMap(each => each.rows);
}

/** The `.nextly` file the site's archive writer makes of a site, read back. */
interface WrittenArchive {
  /** The lines of one collection's content parts. */
  entriesOf(slug: string): Record<string, unknown>[];
  /** The lines of one collection's version history. */
  versionsOf(slug: string): Record<string, unknown>[];
  /** Every file in it, as text, for a scan. */
  readonly files: readonly { where: string; content: string }[];
}

/**
 * The `.nextly` file the site's archive writer makes of `t`, with its
 * history, read back through the archive reader.
 */
async function writtenArchive(
  t: TestNextly,
  dialect: TestDialect,
  plugins: { name: string; version: string }[],
  archives: ArchiveTestKit["archives"]
): Promise<WrittenArchive> {
  const written = await writeSiteArchive(
    {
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
        installed: plugins,
        archives,
        contextOf: getInitializedPluginContext,
      },
    },
    {
      history: true,
      mediaFiles: false,
      readAs: { overrideAccess: true },
      madeBy: null,
      madeFor: null,
    }
  );
  const bytes = await bytesOf(written.stream);
  const opened = await openArchive(Readable.from([bytes]));
  const lines = new Map<string, Record<string, unknown>[]>();
  for await (const entry of opened.entries()) {
    if (entry.type !== "lines") continue;
    const each: Record<string, unknown>[] = [];
    for await (const line of entry.lines) {
      each.push(line as Record<string, unknown>);
    }
    lines.set(entry.part.path, each);
  }
  const under = (prefix: string) =>
    [...lines.entries()]
      .filter(([path]) => path.startsWith(prefix))
      .flatMap(([, each]) => each);
  return {
    entriesOf: slug => under(`content/${slug}/`),
    versionsOf: slug => under(`versions/collections/${slug}/`),
    files: (await tarFiles(bytes)).map(file => ({
      where: file.name,
      content: file.body.toString("utf8"),
    })),
  };
}

/** Which seeds the scan finds in a written file, by name. */
function foundInFile(
  files: readonly { where: string; content: string }[],
  seeds: Record<string, string>
): string[] {
  const sightings = findSeededSecrets(
    files,
    Object.entries(seeds).map(([label, value]) => ({ label, value }))
  );
  return [...new Set(sightings.map(each => each.label))].sort();
}

/** Documents in id order, as plain JSON, for comparing two sources of them. */
function inIdOrder(documents: readonly unknown[]): unknown[] {
  return (JSON.parse(JSON.stringify(documents)) as { id: string }[]).sort(
    (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

describeEachDialect(
  "a plugin's archive labels, through the test kit",
  dialect => {
    it("lets each labelled value leave only where its label allows", async () => {
      const { t, ctx } = await boot(dialect);
      // A Single nothing was written to is archived as nothing, and reading
      // it for the archive writes nothing either.
      const untouched = await archiveTestKit(t).export({ kind: "backup" });
      expect(part(untouched.parts, "single", "archive-site")).toEqual([]);
      expect(
        await t.nextly.findSingle({
          slug: "archive-site",
          createIfMissing: false,
        })
      ).toBeNull();
      const seeds = {
        siteCss: seed("site-css-rules"),
        starter: seed("starter-component"),
        lock: seed("graph-lock-holder"),
        mystery: seed("mystery-option"),
        fragment: seed("undo-fragment"),
        ownerEmail: seed("owner@example-test"),
        verification: seed("verification-code"),
        submitter: seed("submitter@example-test"),
        reply: seed("provider-reply"),
        plainBody: seed("plain-body-text"),
        productionAddress: seed("https://production-site"),
        reportCache: seed("search-report"),
        recipients: seed("staff@example-test"),
        theme: seed("theme-setting"),
        siteReport: seed("site-report"),
        noHookMode: seed("no-hook-mode"),
      };
      await ctx.db.insert(options, [
        { key: "site-css", value: seeds.siteCss },
        { key: "starter", value: seeds.starter },
        { key: "lock", value: seeds.lock },
        { key: "mystery", value: seeds.mystery },
      ]);
      await ctx.db.insert(undoFragments, [
        { documentKey: "page-1", values: seeds.fragment },
      ]);
      await t.nextly.create({
        collection: "archive-items",
        data: {
          title: "An item",
          ownerEmail: seeds.ownerEmail,
          verification: seeds.verification,
        },
      });
      await t.nextly.create({
        collection: "archive-submissions",
        data: { email: seeds.submitter },
      });
      await t.nextly.create({
        collection: "archive-sends",
        data: { reply: seeds.reply },
      });
      await t.nextly.create({
        collection: "archive-plain",
        data: { body: seeds.plainBody },
      });
      await t.nextly.updateSingle({
        slug: "archive-site",
        data: {
          siteName: "The site",
          productionAddress: seeds.productionAddress,
          _overwrite: true,
        },
      });
      await ctx.settings?.set({
        reportCache: seeds.reportCache,
        recipients: seeds.recipients,
        apiKey: seed("api-key"),
        theme: seeds.theme,
        siteReport: seeds.siteReport,
      });
      // A setting of a plugin that labels none of its keys.
      await t.adapter.insert("nextly_plugin_settings", {
        owner: NO_HOOK_PLUGIN,
        key: "mode",
        value: JSON.stringify(seeds.noHookMode),
        isSecret: false,
        updatedAt: new Date(),
      });
      const kit = archiveTestKit(t);

      const exported = await kit.export({
        kind: "export",
        includePersonal: false,
      });
      // Content and settings, and the collection labelled nothing.
      expect(found(exported.parts, seeds)).toEqual(["plainBody", "siteCss"]);
      // The settings key that holds a declared secret left no row.
      expect(
        part(exported.parts, "settings", "settings").map(row => row.key)
      ).toEqual([]);
      // What nobody labelled stayed home, and the filter says so.
      expect(exported.warnings).toEqual(
        expect.arrayContaining([
          { table: "nextly_plugin_settings", row: `${ARCHIVE_PLUGIN}: theme` },
          // A plugin that labels no key has each of its settings kept home.
          { table: "nextly_plugin_settings", row: `${NO_HOOK_PLUGIN}: mode` },
          { table: "arch__options", column: "value" },
        ])
      );
      // The table kept for backups was not even read for an export.
      expect(part(exported.parts, "table", "undo_fragments")).toEqual([]);

      // The controls: with people, the personal values go too.
      const withPeople = await kit.export({
        kind: "export",
        includePersonal: true,
      });
      expect(found(withPeople.parts, seeds)).toEqual([
        "ownerEmail",
        "plainBody",
        "recipients",
        "siteCss",
        "submitter",
      ]);
      // A backup carries everything but runtime values it does not keep and
      // what nobody labelled.
      const backup = await kit.export({ kind: "backup" });
      expect(found(backup.parts, seeds)).toEqual([
        "fragment",
        "ownerEmail",
        "plainBody",
        "productionAddress",
        "recipients",
        "reply",
        "siteCss",
        "siteReport",
        "starter",
        "submitter",
        "verification",
      ]);
      // The secret key's row goes into a backup, still sealed, and so does
      // the setting of this site alone; the other plugin's setting, which it
      // labels nothing, does not.
      expect(
        part(backup.parts, "settings", "settings")
          .map(row => row.key)
          .sort()
      ).toEqual(["apiKey", "recipients", "siteReport"]);
    });

    it("takes its tables out a page at a time and into another site by its ID map, and rebuilds", async () => {
      // --- The source site.
      const source = await boot(dialect);
      const item = await source.t.nextly.create({
        collection: "archive-items",
        data: { title: "Linked item" },
      });
      const itemId = (item.item as { id: string }).id;
      await source.ctx.db.insert(counters, [
        { slug: "visits", value: 10 },
        { slug: "downloads", value: 5 },
      ]);
      const bySlug = new Map(
        (await source.ctx.db.select(counters).all()).map(row => [
          row.slug,
          row.id,
        ])
      );
      const token = seed("note-token");
      const noteId = randomUUID();
      await source.ctx.db.insert(notes, [
        {
          id: noteId,
          title: "Alpha",
          itemId,
          imageUrl: "https://cdn.example/old.png",
          apiToken: token,
          counterId: bySlug.get("visits") ?? null,
        },
      ]);
      const exported = await archiveTestKit(source.t).export(
        { kind: "export", includePersonal: false },
        { limit: 2 }
      );
      expect(
        exported.parts
          .filter(each => each.kind === "table" && each.name !== "options")
          .map(each => [each.name, each.rows.length])
      ).toEqual([
        ["counters", 2],
        ["counters", 0],
        ["notes", 1],
        ["undo_fragments", 0],
      ]);
      expect(found(exported.parts, { token })).toEqual([]);
      await source.t.destroy();
      current = undefined;

      // --- The target: a counter of the same slug under another id, and an
      // import that gave the entry a new id and the file a new address.
      const target = await boot(dialect);
      await target.ctx.db.insert(counters, [
        { slug: "unrelated", value: 1 },
        { slug: "visits", value: 1 },
      ]);
      const newItem = await target.t.nextly.create({
        collection: "archive-items",
        data: { title: "Linked item" },
      });
      const newItemId = (newItem.item as { id: string }).id;
      const references: ReferenceMap = {
        ids: new Map([["archive-items", new Map([[itemId, newItemId]])]]),
        addresses: new Map([
          ["https://cdn.example/old.png", "https://cdn.example/new.png"],
        ]),
      };
      const kit = archiveTestKit(target.t);
      const state = async () => ({
        counters: (
          await target.ctx.db
            .select(counters)
            .orderBy(asc(target.ctx.db.table(counters).id))
            .all()
        ).map(row => [row.slug, row.value, row.id]),
        notes: await target.ctx.db.select(notes).all(),
      });

      const imported = await kit.importTables(exported.parts, {
        sameSite: false,
        references,
      });
      const first = await state();
      const idOf = new Map(
        first.counters.map(([slug, , id]) => [slug as string, id])
      );
      expect(first.counters.map(([slug, value]) => [slug, value])).toEqual([
        ["unrelated", 1],
        ["visits", 10],
        ["downloads", 5],
      ]);
      expect(
        imported.ids
          .get(ARCHIVE_PLUGIN)
          ?.get("counters")
          ?.get(String(bySlug.get("visits")))
      ).toBe(idOf.get("visits"));
      expect(
        first.notes.map(row => ({
          id: row.id,
          itemId: row.itemId,
          imageUrl: row.imageUrl,
          apiToken: row.apiToken,
          counterId: row.counterId,
        }))
      ).toEqual([
        {
          id: noteId,
          itemId: newItemId,
          imageUrl: "https://cdn.example/new.png",
          apiToken: null,
          counterId: idOf.get("visits"),
        },
      ]);
      // Again, as a run that stopped part-way writes its batches again.
      await kit.importTables(exported.parts, { sameSite: false, references });
      expect(await state()).toEqual(first);

      expect(await target.ctx.db.select(noteUsage).all()).toEqual([]);
      expect(
        await kit.rebuild({ runId: "run-under-test", kind: "import" })
      ).toEqual({ rebuilt: [ARCHIVE_PLUGIN], failed: [] });
      expect(
        (await target.ctx.db.select(noteUsage).all()).map(row => [
          row.noteId,
          row.titleLength,
        ])
      ).toEqual([[noteId, "Alpha".length]]);

      // An item's parent named by id in a text field, rewritten by the field
      // reference the plugin declares; the rest of the entry as it was.
      expect(
        await kit.rewriteEntry(
          { kind: "collection", slug: "archive-items" },
          { title: "Child", parentId: itemId, verification: itemId },
          references
        )
      ).toEqual({ title: "Child", parentId: newItemId, verification: itemId });
    });

    it("archives a site whose plugins keep no table of their own, rather than refusing it", async () => {
      const t = await createTestNextly({
        dialect,
        plugins: [tablelessPlugin],
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
      });
      current = t;
      // The case under test: nothing declares a schema, so there is none.
      expect(activeExtensionSchema()).toBeNull();
      const sender = seed("letter-sender");
      const greetings = {
        english: seed("letter-greeting-en"),
        french: seed("letter-greeting-fr"),
      };
      const letter = await t.nextly.create({
        collection: "archive-letters",
        data: { sender, greeting: greetings.english },
        locale: "en",
      });
      // A value stored only in French, which an English read never shows.
      await t.nextly.update({
        collection: "archive-letters",
        id: String((letter.item as { id: unknown }).id),
        data: { greeting: greetings.french, _overwrite: true },
        locale: "fr",
      });
      const kit = archiveTestKit(t);

      expect(kit.archives.notIncluded).toEqual([]);
      const exported = await kit.export({
        kind: "export",
        includePersonal: false,
      });
      expect(part(exported.parts, "collection", "archive-letters")).toEqual([]);
      const withPeople = await kit.export({
        kind: "export",
        includePersonal: true,
      });
      expect(found(withPeople.parts, { sender })).toEqual(["sender"]);
      // Each language's values are read, through the same labels.
      expect(found(withPeople.parts, greetings)).toEqual(["english", "french"]);
      expect(found(exported.parts, greetings)).toEqual([]);

      // An entry's id inside a field group, rewritten by the group's fields
      // as the site's registry has them.
      const answered = await t.nextly.create({
        collection: "archive-letters",
        data: { sender: "someone" },
      });
      const answeredId = String((answered.item as { id: unknown }).id);
      expect(
        await kit.rewriteEntry(
          { kind: "collection", slug: "archive-letters" },
          { sender, stamp: { answers: answeredId } },
          {
            ids: new Map([
              ["archive-letters", new Map([[answeredId, "moved"]])],
            ]),
          }
        )
      ).toEqual({ sender, stamp: { answers: "moved" } });
      // A media item's id its `json` field declares, rewritten by the media map.
      expect(
        await kit.rewriteEntry(
          { kind: "collection", slug: "archive-letters" },
          { seal: { image: "old-media", note: "old-media" } },
          { ids: new Map([["media", new Map([["old-media", "new-media"]])]]) }
        )
      ).toEqual({ seal: { image: "new-media", note: "old-media" } });
    });

    it("holds each entry as the site's archive writer writes it, labelled or not: every status, a pending change and history, never a password", async () => {
      const t = await createTestNextly({ dialect, plugins: [entriesPlugin] });
      current = t;
      const versions = new VersionsRepository(t.adapter);
      /** A later version and a change not published yet, of one entry. */
      const historyAndPending = async (
        scopeSlug: string,
        entryId: string,
        earlier: Record<string, unknown>,
        pending: Record<string, unknown>
      ) => {
        const ref = { scopeKind: "collection" as const, scopeSlug, entryId };
        await versions.insertVersion({
          ref,
          versionNo: 50,
          status: "published",
          isAutosave: false,
          snapshot: earlier,
          locale: null,
        });
        await versions.upsertWorkingDraft({
          ref,
          locale: null,
          snapshot: pending,
        });
      };
      const idOf = (made: { item: unknown }) =>
        String((made.item as { id: unknown }).id);

      // A collection labelled nothing: a draft, and a published entry whose
      // history and pending change hold the passcode as a snapshot taken
      // before the field became a password does.
      const passcodes = {
        live: seed("live-passcode"),
        old: seed("old-passcode"),
      };
      const publishedId = idOf(
        await t.nextly.create({
          collection: "archive-plain",
          data: {
            // A published entry has a title: publishing refuses one without.
            title: "A published entry",
            body: "Published body",
            passcode: passcodes.live,
            status: "published",
          },
        })
      );
      const draftId = idOf(
        await t.nextly.create({
          collection: "archive-plain",
          data: { body: "Draft only", status: "draft" },
        })
      );
      await historyAndPending(
        "archive-plain",
        publishedId,
        { body: "Earlier body", passcode: passcodes.old },
        { body: "Pending body", passcode: passcodes.old }
      );

      // A collection labelled field by field: a personal address, a runtime
      // value and a code carried only in a backup, live, in a version and in
      // a pending change. Publishing it began its history with them too.
      const member = {
        email: seed("member@example-test"),
        lastSync: seed("member-last-sync"),
        siteToken: seed("member-site-token"),
      };
      const earlier = {
        earlierEmail: seed("earlier@example-test"),
        earlierLastSync: seed("earlier-last-sync"),
        earlierSiteToken: seed("earlier-site-token"),
      };
      const pending = {
        pendingEmail: seed("pending@example-test"),
        pendingLastSync: seed("pending-last-sync"),
        pendingSiteToken: seed("pending-site-token"),
      };
      const memberId = idOf(
        await t.nextly.create({
          collection: "archive-members",
          data: { name: "A member", ...member, status: "published" },
        })
      );
      await historyAndPending(
        "archive-members",
        memberId,
        {
          name: "An earlier member",
          email: earlier.earlierEmail,
          lastSync: earlier.earlierLastSync,
          siteToken: earlier.earlierSiteToken,
        },
        {
          name: "A pending member",
          email: pending.pendingEmail,
          lastSync: pending.pendingLastSync,
          siteToken: pending.pendingSiteToken,
        }
      );
      const memberSeeds = { ...member, ...earlier, ...pending };
      const kit = archiveTestKit(t);
      const exported = async (
        profile: Parameters<ArchiveTestKit["export"]>[0]
      ) => (await kit.export(profile)).parts;

      const withoutPeople = await exported({
        kind: "export",
        includePersonal: false,
      });
      const written = await writtenArchive(
        t,
        dialect,
        [{ name: ENTRIES_PLUGIN, version: entriesPlugin.version }],
        kit.archives
      );

      // Each document is the one the writer writes, field for field: the
      // kit and the writer read and label it one way.
      for (const slug of ["archive-plain", "archive-members"]) {
        expect(inIdOrder(part(withoutPeople, "collection", slug))).toEqual(
          inIdOrder(written.entriesOf(slug))
        );
      }
      // Labelled nothing: both entries, the draft as well, whole.
      const plainOut = part(withoutPeople, "collection", "archive-plain");
      expect(plainOut.map(each => each.id).sort()).toEqual(
        [publishedId, draftId].sort()
      );
      expect(
        plainOut.find(each => each.id === publishedId)?.workingDrafts
      ).toEqual([
        expect.objectContaining({ snapshot: { body: "Pending body" } }),
      ]);
      // Labelled field by field: what the labels let leave goes, live, in
      // the pending change and in the history ...
      expect(
        part(withoutPeople, "collection", "archive-members")
      ).toMatchObject([
        {
          id: memberId,
          values: { name: "A member" },
          workingDrafts: [{ snapshot: { name: "A pending member" } }],
        },
      ]);
      expect(written.versionsOf("archive-members")).toContainEqual(
        expect.objectContaining({ snapshot: { name: "An earlier member" } })
      );
      // ... and nothing else does, from the writer's file or the kit; nor a
      // password from either.
      expect(foundInFile(written.files, memberSeeds)).toEqual([]);
      expect(found(withoutPeople, memberSeeds)).toEqual([]);
      expect(foundInFile(written.files, passcodes)).toEqual([]);
      expect(found(withoutPeople, passcodes)).toEqual([]);

      // The writer writes an export without people only. With people, and a
      // backup, go through the same labelling in the kit: the personal
      // address leaves with people, the code in a backup, the runtime value
      // never.
      expect(
        found(
          await exported({ kind: "export", includePersonal: true }),
          memberSeeds
        )
      ).toEqual(["email", "pendingEmail"]);
      expect(found(await exported({ kind: "backup" }), memberSeeds)).toEqual([
        "email",
        "pendingEmail",
        "pendingSiteToken",
        "siteToken",
      ]);
    });

    it("hands each plugin's import only its own rows' ids, though two plugins name a table alike", async () => {
      const t = await createTestNextly({
        dialect,
        plugins: [archivePlugin, twinPlugin],
      });
      current = t;
      twinSaw.length = 0;
      const kit = archiveTestKit(t);

      const imported = await kit.importTables(
        [
          {
            where: "table:counters#1",
            plugin: ARCHIVE_PLUGIN,
            kind: "table",
            name: "counters",
            rows: [{ id: 1, slug: "visits", value: 3 }],
          },
          {
            where: "table:counters#1",
            plugin: TWIN_PLUGIN,
            kind: "table",
            name: "counters",
            rows: [{ id: 2, slug: "other" }],
          },
        ],
        { sameSite: false }
      );

      // The archive plugin's row 1 is no row of the twin's.
      expect(twinSaw).toEqual([undefined]);
      expect(imported.ids.get(TWIN_PLUGIN)).toEqual(
        new Map([["counters", new Map([["2", 102]])]])
      );
      expect([
        ...(imported.ids.get(ARCHIVE_PLUGIN)?.get("counters")?.keys() ?? []),
      ]).toEqual(["1"]);
      expect(imported.skipped).toEqual([]);
    });
  }
);
