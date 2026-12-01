/**
 * The starter spacing steps and corner sizes, against a real instance on
 * every configured dialect, each case on a database of its own that it starts
 * the site on more than once, as a deploy does.
 *
 * What separates a correct release from a plausible broken one:
 * - a new site (a database with no account and no page when it first
 *   starts) has its design record stored with the eight spacing steps under
 *   "Spacing steps" and the four radius values, and its sheet writes them
 *   beside `space.4`;
 * - a site that already has an account and no design record gets nothing
 *   written when it starts, and a later save of a color stores no starter
 *   value;
 * - a stored design record is left exactly as it is, row for row, by a start
 *   of the release;
 * - a host whose code supplies radius values gets no seed.
 *
 * @module __tests__/site-style-starter.integration.test
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { compileSiteSheet, resolveSiteTokens } from "@nextlyhq/blocks-engine";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pageBuilder } from "../plugin";
import { siteSheet } from "../site-style";
import { loadSiteStyle } from "../site-style-load";
import { STARTER_DESIGN_VALUES } from "../site-style-starter";
import { SITE_STYLE_SLUG } from "../site-style-storage";
import { readStoredJson } from "../stored-json";

import {
  adapterOn,
  siteDatabase,
  type SiteDatabase,
} from "./site-database-harness";
import { withoutStarterValues } from "./site-without-starter";

type Doc = Record<string, unknown> | null;

/** The design record as stored, or null while there is none. */
async function storedRecord(t: TestNextly): Promise<Doc> {
  const found = await t.nextly.findSingle({
    slug: SITE_STYLE_SLUG,
    createIfMissing: false,
    overrideAccess: true,
  } as never);
  return (found ?? null) as Doc;
}

/** The record's variables as stored, or none. */
function tokensOf(doc: Doc): { name: string }[] {
  const held = readStoredJson(doc?.tokens) as { tokens?: unknown } | undefined;
  return Array.isArray(held?.tokens) ? (held.tokens as { name: string }[]) : [];
}

/**
 * The record a new site's start stores, once the creating read the boot
 * begins has landed. Bounded, so a start that stores nothing fails here.
 */
async function recordOnceStored(t: TestNextly): Promise<Doc> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const doc = await storedRecord(t);
    if (doc !== null) return doc;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return null;
}

