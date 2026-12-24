/**
 * A field update rule reads `data` as the entry, in the language the write writes, as it will
 * stand once the write is made: the stored entry with the write laid over it. A rule reading a
 * sibling field the write does not send reads that sibling's stored value, on every door a write
 * comes through, for an entry and a Single, in both storage layouts.
 *
 * The rule under test guards a shared `label` by a translated sibling, `tier`: `label` may change
 * only while the entry's tier is not "fixed". English's tier is "fixed" or "open", French's
 * "open". Every write sends `label` and leaves `tier` out, so only the stored sibling can decide:
 * each door is asked twice with the same write, refused while English's stored tier is "fixed"
 * and allowed while it is "open". The plausible broken builder hands the rule the write alone; it
 * reads no tier there and allows both.
 *
 * Each language keeps its own tier, so a rule must read the tier of the language written. The site
 * has three languages, and a translated `note` is guarded by the same rule: a German write is
 * judged while German alone holds the refusing tier, and the default language and French the
 * other, and the reverse. A rule handed another language's entry, the default's above all,
 * answers each of those the wrong way.
 *
 * The writer holds read, update and publish on everything, so no rule but these can refuse.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../config";
import { mayWriteEntry } from "../../../plugins/entry-write-access";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentRequests } from "../../field-groups/__tests__/helpers/document-requests";
import type { Doc } from "../../field-groups/__tests__/helpers/document-requests";

/** May read, update and publish everything here; only `label`'s rule can refuse them. */
const EDITOR = "rule-entry-editor";
const EDITOR_CONTEXT = {
  user: { id: EDITOR, email: `${EDITOR}@example.test` },
};

/** `label` may change only while the entry's tier is not "fixed". */
const labelRule = ({ data }: { data?: Record<string, unknown> }) =>
  data?.tier !== "fixed";
/** `memo` may change only while the entry's stage is not "fixed". */
const memoRule = ({ data }: { data?: Record<string, unknown> }) =>
  data?.stage !== "fixed";
/** `badge` may change only while the entry's rank is "open": a rule that allows by a sibling. */
const badgeRule = ({ data }: { data?: Record<string, unknown> }) =>
  data?.rank === "open";
/** Anyone but the editor. */
const notTheEditor = ({ user }: { user?: unknown }) =>
  (user as { id?: unknown } | undefined)?.id !== EDITOR;
/** `token` may change only while `meta`'s label is "changed": a rule reading a group's row. */
const tokenRule = ({ data }: { data?: Record<string, unknown> }) =>
  (data?.meta as Record<string, unknown> | undefined)?.label === "changed";
/** `tag` reads the seal of the field group held in `holder`. */
const tagRule = ({ data }: { data?: Record<string, unknown> }) =>
  (
    (data?.holder as Record<string, unknown> | undefined)?.piece as
      | Record<string, unknown>
      | undefined
  )?.seal === "changed";
/** `remark` may change only while the shared lock is not "fixed". */
const remarkRule = ({ data }: { data?: Record<string, unknown> }) =>
  data?.lock !== "fixed";
/** The other tier: what a read hook shows of a stored one, on the collection that shows it so. */
const flipped = (value: unknown) =>
  value === "fixed" ? "open" : value === "open" ? "fixed" : value;

/** Table names of this file's own, so files sharing slugs never share a table. */
const PAGES = "rle_pages";
/** The same shape, with `tier` hidden from the editor by a read rule. */
const HIDDEN = "rle_hidden";
/** A field group whose `stamp` is guarded by its own `tone`, as `label` is by `tier`. */
const CARDS = "rle_cards";
const CARD = "rle_card";
/** A field group with a translated mark and a seal every language shares, guarded by the mark. */
const CREST = "rle_crest";
/** A field group placed inside a group, held inline: a mark the editor may not change, and a seal it guards. */
const INNER = "rle_inner";
/** `label` inside a row may change only while the row's tier is not "fixed". */
const rowLabelRule = ({ data }: { data?: Record<string, unknown> }) =>
  data?.tier !== "fixed";
/** The page shape, with a read hook showing each tier as the other. */
const SHOWN = "rle_shown";
/** The page shape with a stage the editor may not change and a memo it guards. */
const STAGED = "rle_staged";
/** Singles are one document each, so every case gets one of its own. */
const SINGLE_CASES = 80;
const HIDDEN_SINGLE_CASES = 4;
const SHOWN_SINGLE_CASES = 2;
const shownSingle = (slot: number) => `rle_shown_home${slot}`;
const STAGED_SINGLE_CASES = 6;
const stagedSingle = (slot: number) => `rle_staged_home${slot}`;
const homeSingle = (slot: number) => `rle_home${slot}`;
const hiddenSingle = (slot: number) => `rle_hidden_home${slot}`;

const shape = (
  options: {
    tierRead?: (args: { user?: unknown }) => boolean;
    tierShown?: (value: unknown) => unknown;
    staged?: boolean;
  } = {}
) => ({
  localized: true,
  status: true,
  versions: { drafts: true, maxPerDoc: false as const },
  fields: [
    text({ name: "title" }),
    // Translated: each language keeps its own.
    text({
      name: "tier",
      ...(options.tierRead ? { access: { read: options.tierRead } } : {}),
      ...(options.tierShown
        ? {
            hooks: {
              afterRead: [
                ({ value }: { value?: unknown }) => options.tierShown?.(value),
              ],
            },
          }
        : {}),
    }),
    // Every language's, guarded by the tier of the language written.
    text({ name: "label", localized: false, access: { update: labelRule } }),
    // Translated, guarded the same way: a write of it reaches its own language alone.
    text({ name: "note", access: { update: labelRule } }),
    // A translated rank, and a badge allowed only by an "open" one.
    text({ name: "rank" }),
    text({ name: "badge", access: { update: badgeRule } }),
    // A translated stage the editor may not change, and a memo guarded by it.
    ...(options.staged
      ? [
          text({ name: "stage", access: { update: notTheEditor } }),
          text({ name: "memo", access: { update: memoRule } }),
        ]
      : []),
    // A field group whose shared seal is guarded by its translated mark.
    fieldGroup({ name: "crest", component: CREST }),
    // A group and a repeater whose rows hold a tier the editor may not change and a label it
    // guards, and a group holding a field group inline.
    group({
      name: "meta",
      fields: [
        text({ name: "tier", access: { update: notTheEditor } }),
        text({ name: "label", access: { update: rowLabelRule } }),
      ],
    }),
    repeater({
      name: "lines",
      fields: [
        text({ name: "tier", access: { update: notTheEditor } }),
        text({ name: "label", access: { update: rowLabelRule } }),
      ],
    }),
    group({
      name: "holder",
      fields: [fieldGroup({ name: "piece", component: INNER })],
    }),
    // A second group holding a field group inline under the same field name.
    group({
      name: "spare",
      fields: [fieldGroup({ name: "piece", component: INNER })],
    }),
    // A token guarded by meta's label, a lock every language shares, and a translated remark
    // guarded by the lock.
    text({ name: "token", access: { update: tokenRule } }),
    // A tag guarded by the seal of the field group held inline in `holder`.
    text({ name: "tag", access: { update: tagRule } }),
    text({ name: "lock", localized: false }),
    text({ name: "remark", access: { update: remarkRule } }),
    // A group allowed only by an "open" rank, as a whole.
    group({
      name: "panel",
      access: { update: badgeRule },
      fields: [text({ name: "caption" })],
    }),
    // A group whose words are guarded by the kind in the same row.
    group({
      name: "box",
      fields: [
        text({ name: "kind" }),
        text({
          name: "words",
          access: {
            update: ({ data }: { data?: Record<string, unknown> }) =>
              data?.kind !== "fixed",
          },
        }),
      ],
    }),
  ],
});

