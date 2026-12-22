/**
 * The starter spacing steps, corner sizes, growing heading sizes and widths,
 * against a real instance on every configured dialect, each case on a
 * database of its own that it starts the site on more than once, as a deploy
 * does.
 *
 * What separates a correct release from a plausible broken one:
 * - a new site (a database with no account and no page when it first
 *   starts) has its design record stored with the eight spacing steps under
 *   "Spacing steps", the four radius values, H1 to H3 growing with the
 *   screen, Content width at the built-in 72rem and Reading width, and its
 *   sheet writes them beside `space.4`, with H4 to H6 on their fixed
 *   built-in sizes;
 * - a site that already has an account and no design record gets nothing
 *   written when it starts, its sheet keeps the fixed built-in heading
 *   sizes and the built-in content width, and a later save of a color stores
 *   no starter value;
 * - a stored design record is left exactly as it is, row for row, by a start
 *   of the release, with or without a content width of its own, and no
 *   width is added to it;
 * - a host whose code supplies radius values gets no spacing or radius seed,
 *   one whose code supplies type sizes gets no heading seed, one whose code
 *   supplies a width gets no widths, and one whose code supplies all of them
 *   gets no seed at all.
 *
 * @module __tests__/site-style-starter.integration.test
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import {
  compileSiteSheet,
  DEFAULT_FLUID_RANGE,
  fluidValue,
  resolveSiteTokens,
} from "@nextlyhq/blocks-engine";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pageBuilder } from "../plugin";
import { codeSiteStyle, siteSheet, type SiteStyleData } from "../site-style";
import { loadSiteStyle } from "../site-style-load";
import {
  STARTER_DESIGN_VALUES,
  STARTER_HEADING_SIZES,
  STARTER_WIDTHS,
} from "../site-style-starter";
import { SITE_STYLE_SLUG } from "../site-style-storage";
import { readStoredJson } from "../stored-json";

import {
  adapterOn,
  siteDatabase,
  type SiteDatabase,
} from "./site-database-harness";
import { withoutStarterValues } from "./site-without-starter";

type Doc = Record<string, unknown> | null;

/** Everything a new site's first record is given, in order. */
const EVERY_STARTER = [
  ...STARTER_DESIGN_VALUES,
  ...STARTER_HEADING_SIZES,
  ...STARTER_WIDTHS,
];