describe.each(getConfiguredTestDialects())(
  "the starter spacing and radius (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let database: SiteDatabase | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      await database?.drop();
      database = undefined;
      vi.unstubAllEnvs();
    });

    const quote = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    /** The site started on the case's database, with `plugins`. */
    async function startOn(
      plugins: Parameters<typeof createTestNextly>[0]["plugins"]
    ): Promise<TestNextly> {
      await current?.destroy();
      current = undefined;
      database ??= await siteDatabase(dialect, "pb_starter_scale");
      current = await createTestNextly({
        adapter: await adapterOn(database),
        ...(plugins === undefined ? {} : { plugins }),
      });
      return current;
    }

    /** The design record's row exactly as the database holds it. */
    async function rawRecord(t: TestNextly): Promise<unknown[]> {
      const [registry] = await t.adapter.executeQuery<{ table_name: string }>(
        `SELECT ${quote("table_name")} FROM ${quote("dynamic_singles")} WHERE ${quote("slug")} = '${SITE_STYLE_SLUG}'`
      );
      if (registry === undefined) return [];
      return t.adapter.executeQuery(
        `SELECT * FROM ${quote(registry.table_name)}`
      );
    }

    const addAccount = (t: TestNextly) =>
      t.nextly.users.create({
        email: "owner@starter-scale.test",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });

    it("stores a new site's design record with the eight spacing steps and four radius values, beside space.4", async () => {
      const t = await startOn([pageBuilder()]);

      const doc = await recordOnceStored(t);
      const stored = tokensOf(doc);
      expect(stored).toEqual(
        STARTER_DESIGN_VALUES.map(token => expect.objectContaining(token))
      );
      expect(stored.map(token => token.name)).toEqual([
        "space.2xs",
        "space.xs",
        "space.s",
        "space.m",
        "space.l",
        "space.xl",
        "space.2xl",
        "space.3xl",
        "radius.small",
        "radius.medium",
        "radius.large",
        "radius.round",
      ]);

      // The sheet the published page compiles writes every one of them, and
      // still writes the built-in `space.4` the Pricing starter reads.
      // Over the engine's own variables, as the page renderer layers them.
      const sheet = siteSheet(
        await loadSiteStyle({ nextly: t.nextly as never })
      );
      const { css } = compileSiteSheet(
        { ...sheet, tokens: resolveSiteTokens(sheet.tokens) },
        {}
      );
      for (const written of [
        "--site-space-4:1rem",
        "--site-space-2xs:4px",
        "--site-space-m:16px",
        "--site-space-3xl:64px",
        "--site-radius-small:4px",
        "--site-radius-round:9999px",
      ]) {
        expect(css).toContain(written);
      }
    });

    it("stores them on a new site whose record was created empty before the start judged it", async () => {
      // A record a read created with no variables, on a database with no
      // account and no page: what an earlier start's read leaves.
      const first = await startOn([pageBuilder()]);
      await recordOnceStored(first);
      await withoutStarterValues(first);
      expect(tokensOf(await storedRecord(first))).toEqual([]);

      const t = await startOn([pageBuilder()]);

      await expect
        .poll(async () => tokensOf(await storedRecord(t)).length, {
          timeout: 5_000,
        })
        .toBe(STARTER_DESIGN_VALUES.length);
    });

    it("leaves the record as it is when the site starts again, once it has an account", async () => {
      const first = await startOn([pageBuilder()]);
      await recordOnceStored(first);
      await addAccount(first);
      const before = await rawRecord(first);

      const t = await startOn([pageBuilder()]);
      // A creating read, as the editor's first open makes.
      await t.nextly.findSingle({
        slug: SITE_STYLE_SLUG,
        overrideAccess: true,
      } as never);

      expect(await rawRecord(t)).toEqual(before);
    });

    it("writes nothing to a site with an account and no design record, and its first save stores no starter value", async () => {
      // An earlier site: an account, and the page builder never started.
      await addAccount(await startOn(undefined));

      const t = await startOn([pageBuilder()]);
      // Wait out anything the start began after the boot: the start may
      // create the record, as it did before this release, but with nothing
      // in it.
      await new Promise(resolve => setTimeout(resolve, 500));
      expect(tokensOf(await storedRecord(t))).toEqual([]);
      // A first save that leaves the variables out keeps them as they are:
      // none.
      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { fonts: [], _overwrite: true },
        overrideAccess: true,
      } as never);
      expect(tokensOf(await storedRecord(t))).toEqual([]);

      await t.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          tokens: {
            tokens: [
              {
                name: "color.brand",
                kind: "color",
                values: { light: "#123456" },
              },
            ],
          },
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);

      expect(tokensOf(await storedRecord(t)).map(token => token.name)).toEqual([
        "color.brand",
      ]);
    });

    it("leaves a stored design record exactly as it was, row for row", async () => {
      const first = await startOn([pageBuilder()]);
      await recordOnceStored(first);
      await addAccount(first);
      // The author's own variables, as an earlier release stored them.
      await first.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: {
          tokens: {
            tokens: [
              {
                name: "color.brand",
                kind: "color",
                values: { light: "#123456" },
              },
            ],
          },
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      const before = await rawRecord(first);
      // CONTROL: the row read is the record, holding the author's value.
      expect(JSON.stringify(before)).toContain("#123456");

      const t = await startOn([pageBuilder()]);
      await new Promise(resolve => setTimeout(resolve, 500));

      expect(await rawRecord(t)).toEqual(before);
    });

    it("seeds nothing where the host's code supplies radius values", async () => {
      const t = await startOn([
        pageBuilder({
          siteStyle: {
            tokens: {
              tokens: [
                {
                  name: "radius.card",
                  kind: "dimension",
                  values: { light: "12px" },
                },
              ],
            },
          },
        }),
      ]);

      // CONTROL: the start still creates the new site's record.
      const doc = await recordOnceStored(t);
      expect(doc).not.toBeNull();
      expect(tokensOf(doc)).toEqual([]);
    });
  }
);
