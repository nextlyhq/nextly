/**
 * The SEO plugin's data out of one site through its archive hook and into
 * another, on every dialect, through the calls core makes
 * (`archiveTestKit`), and what it rebuilds once the run ends.
 *
 * The source site has three published posts, one with an author and a
 * cover picture, a redirect a named person added, a not-found log entry, a page its build recorded, connections with
 * credentials, and settings naming its production address and a
 * verification code. Its data is written as an export and as a backup, the
 * tables two rows a page. The content dates, which nothing can work out
 * again, are dated in the past first, so a date made afresh on the target
 * cannot pass for one that travelled.
 *
 * The export must hold no credential, no personal value and nothing that
 * describes the source site; the backup holds the personal and site values,
 * which shows the scan can see them, and the credentials sealed.
 *
 * The target site holds the same posts and redirect under ids of its own,
 * as an import that made copies leaves them, and none of what the plugin's
 * hooks keep up to date as pages are saved: an import writes entries
 * without running them. Importing the export's tables there and rebuilding
 * must:
 *
 * - give each page back its date, under the id it has on the target, the
 *   one whose author and picture have ids of the target's own included:
 *   their ids are in its content's fingerprint, which the rebuild makes
 *   again for the target while keeping the date;
 * - leave the same rows when a batch is written twice;
 * - carry none of the site's own working state;
 * - make the address record, the redirect's From address in it, and the
 *   problem list again, equal to the source's, by a fresh walk of every
 *   page: the catch-up's fingerprint, which says the record is current,
 *   stays on the target as a running site's would.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";
import { rmdir } from "node:fs/promises";
import path from "node:path";

import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { asc, eq, isNotNull } from "@nextlyhq/plugin-sdk/db";
import {
  archiveTestKit,
  createTestNextly,
  findSeededSecrets,
  getConfiguredTestDialects,
  type ArchivePart,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, relationship, text, upload } from "nextly";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";

import {
  claimRows,
  noteRows,
  recordedRows,
  seoContext,
} from "../../address-record/__tests__/record-tables";
import { lastCatchUp } from "../../address-record/catch-up";
import { codePagesCollection } from "../../code-pages/collection";
import { writeConnections } from "../../connections/store";
import { contentDatesSettled } from "../../content-dates/hooks";
import { pageDateKey } from "../../content-dates/store";
import { seoPlugin } from "../../plugin";
import { checkedInTurn } from "../../problems/check";
import { PROBLEMS_SLUG, readPages } from "../../problems/store";
import { REDIRECTS_SLUG } from "../../redirects/collection";
import { ARCHIVED_FINGERPRINT } from "../archived-dates";
import { putRedirect } from "../../redirects/store";
import {
  addressClaims,
  codeAddresses,
  contentDates,
  notFoundLog,
} from "../../schema/tables";
import { SEO_SETTINGS_SLUG } from "../../settings/contract";

const SEO = "@nextlyhq/plugin-seo";

/**
 * Where the media library keeps uploads in a test: the package's own
 * `public` folder, the default local storage.
 */
const UPLOADS = path.resolve(import.meta.dirname, "../../../public");

let current: TestNextly | undefined;
/** The media items the site now running added, deleted with their files. */
const uploaded: string[] = [];

/** Delete the running site's uploads, then the site. */
async function closeSite(): Promise<void> {
  for (const id of uploaded.splice(0)) {
    await current?.nextly.media.delete({ id });
  }
  await current?.destroy();
  current = undefined;
}

afterEach(async () => {
  await closeSite();
  // The folders the uploads were put in, where nothing else is left in them.
  const month = new Date();
  for (const folder of [
    `uploads/${String(month.getFullYear())}/${String(month.getMonth() + 1).padStart(2, "0")}`,
    `uploads/${String(month.getFullYear())}`,
    "uploads",
    "",
  ]) {
    await rmdir(path.join(UPLOADS, folder)).catch(() => undefined);
  }
});

/** A picture in the media library, named `name`. */
async function picture(t: TestNextly, name: string): Promise<string> {
  const data = await sharp({
    create: {
      width: 40,
      height: 30,
      channels: 3,
      background: { r: 15, g: 61, b: 42 },
    },
  })
    .png()
    .toBuffer();
  const image = await t.nextly.media.upload({
    file: { data, name, mimetype: "image/png", size: data.length },
    altText: name,
  });
  uploaded.push(String(image.id));
  return String(image.id);
}

const POSTS = [
  {
    slug: "alpha",
    title: "Alpha",
    seo: { metaDescription: "How Alpha came to be, told in full." },
  },
  // No description of its own, which the problem list names.
  { slug: "beta", title: "Beta", seo: {} },
  { slug: "gamma", title: "Gamma", seo: { metaTitle: "G" } },
] as const;

