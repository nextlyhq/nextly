/**
 * A save that takes its language down is judged on the document it writes: the language's own
 * held change over the live document, never the shared part held for the languages still live.
 * An unpublish puts nothing live, so the held shared part stays held, and a field rule reading a
 * shared value reads the live one.
 *
 * A remark every language translates, guarded by a lock every language shares: live at one value
 * and held at the other in the shared part, German's save of the remark that takes German down is
 * allowed or refused by the live lock alone. Entries and Singles, by request, as the editor and a
 * script save. Run on per-language storage, every installation's layout, where each language keeps
 * its own status.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defineCollection, defineSingle, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentRequests } from "../../field-groups/__tests__/helpers/document-requests";

const PAGES = "ltd_pages";
/** Singles are one document each, so every case gets a Single of its own. */
const SINGLE_CASES = 2;
const singleSlug = (slot: number) => `ltd_home${slot}`;
const SINGLES = Array.from({ length: SINGLE_CASES }, (_, slot) =>
  singleSlug(slot)
);
const LOCKS = ["fixed", "open"] as const;
type Lock = (typeof LOCKS)[number];
const other = (lock: Lock): Lock => (lock === "fixed" ? "open" : "fixed");

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title", localized: true }),
    // Every language's.
    text({ name: "lock", localized: false }),
    // Each language's own, guarded by the shared lock.
    text({
      name: "remark",
      localized: true,
      access: {
        update: ({ data }: { data?: Record<string, unknown> }) =>
          data?.lock !== "fixed",
      },
    }),
  ],
  access: {
    read: () => true,
    update: () => true,
    publish: () => true,
    unpublish: () => true,
  },
} as const;

describe.each(getConfiguredTestDialects())(
  "a language taken down reads the live shared part (%s, per-language storage)",
  dialect => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let nextSingle = 0;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: PAGES,
            ...shape,
            access: { ...shape.access, create: () => true },
          }),
        ],
        singles: SINGLES.map(slug =>
          defineSingle({ slug, ...shape, fields: [...shape.fields] })
        ),
      });
      expect(t.adapter.dialect).toBe(dialect);
      by = await documentRequests(t);
      nextSingle = 0;
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** A document live in every language, each with its remark "first". Its path. */
    async function liveEverywhere(kind: "an entry" | "a Single") {
      let path: string;
      if (kind === "an entry") {
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${PAGES}/entries?locale=en&fallback-locale=none`,
            { title: "Title", status: "draft" }
          )
        );
        path = `collections/${PAGES}/entries/${String(created.id)}`;
      } else {
        if (nextSingle >= SINGLE_CASES) throw new Error("out of Singles");
        path = `singles/${singleSlug(nextSingle++)}`;
      }
      await by.ok(
        by.save(path, "en", {
          title: "Title",
          remark: "first",
          status: "published",
        })
      );
      for (const locale of ["fr", "de"]) {
        await by.ok(
          by.save(path, locale, { title: `Title ${locale}`, remark: "first" })
        );
        const live = await by.publish(path, { locales: [locale] });
        expect(live.status, JSON.stringify(live.json)).toBeLessThan(300);
      }
      return path;
    }

    /** Whether a reader of `locale` finds the document live. */
    const isLiveIn = async (path: string, locale: string) =>
      (await by.send("GET", `${path}?locale=${locale}&fallback-locale=none`))
        .status < 300;

    it.each(
      (["an entry", "a Single"] as const).flatMap(what =>
        LOCKS.map(live => ({ what, live }))
      )
    )(
      "judges $what's German remark saved as German is taken down by the live $live lock, the other held",
      async ({ what, live }) => {
        const path = await liveEverywhere(what);
        // The lock live as `live`, then held as the other in the shared part.
        await by.ok(by.save(path, "en", { lock: live, status: "published" }));
        await by.ok(by.save(path, "en", { lock: other(live) }));
        expect((await by.read(path, "en")).lock).toBe(live);
        expect((await by.read(path, "en", "&draft=1")).lock).toBe(other(live));
        expect(await isLiveIn(path, "de")).toBe(true);

        await by.ok(by.save(path, "de", { remark: "new", status: "draft" }));

        // German is taken down, its remark stored as the live lock decides.
        expect(await isLiveIn(path, "de")).toBe(false);
        expect((await by.read(path, "de", "&status=all")).remark).toBe(
          live === "open" ? "new" : "first"
        );
        // The shared part stays held, as it was, for the languages still live.
        expect(await isLiveIn(path, "en")).toBe(true);
        expect((await by.read(path, "en")).lock).toBe(live);
        expect((await by.read(path, "en", "&draft=1")).lock).toBe(other(live));
      }
    );
  }
);