/** Everything open: only `label`'s rule refuses. A Single has no `create` to open. */
const singleAccess = {
  read: () => true,
  update: () => true,
  publish: () => true,
  unpublish: () => true,
};
const access = { ...singleAccess, create: () => true };

const TIERS = ["fixed", "open"] as const;
type Tier = (typeof TIERS)[number];
const LOCALES = ["en", "fr", "de"] as const;
type Locale = (typeof LOCALES)[number];
const flip = (tier: Tier): Tier => (tier === "fixed" ? "open" : "fixed");
/** German at `german`, and the default language and French at the other tier. */
const germanAlone = (german: Tier): Record<Locale, Tier> => ({
  en: flip(german),
  fr: flip(german),
  de: german,
});
const HOLDERS = ["an entry", "a Single"] as const;
type Holder = (typeof HOLDERS)[number];

describeEachDialect("a field rule reads the entry the save leaves", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let editor: Awaited<ReturnType<typeof documentRequests>>;
    const next = { home: 0, hidden: 0, shown: 0, staged: 0 };

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        seedPublic: true,
        localization: { locales: [...LOCALES], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: INNER,
            fields: [
              text({ name: "mark", access: { update: notTheEditor } }),
              text({
                name: "seal",
                access: {
                  update: ({ data }: { data?: Record<string, unknown> }) =>
                    data?.mark !== "fixed",
                },
              }),
            ],
          }),
          defineFieldGroup({
            slug: CREST,
            fields: [
              text({ name: "mark" }),
              text({
                name: "seal",
                localized: false,
                access: {
                  update: ({ data }: { data?: Record<string, unknown> }) =>
                    data?.mark !== "fixed",
                },
              }),
            ],
          }),
          defineFieldGroup({
            slug: CARD,
            fields: [
              text({ name: "tone" }),
              text({
                name: "stamp",
                access: {
                  update: ({ data }: { data?: Record<string, unknown> }) =>
                    data?.tone !== "fixed",
                },
              }),
            ],
          }),
        ],
        collections: [
          defineCollection({ slug: PAGES, ...shape(), access }),
          defineCollection({
            slug: HIDDEN,
            ...shape({ tierRead: notTheEditor }),
            access,
          }),
          defineCollection({
            slug: SHOWN,
            ...shape({ tierShown: flipped }),
            access,
          }),
          defineCollection({
            slug: STAGED,
            ...shape({ staged: true }),
            access,
          }),
          // No lifecycle: an instance's save is written as it is sent.
          defineCollection({
            slug: CARDS,
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "card", component: CARD }),
            ],
            access,
          }),
        ],
        singles: [
          ...Array.from({ length: SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: homeSingle(slot),
              ...shape(),
              access: singleAccess,
            })
          ),
          ...Array.from({ length: HIDDEN_SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: hiddenSingle(slot),
              ...shape({ tierRead: notTheEditor }),
              access: singleAccess,
            })
          ),
          ...Array.from({ length: SHOWN_SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: shownSingle(slot),
              ...shape({ tierShown: flipped }),
              access: singleAccess,
            })
          ),
          ...Array.from({ length: STAGED_SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: stagedSingle(slot),
              ...shape({ staged: true }),
              access: singleAccess,
            })
          ),
        ],
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [
        PAGES,
        HIDDEN,
        SHOWN,
        STAGED,
        CARDS,
        ...Array.from({ length: SINGLE_CASES }, (_, slot) => homeSingle(slot)),
        ...Array.from({ length: HIDDEN_SINGLE_CASES }, (_, slot) =>
          hiddenSingle(slot)
        ),
        ...Array.from({ length: SHOWN_SINGLE_CASES }, (_, slot) =>
          shownSingle(slot)
        ),
        ...Array.from({ length: STAGED_SINGLE_CASES }, (_, slot) =>
          stagedSingle(slot)
        ),
      ];
      await userWhoMay(t, EDITOR, "read", slugs);
      for (const action of ["create", "update", "publish", "unpublish"]) {
        await grantTo(t, EDITOR, action, slugs);
      }
      // Several super admins, taken in turn, so no one key meets the rate a key may ask at.
      const admins = [await documentRequests(t)];
      for (const id of ["rle-admin-2", "rle-admin-3", "rle-admin-4"]) {
        await superAdminUser(t, id);
        admins.push(await documentRequests(t, id));
      }
      let turn = 0;
      const nextAdmin = () => admins[turn++ % admins.length];
      by = {
        send: (...args) => nextAdmin().send(...args),
        ok: answer => nextAdmin().ok(answer),
        read: (...args) => nextAdmin().read(...args),
        save: (...args) => nextAdmin().save(...args),
        publish: (...args) => nextAdmin().publish(...args),
        discard: (...args) => nextAdmin().discard(...args),
        restore: (...args) => nextAdmin().restore(...args),
      };
      editor = await documentRequests(t, EDITOR);
      next.home = 0;
      next.hidden = 0;
      next.shown = 0;
      next.staged = 0;
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /**
     * A document live in every language, tier "open", `label` and `note` "first", written by a
     * super admin, then each language's tier set as `tiers` gives it. Its path, its id where it
     * is an entry, and its slug.
     */
    async function liveInAll(
      what: Holder,
      tiers: Record<Locale, Tier>,
      variant: "plain" | "hidden" | "shown" | "staged" = "plain"
    ): Promise<{ path: string; id?: string; slug: string }> {
      let path: string;
      let id: string | undefined;
      let slug: string;
      if (what === "an entry") {
        slug = {
          plain: PAGES,
          hidden: HIDDEN,
          shown: SHOWN,
          staged: STAGED,
        }[variant];
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${slug}/entries?locale=en&fallback-locale=none`,
            { title: "one", status: "draft" }
          )
        );
        id = String(created.id);
        path = `collections/${slug}/entries/${id}`;
      } else {
        slug = {
          plain: () => homeSingle(next.home++),
          hidden: () => hiddenSingle(next.hidden++),
          shown: () => shownSingle(next.shown++),
          staged: () => stagedSingle(next.staged++),
        }[variant]();
        path = `singles/${slug}`;
      }
      for (const locale of LOCALES) {
        await by.ok(
          by.save(path, locale, {
            title: `one ${locale}`,
            tier: "open",
            label: "first",
            note: "first",
            rank: "open",
            badge: "first",
            ...(variant === "staged" ? { stage: "open", memo: "first" } : {}),
            box: { kind: "open", words: "first" },
            status: "published",
          })
        );
      }
      await setTiers(path, tiers);
      return { path, ...(id === undefined ? {} : { id }), slug };
    }

    /**
     * Each language's tier as `tiers` gives it, written and published by a super admin, over a
     * document whose tiers are all "open".
     */
    async function setTiers(path: string, tiers: Record<Locale, Tier>) {
      for (const locale of LOCALES) {
        if (tiers[locale] === "open") continue;
        await by.ok(
          by.save(path, locale, { tier: tiers[locale], status: "published" })
        );
      }
    }

    /** English at `english`, French and German "open". */
    const englishAt = (english: Tier): Record<Locale, Tier> => ({
      en: english,
      fr: "open",
      de: "open",
    });
    const liveWithEnglishAt = (what: Holder, english: Tier, hidden = false) =>
      liveInAll(what, englishAt(english), hidden ? "hidden" : "plain");

    /** `label` as English readers see it live, and as English's held change holds it. */
    const liveLabel = async (path: string) => (await by.read(path, "en")).label;
    const heldLabel = async (path: string) =>
      (await by.read(path, "en", "&draft=1")).label;

    /** `note` as a language's readers see it live, and as its held change holds it. */
    const liveNote = async (path: string, locale: Locale) =>
      (await by.read(path, locale)).note;
    const heldNote = async (path: string, locale: Locale) =>
      (await by.read(path, locale, "&draft=1")).note;

    /** What a write let through: "changed" where the tier allows it, "first" otherwise. */
    const expected = (english: Tier) =>
      english === "open" ? "changed" : "first";

    const cases = (holders: readonly Holder[]) =>
      holders.flatMap(what => TIERS.map(english => ({ what, english })));

    it.each(cases(HOLDERS))(
      "reads English's stored $english tier on a status publish of $what that sends label alone",
      async ({ what, english }) => {
        const { path } = await liveWithEnglishAt(what, english);
        const answer = await editor.save(path, "en", {
          label: "changed",
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await liveLabel(path)).toBe(expected(english));
      }
    );

    it.each(cases(HOLDERS))(
      "reads English's stored $english tier on a held save of $what that sends label alone",
      async ({ what, english }) => {
        const { path } = await liveWithEnglishAt(what, english);
        const answer = await editor.save(path, "en", { label: "changed" });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        // Held: nothing goes live, and the held change carries label only where it is allowed.
        expect(await liveLabel(path)).toBe("first");
        expect(await heldLabel(path)).toBe(expected(english));
      }
    );

    it.each(cases(HOLDERS))(
      "reads English's stored $english tier on a Direct API publish of $what that sends label alone",
      async ({ what, english }) => {
        const { id, slug, path } = await liveWithEnglishAt(what, english);
        const data = {
          label: "changed",
          status: "published",
          _overwrite: true,
        };
        if (what === "an entry") {
          await t.nextly.update({
            collection: slug,
            id: id as string,
            data,
            locale: "en",
            overrideAccess: false,
            user: EDITOR_CONTEXT.user,
          } as never);
        } else {
          await t.nextly.updateSingle({
            slug,
            data,
            locale: "en",
            overrideAccess: false,
            user: EDITOR_CONTEXT.user,
          } as never);
        }
        expect(await liveLabel(path)).toBe(expected(english));
      }
    );

    // The bulk and transactional doors write the default language, English.
    const ENTRY_ONLY_DOORS = [
      "a bulk update",
      "a batch save",
      "a save in a transaction",
    ] as const;

    it.each(
      ENTRY_ONLY_DOORS.flatMap(door =>
        TIERS.map(english => ({ door, english }))
      )
    )(
      "reads English's stored $english tier on $door of an entry that sends label alone",
      async ({ door, english }) => {
        const { id, path } = await liveWithEnglishAt("an entry", english);
        const data = {
          label: "changed",
          status: "published",
          _overwrite: true,
        };
        const service = t.getService("collectionService");
        if (door === "a bulk update") {
          const answer = await editor.send(
            "POST",
            `collections/${PAGES}/entries/bulk-update`,
            { ids: [id], data }
          );
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        } else if (door === "a batch save") {
          await service.updateMany(
            PAGES,
            [{ id: id as string, data }],
            EDITOR_CONTEXT as never
          );
        } else {
          await service.withTransaction(tx =>
            service.updateEntryInTransaction(
              tx,
              PAGES,
              id as string,
              data,
              EDITOR_CONTEXT as never
            )
          );
        }
        expect(await liveLabel(path)).toBe(expected(english));
      }
    );

    // The publish route judges the held change it promotes on the document it writes: a held
    // label allowed under an "open" tier, then a held tier of `english`, put live
    // together. The control for the doors above.
    it.each(cases(HOLDERS))(
      "judges a publish of $what's held change by the $english tier it holds",
      async ({ what, english }) => {
        const { path } = await liveWithEnglishAt(what, "open");
        await editor.ok(editor.save(path, "en", { label: "changed" }));
        await editor.ok(editor.save(path, "en", { tier: english }));
        const answer = await editor.publish(path, {
          locales: ["en"],
          shared: true,
        });
        if (english === "open") {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        }
        expect(await liveLabel(path)).toBe(expected(english));
      }
    );

    // The admin's save sends every field the editor was shown, and leaves out one a read rule
    // hid from them that nobody changed: here `tier`. Its rule reads the stored tier all
    // the same.
    it.each(cases(HOLDERS))(
      "reads English's stored $english tier on the admin's publish of $what when the editor may not read it",
      async ({ what, english }) => {
        const { path } = await liveWithEnglishAt(what, english, true);
        // The editor is shown no tier.
        expect(await editor.read(path, "en")).not.toHaveProperty("tier");
        const answer = await editor.save(path, "en", {
          title: "one",
          label: "changed",
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await liveLabel(path)).toBe(expected(english));
      }
    );

    // A restore of `label` alone from a version that holds it changed is held as a draft, and
    // judged on English's stored entry as a save is: what it reports as restored is what it
    // holds.
    it.each(cases(HOLDERS))(
      "reads English's stored $english tier on a restore of $what's label alone",
      async ({ what, english }) => {
        const { path } = await liveWithEnglishAt(what, "open");
        await by.ok(
          by.save(path, "en", { label: "changed", status: "published" })
        );
        const { json } = await by.send("GET", `${path}/versions?limit=50`);
        const changed = ((json.items ?? json.data) as Doc[])
          .filter(version => version.locale === "en")
          .map(version => Number(version.versionNo))
          .sort((a, b) => b - a)[0];
        // `label` back first, then the tier: a save setting both is judged on the tier
        // it sets.
        await by.ok(
          by.save(path, "en", { label: "first", status: "published" })
        );
        await setTiers(path, englishAt(english));
        const answer = await editor.send(
          "POST",
          `${path}/versions/${changed}/restore`,
          { fields: ["label"], _overwrite: true }
        );
        if (english === "open") {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        } else {
          // Nothing of the version may be brought back, and the restore says so.
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(JSON.stringify(answer.json)).toContain("NOTHING_TO_RESTORE");
        }
        expect(await liveLabel(path)).toBe("first");
        expect(await heldLabel(path)).toBe(expected(english));
      }
    );

    // A plugin's check of a write before it makes it answers as the write will.
    it.each(cases(HOLDERS))(
      "answers a plugin's check of a publish of $what that sends label alone by English's stored $english tier",
      async ({ what, english }) => {
        const { id, slug, path } = await liveWithEnglishAt(what, english);
        const write = {
          fields: ["label"],
          data: { label: "changed" },
          status: "published",
          locale: "en",
        };
        const allowed = await mayWriteEntry(
          EDITOR_CONTEXT as never,
          what === "an entry"
            ? { collection: slug, id: id as string, ...write }
            : { single: slug, ...write }
        );
        expect(allowed).toBe(english === "open");
        // And the write it checked does what it said.
        await editor.ok(
          editor.save(path, "en", { label: "changed", status: "published" })
        );
        expect(await liveLabel(path)).toBe(expected(english));
      }
    );

    // A save adds to the held change, so a check of it reads the held change too: English's held
    // tier decides, not its live one, for a plugin's check and for a restore alike.
    it.each(cases(HOLDERS))(
      "answers a plugin's check of a save of $what that sends label alone by English's held tier, live $english",
      async ({ what, english }) => {
        const { id, slug, path } = await liveWithEnglishAt(what, english);
        await by.ok(by.save(path, "en", { tier: flip(english) }));
        const write = {
          fields: ["label"],
          data: { label: "changed" },
          locale: "en",
        };
        const allowed = await mayWriteEntry(
          EDITOR_CONTEXT as never,
          what === "an entry"
            ? { collection: slug, id: id as string, ...write }
            : { single: slug, ...write }
        );
        expect(allowed).toBe(flip(english) === "open");
        // And the write it checked does what it said.
        await editor.ok(editor.save(path, "en", { label: "changed" }));
        expect(await heldLabel(path)).toBe(expected(flip(english)));
        expect(await liveLabel(path)).toBe("first");
      }
    );

    it.each(cases(HOLDERS))(
      "reads English's held tier on a restore of $what's label alone, live $english",
      async ({ what, english }) => {
        const { path } = await liveWithEnglishAt(what, "open");
        await by.ok(
          by.save(path, "en", { label: "changed", status: "published" })
        );
        const { json } = await by.send("GET", `${path}/versions?limit=50`);
        const changed = ((json.items ?? json.data) as Doc[])
          .filter(version => version.locale === "en")
          .map(version => Number(version.versionNo))
          .sort((a, b) => b - a)[0];
        await by.ok(
          by.save(path, "en", { label: "first", status: "published" })
        );
        await setTiers(path, englishAt(english));
        await by.ok(by.save(path, "en", { tier: flip(english) }));
        const answer = await editor.send(
          "POST",
          `${path}/versions/${changed}/restore`,
          { fields: ["label"], _overwrite: true }
        );
        if (flip(english) === "open") {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(JSON.stringify(answer.json)).toContain("NOTHING_TO_RESTORE");
        }
        expect(await liveLabel(path)).toBe("first");
        expect(await heldLabel(path)).toBe(expected(flip(english)));
      }
    );

    // A field group's instance is saved key by key: its rules read the stored instance with the
    // save laid over it.
    it.each(TIERS)(
      "reads a field group instance's stored %s tone on a save that sends its stamp alone",
      async tone => {
        const created = await by.ok(
          by.send("POST", `collections/${CARDS}/entries?locale=en`, {
            title: "one",
            card: { tone, stamp: "first" },
          })
        );
        const path = `collections/${CARDS}/entries/${String(created.id)}`;
        const card = (await by.read(path, "en")).card as Doc;
        const answer = await editor.save(path, "en", {
          card: { id: card.id, stamp: "changed" },
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const stored = (await by.read(path, "en")).card as Doc;
        expect(stored.tone).toBe(tone);
        expect(stored.stamp).toBe(tone === "open" ? "changed" : "first");
      }
    );

    // German is neither the default language nor the only other one: each German write is
    // judged while German alone holds the refusing tier, and while it alone holds the allowing
    // one, so only German's own stored tier answers both.
    const germanCases = (holders: readonly Holder[]) =>
      holders.flatMap(what => TIERS.map(german => ({ what, german })));
    /** The note German readers see as `german` allows, and every other language's unchanged. */
    async function expectNotes(path: string, german: Tier) {
      expect(await liveNote(path, "de")).toBe(expected(german));
      expect(await liveNote(path, "en")).toBe("first");
      expect(await liveNote(path, "fr")).toBe("first");
    }

    it.each(germanCases(HOLDERS))(
      "reads German's own stored $german tier on a German status publish of $what that sends the note alone",
      async ({ what, german }) => {
        const { path } = await liveInAll(what, germanAlone(german));
        const answer = await editor.save(path, "de", {
          note: "changed",
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        await expectNotes(path, german);
      }
    );

    it.each(germanCases(HOLDERS))(
      "reads German's own stored $german tier on a German held save of $what that sends the note alone",
      async ({ what, german }) => {
        const { path } = await liveInAll(what, germanAlone(german));
        const answer = await editor.save(path, "de", { note: "changed" });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await liveNote(path, "de")).toBe("first");
        expect(await heldNote(path, "de")).toBe(expected(german));
      }
    );

    it.each(germanCases(HOLDERS))(
      "reads German's own stored $german tier on a German Direct API publish of $what that sends the note alone",
      async ({ what, german }) => {
        const { id, slug, path } = await liveInAll(what, germanAlone(german));
        const data = {
          note: "changed",
          status: "published",
          _overwrite: true,
        };
        if (what === "an entry") {
          await t.nextly.update({
            collection: slug,
            id: id as string,
            data,
            locale: "de",
            overrideAccess: false,
            user: EDITOR_CONTEXT.user,
          } as never);
        } else {
          await t.nextly.updateSingle({
            slug,
            data,
            locale: "de",
            overrideAccess: false,
            user: EDITOR_CONTEXT.user,
          } as never);
        }
        await expectNotes(path, german);
      }
    );

    it.each(germanCases(HOLDERS))(
      "answers a plugin's check of a German publish of $what that sends the note alone by German's own stored $german tier",
      async ({ what, german }) => {
        const { id, slug, path } = await liveInAll(what, germanAlone(german));
        const write = {
          fields: ["note"],
          data: { note: "changed" },
          status: "published",
          locale: "de",
        };
        const allowed = await mayWriteEntry(
          EDITOR_CONTEXT as never,
          what === "an entry"
            ? { collection: slug, id: id as string, ...write }
            : { single: slug, ...write }
        );
        expect(allowed).toBe(german === "open");
        await editor.ok(
          editor.save(path, "de", { note: "changed", status: "published" })
        );
        await expectNotes(path, german);
      }
    );

    it.each(germanCases(HOLDERS))(
      "reads German's own stored $german tier on a restore of $what's German note alone",
      async ({ what, german }) => {
        const { path } = await liveWithEnglishAt(what, "open");
        await by.ok(
          by.save(path, "de", { note: "changed", status: "published" })
        );
        const { json } = await by.send("GET", `${path}/versions?limit=50`);
        const changed = ((json.items ?? json.data) as Doc[])
          .filter(version => version.locale === "de")
          .map(version => Number(version.versionNo))
          .sort((a, b) => b - a)[0];
        await by.ok(
          by.save(path, "de", { note: "first", status: "published" })
        );
        await setTiers(path, germanAlone(german));
        const answer = await editor.send(
          "POST",
          `${path}/versions/${changed}/restore`,
          { fields: ["note"], _overwrite: true }
        );
        if (german === "open") {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(JSON.stringify(answer.json)).toContain("NOTHING_TO_RESTORE");
        }
        expect(await liveNote(path, "de")).toBe("first");
        expect(await heldNote(path, "de")).toBe(expected(german));
      }
    );

    it.each(germanCases(HOLDERS))(
      "reads German's own stored $german tier on the admin's German publish of $what when the editor may not read it",
      async ({ what, german }) => {
        const { path } = await liveInAll(what, germanAlone(german), "hidden");
        expect(await editor.read(path, "de")).not.toHaveProperty("tier");
        const answer = await editor.save(path, "de", {
          title: "one de",
          note: "changed",
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        await expectNotes(path, german);
      }
    );

    /** A field as a language's readers see it live, and as its held change holds it. */
    const liveOf = async (path: string, locale: Locale, field: string) =>
      (await by.read(path, locale))[field];
    const heldOf = async (path: string, locale: Locale, field: string) =>
      (await by.read(path, locale, "&draft=1"))[field];
    /** Every language live at `tier`. */
    const allAt = (tier: Tier): Record<Locale, Tier> => ({
      en: tier,
      fr: tier,
      de: tier,
    });

    /** A German write of `data` to `what` through `door`, by the editor. */
    async function germanWrite(
      door: "a status publish" | "a held save" | "the Direct API",
      what: Holder,
      at: { path: string; id?: string; slug: string },
      data: Doc
    ) {
      if (door === "the Direct API") {
        const sent = { ...data, status: "published", _overwrite: true };
        if (what === "an entry") {
          await t.nextly.update({
            collection: at.slug,
            id: at.id as string,
            data: sent,
            locale: "de",
            overrideAccess: false,
            user: EDITOR_CONTEXT.user,
          } as never);
        } else {
          await t.nextly.updateSingle({
            slug: at.slug,
            data: sent,
            locale: "de",
            overrideAccess: false,
            user: EDITOR_CONTEXT.user,
          } as never);
        }
        return;
      }
      const answer = await editor.save(
        at.path,
        "de",
        door === "a status publish" ? { ...data, status: "published" } : data
      );
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
    }
    const WRITE_DOORS = [
      "a status publish",
      "a held save",
      "the Direct API",
    ] as const;

    // A value the editor may not set is not written, so it decides no other field's rule:
    // German's stage stays as stored when the editor sends the other one with the memo, and the
    // memo is judged by the stored stage.
    it.each(
      WRITE_DOORS.flatMap(door =>
        germanCases(HOLDERS).map(each => ({ door, ...each }))
      )
    )(
      "reads German's stored $german stage, not the one sent beside the memo, on $door of $what",
      async ({ door, what, german }) => {
        const at = await liveInAll(what, allAt("open"), "staged");
        await by.ok(
          by.save(at.path, "de", { stage: german, status: "published" })
        );
        // The editor sends an open stage, which is refused: the stored one decides the memo.
        await germanWrite(door, what, at, {
          stage: "open",
          memo: "changed",
        });
        const read = door === "a held save" ? heldOf : liveOf;
        expect(await read(at.path, "de", "stage")).toBe(german);
        expect(await read(at.path, "de", "memo")).toBe(expected(german));
      }
    );

    // A held save adds to the held change, so its rules read the held change, not the live
    // document: German's held tier decides, whatever German's live tier is.
    it.each(germanCases(HOLDERS))(
      "reads German's held $german tier, not its live one, on a German held save of $what's note",
      async ({ what, german }) => {
        const { path } = await liveInAll(what, allAt(flip(german)));
        await by.ok(by.save(path, "de", { tier: german }));
        expect(await heldOf(path, "de", "tier")).toBe(german);
        const answer = await editor.save(path, "de", { note: "changed" });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await liveNote(path, "de")).toBe("first");
        expect(await heldNote(path, "de")).toBe(expected(german));
      }
    );

    /** A rewrite of German's note by the editor, judged as the person it is made for. */
    async function rewriteGermanNote(
      what: Holder,
      at: { path: string; id?: string; slug: string }
    ) {
      const version = String((await by.read(at.path, "de"))._rev);
      const asked = {
        field: "note",
        locale: "de",
        expectedVersion: version,
        set: { value: "changed" },
        reason: "Reworded",
        overrideAccess: false,
        user: EDITOR_CONTEXT.user,
      };
      return what === "an entry"
        ? t.nextly.rewriteField({
            collection: at.slug,
            id: at.id as string,
            ...asked,
          } as never)
        : t.nextly.rewriteField({ single: at.slug, ...asked } as never);
    }

    // A rewrite of a field is judged in its own language on each copy's own document: the live
    // copy over the live document, and a held change over itself.
    it.each(germanCases(HOLDERS))(
      "reads German's own stored $german tier on a rewrite of $what's live German note",
      async ({ what, german }) => {
        const at = await liveInAll(what, germanAlone(german));
        const rewrite = rewriteGermanNote(what, at);
        if (german === "open") await rewrite;
        else await expect(rewrite).rejects.toThrow();
        await expectNotes(at.path, german);
      }
    );

    it.each(germanCases(HOLDERS))(
      "reads German's held $german tier on a rewrite of $what's German note that reaches its held change",
      async ({ what, german }) => {
        const at = await liveInAll(what, allAt("open"));
        // The held note first, while German's tier allows it, then the held tier.
        await by.ok(by.save(at.path, "de", { note: "held" }));
        await by.ok(by.save(at.path, "de", { tier: german }));
        const rewrite = rewriteGermanNote(what, at);
        if (german === "open") await rewrite;
        else await expect(rewrite).rejects.toThrow();
        // Refused on the held change, so no copy moves.
        expect(await liveNote(at.path, "de")).toBe(expected(german));
        expect(await heldNote(at.path, "de")).toBe(
          german === "open" ? "changed" : "held"
        );
      }
    );

    // A publish that puts a held change live with values of its own judges those values over the
    // document it publishes: a rule that allows by a sibling lets them through where the sibling
    // allows it.
    it.each(germanCases(HOLDERS))(
      "reads German's stored $german rank on a German publish of $what's held change that sends a badge",
      async ({ what, german }) => {
        const { path } = await liveInAll(what, allAt("open"));
        for (const locale of LOCALES) {
          await by.ok(
            by.save(path, locale, {
              rank: locale === "de" ? german : flip(german),
              status: "published",
            })
          );
        }
        await by.ok(by.save(path, "de", { title: "held de" }));
        const answer = await editor.save(path, "de", {
          badge: "changed",
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await liveOf(path, "de", "title")).toBe("held de");
        expect(await liveOf(path, "de", "badge")).toBe(expected(german));
      }
    );

    // A check that asks the rules ahead of a write reads the document as stored, not as a read
    // hook shows it: here a hook shows each tier as the other.
    it.each(germanCases(HOLDERS))(
      "answers a plugin's check by German's stored $german tier where a read hook shows the other",
      async ({ what, german }) => {
        const { id, slug, path } = await liveInAll(
          what,
          germanAlone(german),
          "shown"
        );
        const write = {
          fields: ["note"],
          data: { note: "changed" },
          status: "published",
          locale: "de",
        };
        const allowed = await mayWriteEntry(
          EDITOR_CONTEXT as never,
          what === "an entry"
            ? { collection: slug, id: id as string, ...write }
            : { single: slug, ...write }
        );
        expect(allowed).toBe(german === "open");
        await editor.ok(
          editor.save(path, "de", { note: "changed", status: "published" })
        );
        await expectNotes(path, german);
      }
    );

    // A rule on a field inside a group reads the row it sits in.
    it.each(germanCases(HOLDERS))(
      "reads the $german kind in the same row on a German publish of $what's group",
      async ({ what, german }) => {
        const { path } = await liveInAll(what, allAt("open"));
        await by.ok(
          by.save(path, "de", {
            box: { kind: german, words: "first" },
            status: "published",
          })
        );
        await editor.ok(
          editor.save(path, "de", {
            box: { kind: german, words: "changed" },
            status: "published",
          })
        );
        expect(await liveOf(path, "de", "box")).toEqual({
          kind: german,
          words: expected(german),
        });
      }
    );

    // A publish that puts a held change live with a group of its own judges the group over the
    // document it publishes: a group rule that allows by a sibling lets it through where the
    // sibling allows it, and the group is not left behind. The rank is every language's here, as
    // a group's structure is shown in every language.
    it.each(HOLDERS.flatMap(what => TIERS.map(rank => ({ what, rank }))))(
      "reads the stored $rank rank on a German publish of $what's held change that sends a group",
      async ({ what, rank }) => {
        const { path } = await liveInAll(what, allAt("open"));
        // The group stored while every rank allows it, then the rank.
        for (const locale of LOCALES) {
          await by.ok(
            by.save(path, locale, {
              rank: "open",
              panel: { caption: "first" },
              status: "published",
            })
          );
          await by.ok(by.save(path, locale, { rank, status: "published" }));
        }
        await by.ok(by.save(path, "de", { title: "held de" }));
        const answer = await editor.save(path, "de", {
          panel: { caption: "changed" },
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await liveOf(path, "de", "title")).toBe("held de");
        expect(await liveOf(path, "de", "panel")).toEqual({
          caption: expected(rank),
        });
      }
    );

    // A field group's shared seal, guarded by the instance's own translated mark: a German save
    // that sends the seal alone is judged over the German instance as stored, both where the
    // instance is saved and where the publish asks which shared values it changes, so the two
    // agree: a seal the save keeps is no change the other languages are asked about.
    // A field group's plain values are kept per language only in the per-language layout; as
    // declared, the mark is one value every language shares.
    const MARKS = [
      { label: "every language's mark fixed", marks: allAt("fixed") },
      { label: "every language's mark open", marks: allAt("open") },
      ...(perLanguageStorage
        ? [
            { label: "German's mark alone fixed", marks: germanAlone("fixed") },
            { label: "German's mark alone open", marks: germanAlone("open") },
          ]
        : []),
    ];
    it.each(HOLDERS.flatMap(what => MARKS.map(each => ({ what, ...each }))))(
      "reads the stored mark on a German publish of $what that sends a field group's seal alone, with $label",
      async ({ what, marks }) => {
        const { path } = await liveInAll(what, allAt("open"));
        // The instance, its seal written while every mark allows it, then each language's mark.
        await by.ok(
          by.save(path, "en", {
            crest: { mark: "open", seal: "first" },
            status: "published",
          })
        );
        const crest = (await by.read(path, "en")).crest as Doc;
        for (const locale of LOCALES) {
          await by.ok(
            by.save(path, locale, {
              crest: { id: crest.id, mark: marks[locale] },
              status: "published",
            })
          );
        }
        const answer = await editor.save(path, "de", {
          crest: { id: crest.id, seal: "changed" },
          status: "published",
        });
        // Every language shows the seal, so every language's rule is asked of a change to it.
        const changes = LOCALES.every(locale => marks[locale] === "open");
        const refusedElsewhere =
          marks.de === "open" &&
          LOCALES.some(locale => marks[locale] === "fixed");
        if (refusedElsewhere) {
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        }
        for (const locale of LOCALES) {
          const shown = (await by.read(path, locale)).crest as Doc;
          expect(shown.mark).toBe(marks[locale]);
          expect(shown.seal).toBe(changes ? "changed" : "first");
        }
      }
    );

    // The batch and transactional doors write the save over the live entry and leave a held
    // change held, so their rules read the live entry, whatever the held change holds; a bulk
    // update publishes the held change with the save, so its rules read the held change. (In the
    // per-language layout a publish of an entry's held change is covered by its own suites.)
    it.each(
      ENTRY_ONLY_DOORS.filter(
        door => !perLanguageStorage || door !== "a bulk update"
      ).flatMap(door => TIERS.map(english => ({ door, english })))
    )(
      "reads the right base for English's $english live tier on $door of an entry that holds a change",
      async ({ door, english }) => {
        const { id, path } = await liveWithEnglishAt("an entry", english);
        // A held change in English with the other tier.
        await by.ok(by.save(path, "en", { tier: flip(english) }));
        const data = {
          label: "changed",
          status: "published",
          _overwrite: true,
        };
        const service = t.getService("collectionService");
        if (door === "a bulk update") {
          const answer = await editor.send(
            "POST",
            `collections/${PAGES}/entries/bulk-update`,
            { ids: [id], data }
          );
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          // Published with the held change: read over it.
          expect(await liveLabel(path)).toBe(expected(flip(english)));
          return;
        }
        if (door === "a batch save") {
          await service.updateMany(
            PAGES,
            [{ id: id as string, data }],
            EDITOR_CONTEXT as never
          );
        } else {
          await service.withTransaction(tx =>
            service.updateEntryInTransaction(
              tx,
              PAGES,
              id as string,
              data,
              EDITOR_CONTEXT as never
            )
          );
        }
        // Written over the live entry, the held change left held: read over the live entry.
        expect(await liveLabel(path)).toBe(expected(english));
        expect(await liveOf(path, "en", "tier")).toBe(english);
      }
    );

    // A rewrite of a shared field is judged in the default language, over its document with its
    // translated values, which is the only language asked while no other is live.
    it.each(cases(HOLDERS))(
      "reads English's stored $english tier on a rewrite of $what's shared label while only English is live",
      async ({ what, english }) => {
        let at: { path: string; id?: string; slug: string };
        if (what === "an entry") {
          const created = await by.ok(
            by.send("POST", `collections/${PAGES}/entries?locale=en`, {
              title: "one en",
              tier: "open",
              label: "first",
              status: "published",
            })
          );
          at = {
            path: `collections/${PAGES}/entries/${String(created.id)}`,
            id: String(created.id),
            slug: PAGES,
          };
        } else {
          const slug = homeSingle(next.home++);
          at = { path: `singles/${slug}`, slug };
          await by.ok(
            by.save(at.path, "en", {
              title: "one en",
              tier: "open",
              label: "first",
              status: "published",
            })
          );
        }
        await by.ok(
          by.save(at.path, "en", { tier: english, status: "published" })
        );
        const version = String((await by.read(at.path, "en"))._rev);
        const asked = {
          field: "label",
          expectedVersion: version,
          set: { value: "changed" },
          reason: "Reworded",
          overrideAccess: false,
          user: EDITOR_CONTEXT.user,
        };
        const rewrite =
          what === "an entry"
            ? t.nextly.rewriteField({
                collection: at.slug,
                id: at.id as string,
                ...asked,
              } as never)
            : t.nextly.rewriteField({ single: at.slug, ...asked } as never);
        if (english === "open") await rewrite;
        else await expect(rewrite).rejects.toThrow();
        expect(await liveLabel(at.path)).toBe(expected(english));
      }
    );

    // A rule on a field inside a group or a repeater row reads the row as the save leaves it: a
    // tier the editor may not change stays as the row holds it, sent or not, and decides the
    // label beside it.
    const ROW_SENDS = ["the stored tier", "the other tier", "no tier"] as const;
    it.each(
      HOLDERS.flatMap(what =>
        (["a group", "a repeater row"] as const).flatMap(container =>
          ROW_SENDS.flatMap(sends =>
            TIERS.map(tier => ({ what, container, sends, tier }))
          )
        )
      )
    )(
      "reads the row's stored $tier tier in $container of $what when the save sends $sends",
      async ({ what, container, sends, tier }) => {
        const { path } = await liveInAll(what, allAt("open"));
        // The row written while its tier allows the label, then its tier.
        for (const rowTier of ["open", tier]) {
          await by.ok(
            by.save(path, "de", {
              ...(container === "a group"
                ? { meta: { tier: rowTier, label: "first" } }
                : { lines: [{ id: "row-a", tier: rowTier, label: "first" }] }),
              status: "published",
            })
          );
        }
        const sentTier =
          sends === "the stored tier"
            ? { tier }
            : sends === "the other tier"
              ? { tier: flip(tier) }
              : {};
        await editor.ok(
          editor.save(path, "de", {
            ...(container === "a group"
              ? { meta: { ...sentTier, label: "changed" } }
              : { lines: [{ id: "row-a", ...sentTier, label: "changed" }] }),
            status: "published",
          })
        );
        const read = await by.read(path, "de");
        const row = (
          container === "a group" ? read.meta : (read.lines as Doc[])[0]
        ) as Doc;
        expect(row.tier).toBe(tier);
        // A tier sent that the row does not hold is refused, and the label beside it is judged on
        // the row as sent first: refused there, it is not taken back (the stricter answer).
        expect(row.label).toBe(
          sends === "the other tier" ? "first" : expected(tier)
        );
      }
    );

    // A field group held inline in a group: its seal reads the instance's mark, which the editor
    // may not change, as the instance holds it.
    it.each(
      HOLDERS.flatMap(what =>
        (["the stored mark", "the other mark"] as const).flatMap(sends =>
          TIERS.map(mark => ({ what, sends, mark }))
        )
      )
    )(
      "reads the stored $mark mark of a field group held inline in $what's group when the save sends $sends",
      async ({ what, sends, mark }) => {
        const { path } = await liveInAll(what, allAt("open"));
        await by.ok(
          by.save(path, "de", {
            holder: { piece: { mark: "open", seal: "first" } },
            status: "published",
          })
        );
        await by.ok(
          by.save(path, "de", {
            holder: { piece: { mark, seal: "first" } },
            status: "published",
          })
        );
        await editor.ok(
          editor.save(path, "de", {
            holder: {
              piece: {
                mark: sends === "the stored mark" ? mark : flip(mark),
                seal: "changed",
              },
            },
            status: "published",
          })
        );
        const inner = ((await by.read(path, "de")).holder as Doc).piece as Doc;
        expect(inner.mark).toBe(mark);
        // A mark sent that the instance does not hold is refused, and the seal is judged on the
        // instance as sent first: refused there, it is not taken back (the stricter answer).
        expect(inner.seal).toBe(
          sends === "the other mark" ? "first" : expected(mark)
        );
      }
    );

    // An instance held inline is read over the stored instance at its own place, in its own
    // group, whatever another group holds under the same field name.
    it.each(HOLDERS.flatMap(what => TIERS.map(mark => ({ what, mark }))))(
      "reads the stored $mark mark of the field group held inline in $what's second group, the first group's the other",
      async ({ what, mark }) => {
        const { path } = await liveInAll(what, allAt("open"));
        await by.ok(
          by.save(path, "de", {
            holder: { piece: { mark: "open", seal: "first" } },
            spare: { piece: { mark: "open", seal: "first" } },
            status: "published",
          })
        );
        await by.ok(
          by.save(path, "de", {
            holder: { piece: { mark: flip(mark), seal: "first" } },
            spare: { piece: { mark, seal: "first" } },
            status: "published",
          })
        );
        await editor.ok(
          editor.save(path, "de", {
            spare: { piece: { seal: "changed" } },
            status: "published",
          })
        );
        const read = await by.read(path, "de");
        const spare = (read.spare as Doc).piece as Doc;
        expect(spare.mark).toBe(mark);
        expect(spare.seal).toBe(expected(mark));
        expect(((read.holder as Doc).piece as Doc).seal).toBe("first");
      }
    );

    // Pins the current order in which inline field-group instances are judged after entry rules;
    // the order changes in a follow-up.
    it.each(HOLDERS.flatMap(what => TIERS.map(mark => ({ what, mark }))))(
      "pins the order in which $what's inline field-group instance is judged after entry rules, its stored mark $mark",
      async ({ what, mark }) => {
        const { path } = await liveInAll(what, allAt("open"));
        await by.ok(
          by.save(path, "de", {
            holder: { piece: { mark: "open", seal: "first" } },
            status: "published",
          })
        );
        await by.ok(
          by.save(path, "de", {
            holder: { piece: { mark, seal: "first" } },
            status: "published",
          })
        );
        await editor.ok(
          editor.save(path, "de", {
            holder: { piece: { mark, seal: "changed" } },
            tag: "changed",
            status: "published",
          })
        );
        const read = await by.read(path, "de");
        expect(((read.holder as Doc).piece as Doc).seal).toBe(expected(mark));
        expect(read.tag).toBe("changed");
      }
    );

    // A rule at the top reads a group's row as the save leaves it: a label refused in the row
    // stays as the row holds it, so a token allowed only by the changed label is refused with it.
    it.each(HOLDERS.flatMap(what => TIERS.map(tier => ({ what, tier }))))(
      "judges a token on German's meta row whose stored $tier tier decides its label, in $what",
      async ({ what, tier }) => {
        const { path } = await liveInAll(what, allAt("open"));
        // Each language's row written while its tier allows the label, then German's tier set to
        // `tier` and the other languages' to the other one.
        for (const locale of LOCALES) {
          for (const rowTier of ["open", locale === "de" ? tier : flip(tier)]) {
            await by.ok(
              by.save(path, locale, {
                meta: { tier: rowTier, label: "first" },
                status: "published",
              })
            );
          }
        }
        await editor.ok(
          editor.save(path, "de", {
            meta: { label: "changed" },
            token: "changed",
            status: "published",
          })
        );
        const german = await by.read(path, "de");
        expect((german.meta as Doc).label).toBe(expected(tier));
        expect(german.token ?? null).toBe(tier === "open" ? "changed" : null);
        for (const locale of ["en", "fr"] as const) {
          const read = await by.read(path, locale);
          expect((read.meta as Doc).label).toBe("first");
          expect(read.token ?? null).toBeNull();
        }
      }
    );

    // A rewrite of a held copy reads it as a held save in its language does: the live document
    // with every part of the held change laid over it, the shared part included.
    it.each(HOLDERS.flatMap(what => TIERS.map(held => ({ what, held }))))(
      "reads the held $held lock on a rewrite of $what's held German remark, the live lock fixed",
      async ({ what, held }) => {
        const at = await liveInAll(what, allAt("open"));
        // The remark live and held in German while no lock refuses it, then the lock live as
        // "fixed" and held in German as `held`: in the shared part where each language keeps its
        // own part, in German's held change where it keeps the whole document.
        await by.ok(
          by.save(at.path, "de", { remark: "first", status: "published" })
        );
        await by.ok(by.save(at.path, "de", { remark: "held" }));
        await by.ok(
          by.save(at.path, "en", { lock: "fixed", status: "published" })
        );
        await by.ok(by.save(at.path, "de", { lock: held }));
        const asked = {
          field: "remark",
          locale: "de",
          expectedVersion: String((await by.read(at.path, "de"))._rev),
          // The held copy alone: the live remark stays as it is.
          set: {
            from: (current: unknown, copy: { form: string }) =>
              copy.form === "draft" ? "changed" : current,
          },
          reason: "Reworded",
          overrideAccess: false,
          user: EDITOR_CONTEXT.user,
        };
        const rewrite =
          what === "an entry"
            ? t.nextly.rewriteField({
                collection: at.slug,
                id: at.id as string,
                ...asked,
              } as never)
            : t.nextly.rewriteField({ single: at.slug, ...asked } as never);
        if (held === "open") await rewrite;
        else await expect(rewrite).rejects.toThrow();
        expect(await liveOf(at.path, "de", "remark")).toBe("first");
        expect(await heldOf(at.path, "de", "remark")).toBe(
          held === "open" ? "changed" : "held"
        );
      }
    );
  });
});