/** Each post's content date on the source, in the past. */
const DATES: Record<string, string> = {
  alpha: "2021-03-01T10:00:00.000Z",
  beta: "2021-03-02T10:00:00.000Z",
  gamma: "2021-03-03T10:00:00.000Z",
};

async function boot(dialect: TestDialect): Promise<{
  t: TestNextly;
  ctx: PluginContext;
}> {
  current = await createTestNextly({
    dialect,
    plugins: [seoPlugin({ collections: ["posts"] })],
    collections: [
      defineCollection({
        slug: "people",
        fields: [text({ name: "name" })],
      }),
      defineCollection({
        slug: "posts",
        status: true,
        fields: [
          text({ name: "title" }),
          text({ name: "slug" }),
          relationship({ name: "author", relationTo: "people" }),
          upload({ name: "cover", relationTo: "media" }),
        ],
        publicAddress: "/blog/{slug}",
      }),
    ],
  });
  await lastCatchUp();
  return { t: current, ctx: seoContext() };
}

/**
 * Publish the posts and the redirect, and wait for what their saves start:
 * each post's check and content date. Answers each one's name by its id.
 */
async function addContent(
  t: TestNextly,
  ctx: PluginContext,
  addedBy: string
): Promise<{ names: Map<string, string>; ids: Map<string, string> }> {
  const names = new Map<string, string>();
  // Alpha's author and cover, each site's own: an import that made copies
  // gives them ids of the target's.
  const author = await t.nextly.create({
    collection: "people",
    data: { name: "Ada" },
  });
  const cover = await picture(t, "cover.png");
  for (const post of POSTS) {
    const related =
      post.slug === "alpha" ? { author: String(author.item.id), cover } : {};
    const created = await t.nextly.create({
      collection: "posts",
      data: { ...post, ...related, status: "published" },
    });
    names.set(String(created.item.id), post.slug);
  }
  const saved = await ctx.services.collections.withTransaction(tx =>
    putRedirect(ctx, tx, {
      locale: "en",
      origin: "person",
      source: "/old-alpha",
      target: "/blog/alpha",
      addedBy,
    })
  );
  if (!("saved" in saved)) throw new Error("the redirect was refused");
  names.set(String(saved.saved.id), "redirect");
  for (const id of names.keys()) await checkedInTurn("posts", id);
  await contentDatesSettled();
  return {
    names,
    ids: new Map([...names].map(([id, name]) => [name, id])),
  };
}

/** The record, as `locale|path` → `collection:name`. */
async function recordByName(
  ctx: PluginContext,
  names: ReadonlyMap<string, string>
): Promise<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(await recordedRows(ctx)).map(([at, holder]) => {
      const [collection, id] = holder.split(":");
      return [at, `${collection}:${names.get(id) ?? id}`];
    })
  );
}

/** The problem list's pages, as `name|locale` → the kinds found, sorted. */
async function problemsByName(
  ctx: PluginContext,
  names: ReadonlyMap<string, string>
): Promise<Record<string, string[]>> {
  return Object.fromEntries(
    (await readPages(ctx)).map(row => [
      `${names.get(row.subject.id) ?? row.subject.id}|${row.locale}`,
      row.problems.map(problem => problem.kind).sort(),
    ])
  );
}

/** The content dates, as `name|locale` → the row, its date as ISO text. */
async function datesByName(
  ctx: PluginContext,
  names: ReadonlyMap<string, string>
): Promise<Record<string, Record<string, unknown>>> {
  const rows = await ctx.db
    .select(contentDates)
    .orderBy(asc(ctx.db.table(contentDates).pageKey))
    .all();
  return Object.fromEntries(
    rows.map(row => [
      `${names.get(row.holderId) ?? row.holderId}|${row.locale}`,
      {
        pageKey: row.pageKey,
        holderCollection: row.holderCollection,
        holderId: row.holderId,
        fingerprint: row.fingerprint,
        changedAt: new Date(row.changedAt).toISOString(),
      },
    ])
  );
}

/** The parts written to text and read back, as a file holds them. */
function asFile(parts: readonly ArchivePart[]): ArchivePart[] {
  return JSON.parse(JSON.stringify(parts)) as ArchivePart[];
}

/** The parts as a scan reads them. */
function scanned(parts: readonly ArchivePart[]) {
  return parts.map(part => ({
    where: part.where,
    content: JSON.stringify(part.rows),
  }));
}