/** The CSS custom property a type size writes, with its value. */
const typeSizeWritten = (level: string, value: string) =>
  `--site-font-size-${level}:${value}`;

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

    /**
     * The sheet the site's published pages compile, as CSS. A host whose code
     * supplies a site style hands the same object to the published route's
     * `loadSiteStyle` as `defaults`, so it is passed here as it is there.
     */
    async function publishedCss(
      t: TestNextly,
      defaults?: SiteStyleData
    ): Promise<string> {
      // Over the engine's own variables, as the page renderer layers them.
      const sheet = siteSheet(
        await loadSiteStyle({
          nextly: t.nextly as never,
          ...(defaults === undefined ? {} : { defaults }),
        })
      );
      return compileSiteSheet(
        { ...sheet, tokens: resolveSiteTokens(sheet.tokens) },
        {}
      ).css;
    }

    it("stores a new site's design record with the eight spacing steps, four radius values, growing H1 to H3 and two widths, beside space.4", async () => {
      const t = await startOn([pageBuilder()]);

      const doc = await recordOnceStored(t);
      const stored = tokensOf(doc);
      expect(stored).toEqual(
        EVERY_STARTER.map(token => expect.objectContaining(token))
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
        "font-size.h1",
        "font-size.h2",
        "font-size.h3",
        "content.width",
        "content.reading-width",
      ]);
      // Stored with the range they were made across, as Fluid stores them.
      expect(
        (readStoredJson(doc?.tokens) as { fluidRange?: unknown }).fluidRange
      ).toEqual(DEFAULT_FLUID_RANGE);

      // The sheet the published page compiles writes every one of them, and
      // still writes the built-in `space.4` the Pricing starter reads.
      const css = await publishedCss(t);
      for (const written of [
        "--site-space-4:1rem",
        "--site-space-2xs:4px",
        "--site-space-m:16px",
        "--site-space-3xl:64px",
        "--site-radius-small:4px",
        "--site-radius-round:9999px",
        // H1 32 to 48px, H2 28 to 36px, H3 24 to 28px, across 360 to 1280px.
        typeSizeWritten("h1", "clamp(2rem, 1.6087rem + 1.7391vw, 3rem)"),
        typeSizeWritten("h2", "clamp(1.75rem, 1.5543rem + 0.8696vw, 2.25rem)"),
        typeSizeWritten("h3", "clamp(1.5rem, 1.4022rem + 0.4348vw, 1.75rem)"),
        // H4 to H6 and Small stay on their fixed built-in sizes.
        typeSizeWritten("h4", "1.125rem"),
        typeSizeWritten("h5", "1rem"),
        typeSizeWritten("h6", "0.875rem"),
        typeSizeWritten("small", "0.875rem"),
        // Content width stays the built-in's 72rem; Reading width joins it.
        "--site-content-width:72rem",
        "--site-content-reading-width:720px",
      ]) {
        expect(css).toContain(written);
      }
      // Each heading's built-in fixed size is written no more.
      expect(css).not.toContain(typeSizeWritten("h1", "2.25rem"));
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
        .toBe(EVERY_STARTER.length);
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
      // Its pages keep the fixed built-in heading sizes.
      const css = await publishedCss(t);
      expect(css).toContain(typeSizeWritten("h1", "2.25rem"));
      expect(css).toContain(typeSizeWritten("h2", "1.75rem"));
      expect(css).toContain(typeSizeWritten("h3", "1.375rem"));
      expect(css).not.toMatch(/--site-font-size-h[1-3]:clamp\(/);
      // And the built-in content width, with no width added beside it.
      expect(css).toContain("--site-content-width:72rem");
      expect(css).not.toContain("--site-content-reading-width");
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
      const cssBefore = await publishedCss(first);
      // CONTROL: the row read is the record, holding the author's value.
      expect(JSON.stringify(before)).toContain("#123456");

      const t = await startOn([pageBuilder()]);
      await new Promise(resolve => setTimeout(resolve, 500));

      expect(await rawRecord(t)).toEqual(before);
      // And the CSS its pages publish, heading sizes included.
      expect(await publishedCss(t)).toBe(cssBefore);
    });

    it.each([
      ["a content width of its own and another width", true],
      ["no width of its own", false],
    ])(
      "leaves the widths of an existing site with %s as they were, and adds none",
      async (_site, own) => {
        const first = await startOn([pageBuilder()]);
        await recordOnceStored(first);
        await addAccount(first);
        const widths = own
          ? [
              {
                name: "content.width",
                kind: "dimension",
                values: { light: "80rem" },
              },
              {
                name: "content.wide",
                label: "Wide",
                kind: "dimension",
                values: { light: "1600px" },
              },
            ]
          : [];
        // The record as an earlier release stored it: no starter width in it.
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
                ...widths,
              ],
            },
            _overwrite: true,
          },
          overrideAccess: true,
        } as never);
        const before = await rawRecord(first);
        const cssBefore = await publishedCss(first);

        const t = await startOn([pageBuilder()]);
        await new Promise(resolve => setTimeout(resolve, 500));

        expect(await rawRecord(t)).toEqual(before);
        const css = await publishedCss(t);
        expect(css).toBe(cssBefore);
        expect(css).toContain(
          `--site-content-width:${own ? "80rem" : "72rem"}`
        );
        expect(css.includes("--site-content-wide:1600px")).toBe(own);
        expect(css).not.toContain("--site-content-reading-width");
      }
    );

    /** A host's site style that its code supplies, with these values. */
    const codedStyle = (
      tokens: { name: string; values: { light: string } }[]
    ): SiteStyleData => ({
      tokens: {
        tokens: tokens.map(token => ({
          ...token,
          kind: "dimension" as const,
        })),
      },
    });
    const coded = (
      tokens: { name: string; values: { light: string } }[]
    ): ReturnType<typeof pageBuilder> =>
      pageBuilder({ siteStyle: codedStyle(tokens) });

    it("seeds no spacing or radius where the host's code supplies radius values, and still grows H1 to H3", async () => {
      const t = await startOn([
        coded([{ name: "radius.card", values: { light: "12px" } }]),
      ]);

      const doc = await recordOnceStored(t);
      expect(tokensOf(doc).map(token => token.name)).toEqual([
        "font-size.h1",
        "font-size.h2",
        "font-size.h3",
        "content.width",
        "content.reading-width",
      ]);
    });

    it("seeds no widths where the host's code supplies one, and its pages keep the host's", async () => {
      const host = codedStyle([
        { name: "content.width", values: { light: "80rem" } },
      ]);
      const t = await startOn([pageBuilder({ siteStyle: host })]);

      const doc = await recordOnceStored(t);
      expect(tokensOf(doc).map(token => token.name)).toEqual(
        [...STARTER_DESIGN_VALUES, ...STARTER_HEADING_SIZES].map(
          token => token.name
        )
      );
      const css = await publishedCss(t, host);
      expect(css).toContain("--site-content-width:80rem");
      expect(css).not.toContain("--site-content-reading-width");
    });

    it("seeds no heading sizes where the host's code supplies type sizes", async () => {
      const host = codedStyle([
        { name: "font-size.h1", values: { light: "40px" } },
      ]);
      const t = await startOn([pageBuilder({ siteStyle: host })]);

      const doc = await recordOnceStored(t);
      expect(tokensOf(doc).map(token => token.name)).toEqual(
        [...STARTER_DESIGN_VALUES, ...STARTER_WIDTHS].map(token => token.name)
      );
      // The host's own H1 is what its pages publish, with no growing H1
      // seeded over it.
      const css = await publishedCss(t, host);
      expect(css).toContain(typeSizeWritten("h1", "40px"));
      expect(css).not.toContain(
        typeSizeWritten("h1", "clamp(2rem, 1.6087rem + 1.7391vw, 3rem)")
      );
    });

    it("grows H1 to H3 across a fluid range the host's code locks, and stores that same range", async () => {
      // A range the code locks: the record's own is never read over it, and
      // a write may store only the code's own value.
      const range = { min: 400, max: 1440 };
      const host = {
        tokens: { tokens: [], fluidRange: { value: range, locked: true } },
      };
      const t = await startOn([pageBuilder({ siteStyle: host })]);

      const doc = await recordOnceStored(t);
      const held = readStoredJson(doc?.tokens) as {
        fluidRange?: unknown;
        tokens?: { name: string; values: { light: string } }[];
      };
      // Not refused by the lock: the starter stores the code's own range.
      expect(held.fluidRange).toEqual(range);
      const grown = fluidValue({ small: 32, large: 48 }, range);
      expect(
        held.tokens?.find(token => token.name === "font-size.h1")?.values.light
      ).toBe(grown);
      // CONTROL: the default range would give another size.
      expect(grown).not.toBe(
        fluidValue({ small: 32, large: 48 }, DEFAULT_FLUID_RANGE)
      );
      // And the pages publish H1 grown across the locked range.
      const css = await publishedCss(t, codeSiteStyle(host));
      expect(css).toContain(typeSizeWritten("h1", grown));
    });

    it("seeds nothing where the host's code supplies radius values, type sizes and a width", async () => {
      const t = await startOn([
        coded([
          { name: "radius.card", values: { light: "12px" } },
          { name: "font-size.h1", values: { light: "40px" } },
          { name: "content.wide", values: { light: "90rem" } },
        ]),
      ]);

      // CONTROL: the start still creates the new site's record.
      const doc = await recordOnceStored(t);
      expect(doc).not.toBeNull();
      expect(tokensOf(doc)).toEqual([]);
    });
  }
);