/** The settings keys a part holds. */
function settingsKeys(parts: readonly ArchivePart[]): string[] {
  const part = parts.find(
    each => each.kind === "settings" && each.plugin === SEO
  );
  return (part?.rows ?? []).map(row => String(row.key)).sort();
}

describe.each(getConfiguredTestDialects())(
  "the SEO plugin's archive hook (%s)",
  dialect => {
    it("carries its content dates to another site by its ids, keeps credentials, people and this site's values out of an export, and rebuilds the rest", async () => {
      // --- The source site.
      const source = await boot(dialect);
      const seeds = {
        indexNowKey: `indexnow-${randomUUID()}`,
        refreshToken: `refresh-${randomUUID()}`,
        addedBy: `Ada Lovelace ${randomUUID()}`,
        address: `https://acme-${randomUUID()}.example`,
        verification: `google${randomUUID().replaceAll("-", "")}`,
      };
      const sourceContent = await addContent(
        source.t,
        source.ctx,
        seeds.addedBy
      );
      for (const [name, at] of Object.entries(DATES)) {
        await source.ctx.db
          .update(contentDates, { changedAt: new Date(at) })
          .where(
            eq(
              source.ctx.db.table(contentDates).holderId,
              sourceContent.ids.get(name) ?? ""
            )
          );
      }
      // Working state of the site's own, in each table that keeps it.
      await source.ctx.db.insert(notFoundLog, {
        pathKey: "a".repeat(64),
        locale: "en",
        path: "/nowhere",
        hits: 3,
        firstSeen: new Date(),
        lastSeen: new Date(),
        kind: "missing",
      });
      await source.ctx.db.insert(codeAddresses, {
        addressKey: "b".repeat(64),
        buildId: "build-1",
        path: "/about",
        recordedAt: new Date(),
      });
      expect((await noteRows(source.ctx)).length).toBeGreaterThan(0);
      // Connections with credentials, how one last went, and a setting.
      await writeConnections(source.ctx, {
        indexNowKey: seeds.indexNowKey,
        searchConsole: {
          refreshToken: seeds.refreshToken,
          email: "owner@example.com",
        },
        indexNowLast: { at: new Date().toISOString(), result: "sent" },
        checklistHidden: true,
      });
      await source.t.nextly.updateSingle({
        slug: SEO_SETTINGS_SLUG,
        data: {
          _overwrite: true,
          siteName: "Acme",
          productionAddresses: [seeds.address],
          verificationCodes: { google: seeds.verification },
        },
      });

      const sourceRecord = await recordByName(source.ctx, sourceContent.names);
      const sourceProblems = await problemsByName(
        source.ctx,
        sourceContent.names
      );
      const sourceDates = await datesByName(source.ctx, sourceContent.names);
      // What the rebuild is to make again holds something to compare.
      expect(sourceRecord["en|/blog/alpha"]).toBe("posts:alpha");
      expect(sourceRecord["en|/old-alpha"]).toBe(`${REDIRECTS_SLUG}:redirect`);
      expect(Object.keys(sourceProblems).sort()).toEqual([
        "alpha|en",
        "beta|en",
        "gamma|en",
      ]);
      expect(sourceProblems["beta|en"].length).toBeGreaterThan(0);
      expect(sourceDates["alpha|en"].changedAt).toBe(DATES.alpha);

      const kit = archiveTestKit(source.t);
      const exported = await kit.export(
        { kind: "export", includePersonal: false },
        { limit: 2 }
      );
      const parts = asFile(exported.parts);
      // Every value the plugin keeps is labelled: nothing stayed home for
      // want of one.
      expect(exported.warnings).toEqual([]);
      // Paged: three dates take two pages; the working state, none.
      expect(
        parts
          .filter(part => part.plugin === SEO && part.kind === "table")
          .map(part => [part.name, part.rows.length])
      ).toEqual([
        ["content_dates", 2],
        ["content_dates", 1],
        ["not_found", 0],
        ["notes", 0],
        ["code_addresses", 0],
      ]);
      // No credential, person or value describing this site, in any form.
      const allSeeds = Object.entries(seeds).map(([label, value]) => ({
        label,
        value,
      }));
      expect(findSeededSecrets(scanned(parts), allSeeds)).toEqual([]);
      // The setting travels; the credentials and this site's connections do
      // not.
      expect(settingsKeys(parts)).toEqual(["checklistHidden"]);
      // The control: a backup holds the person and the site's own values, so
      // the scan above could see them, and the credentials, sealed.
      const backup = await kit.export({ kind: "backup" }, { limit: 2 });
      expect(
        new Set(
          findSeededSecrets(scanned(backup.parts), allSeeds).map(
            seen => seen.label
          )
        )
      ).toEqual(new Set(["addedBy", "address", "verification"]));
      expect(settingsKeys(backup.parts)).toEqual([
        "checklistHidden",
        "indexNowKey",
        "searchConsole",
      ]);
      await closeSite();

      // --- The target site: the same content under ids of its own, and
      // none of what the hooks would have kept for it.
      const target = await boot(dialect);
      const targetContent = await addContent(target.t, target.ctx, "Someone");
      await target.ctx.db
        .delete(addressClaims)
        .where(eq(target.ctx.db.table(addressClaims).kind, "address"));
      const { items } = await target.t.nextly.find({
        collection: PROBLEMS_SLUG,
        limit: 500,
      });
      for (const item of items as Array<{ id: string }>) {
        await target.t.nextly.delete({
          collection: PROBLEMS_SLUG,
          id: item.id,
        });
      }
      // The fingerprints the target's own saves made: alpha's names the
      // target's author and picture, so it is not the source's.
      const targetFingerprints = Object.fromEntries(
        Object.entries(await datesByName(target.ctx, targetContent.names)).map(
          ([at, row]) => [at, row.fingerprint]
        )
      );
      expect(targetFingerprints["alpha|en"]).not.toBe(
        sourceDates["alpha|en"].fingerprint
      );
      await target.ctx.db
        .delete(contentDates)
        .where(isNotNull(target.ctx.db.table(contentDates).id));
      expect(await recordedRows(target.ctx)).toEqual({});
      expect(await readPages(target.ctx)).toEqual([]);

      const targetKit = archiveTestKit(target.t);
      const references = {
        ids: new Map([
          [
            "posts",
            new Map(
              [...sourceContent.names].flatMap(([id, name]) => {
                const here = targetContent.ids.get(name);
                return here === undefined ? [] : [[id, here] as const];
              })
            ),
          ],
        ]),
      };
      const tables = parts.filter(part => part.kind === "table");
      await targetKit.importTables(tables, { sameSite: false, references });
      const imported = await datesByName(target.ctx, targetContent.names);
      // Each date under the page's id here, keyed as a save would key it,
      // marked for the rebuild to give it this site's fingerprint.
      expect(imported).toEqual(
        Object.fromEntries(
          Object.entries(sourceDates).map(([at, row]) => {
            const id = targetContent.ids.get(at.split("|")[0]) ?? "";
            return [
              at,
              {
                ...row,
                holderId: id,
                pageKey: pageDateKey({ collection: "posts", id }, "en"),
                fingerprint: ARCHIVED_FINGERPRINT,
              },
            ];
          })
        )
      );
      // Written again, as a run that stopped part-way writes its batch
      // again: the same rows.
      await targetKit.importTables(tables, { sameSite: false, references });
      expect(await datesByName(target.ctx, targetContent.names)).toEqual(
        imported
      );
      // None of the source's working state arrived.
      expect(await target.ctx.db.select(notFoundLog).all()).toEqual([]);
      expect(await target.ctx.db.select(codeAddresses).all()).toEqual([]);

      // --- The rebuild, as the run's end asks for it.
      expect(
        await targetKit.rebuild({ runId: "run-under-test", kind: "import" })
      ).toEqual({ rebuilt: [SEO], failed: [] });
      expect(await recordByName(target.ctx, targetContent.names)).toEqual(
        sourceRecord
      );
      expect(await problemsByName(target.ctx, targetContent.names)).toEqual(
        sourceProblems
      );
      // The full check kept each date that travelled, alpha's included: the
      // content is the one it was taken for. Each row now holds the
      // fingerprint this site's content has.
      expect(await datesByName(target.ctx, targetContent.names)).toEqual(
        Object.fromEntries(
          Object.entries(imported).map(([at, row]) => [
            at,
            { ...row, fingerprint: targetFingerprints[at] },
          ])
        )
      );
      // Lock rows aside, nothing but what the pages and redirect hold.
      expect(
        (await claimRows(target.ctx)).filter(row => row.kind !== "lock")
      ).toHaveLength(Object.keys(sourceRecord).length);
    });

    it("moves a page built in code to its share image's new address", async () => {
      const { t } = await boot(dialect);
      const rewritten = await archiveTestKit(t).rewriteEntry(
        { kind: "collection", slug: codePagesCollection().slug },
        { path: "/about", ogImage: "https://cdn.example/old.png" },
        {
          addresses: new Map([
            ["https://cdn.example/old.png", "https://cdn.example/new.png"],
          ]),
        }
      );
      expect(rewritten).toEqual({
        path: "/about",
        ogImage: "https://cdn.example/new.png",
      });
    });
  }
);
