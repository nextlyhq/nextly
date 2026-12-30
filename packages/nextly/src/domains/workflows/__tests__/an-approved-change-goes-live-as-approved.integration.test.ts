/**
 * An approved change is published as it was approved, with the values its field groups hold.
 *
 * What a reviewer is shown holds each value as it was sent. What the publish records holds each as
 * the database keeps it: a field group's row with its table's timestamps and an id, a decimal as
 * text, a date as its instant, a link as the id of its entry. Nobody changed any of these, so the
 * publish goes through; a value somebody changed after the approval is refused, and the live page
 * stays as it was. Each value is therefore tested twice: published as approved, and changed after
 * the approval, sent with the publish and saved before it. What is live is read back every time.
 *
 * Every document here is published in a later second than it was approved in (`nextSecond`): within
 * one, a field group's row is written with the timestamps it was approved with.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  checkbox,
  date,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  relationship,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  documentRequests,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";
import { reviewWorkflow } from "../preset";

import { submitAndApprove } from "./helpers/submit-and-approve";

vi.hoisted(() => {
  process.env.NEXTLY_SECRET ??=
    "test-secret-must-be-at-least-32-characters-long!!";
});
perLanguageStorageSuite();

const KINDS = [
  "entry",
  "Single",
  "translated entry",
  "translated Single",
] as const;
type Kind = (typeof KINDS)[number];

const isSingle = (kind: Kind) => kind.endsWith("Single");
const isTranslated = (kind: Kind) => kind.startsWith("translated");

/**
 * Moves the clock past the second it stands in. A row's timestamps are kept to the second on some
 * databases, so a publish in the second of its approval writes the same ones.
 */
const nextSecond = () => vi.setSystemTime(Date.now() + 2000);

/** The rows of a field group list, the last one with `more`. */
const withLast = (rows: unknown, more: Doc): Doc[] => {
  const all = rows as Doc[];
  return [...all.slice(0, -1), { ...all.at(-1), ...more }];
};
const groupOf = (value: unknown) => value as Doc;

/** The entries links are made to. */
interface Linked {
  one: Doc;
  other: Doc;
}

/** One value a page holds: how it is changed, changed again after its approval, and read. */
interface Value {
  live: (linked: Linked) => Doc;
  change: (page: Doc, linked: Linked) => Doc;
  after: (page: Doc, linked: Linked) => Doc;
  /** What readers see of it. */
  seen: (page: Doc) => unknown;
  /** What they see once the change is live. */
  approved: (linked: Linked) => unknown;
}

const card = (words: string): Doc => ({
  words,
  price: 5.5,
  day: "2026-01-05T00:00:00.000Z",
  shown: true,
  lines: [{ id: `line-${words}`, text: words }],
});
const linkIn = (page: Doc) => groupOf(page.linked);

const VALUES: Record<string, Value> = {
  "a text": {
    live: () => ({ card: card("live") }),
    change: page => ({ card: { ...groupOf(page.card), words: "new" } }),
    after: page => ({ card: { ...groupOf(page.card), words: "unseen" } }),
    seen: page => groupOf(page.card).words,
    approved: () => "new",
  },
  "a decimal": {
    live: () => ({ card: card("live") }),
    change: page => ({ card: { ...groupOf(page.card), price: 7.25 } }),
    after: page => ({ card: { ...groupOf(page.card), price: 7.250001 } }),
    seen: page => Number(groupOf(page.card).price),
    approved: () => 7.25,
  },
  // SQLite keeps it as "0.0009859999999999999".
  "a decimal a database spells its own way": {
    live: () => ({ card: card("live") }),
    change: page => ({ card: { ...groupOf(page.card), price: 0.000986 } }),
    after: page => ({ card: { ...groupOf(page.card), price: 0.000987 } }),
    seen: page => Number(groupOf(page.card).price),
    approved: () => 0.000986,
  },
  "a new row": {
    live: () => ({ cards: [card("live")] }),
    change: page => ({ cards: [...(page.cards as Doc[]), card("new")] }),
    after: page => ({ cards: withLast(page.cards, { words: "unseen" }) }),
    seen: page => (page.cards as Doc[]).map(row => row.words),
    approved: () => ["live", "new"],
  },
  "a new row in a field group's own list": {
    live: () => ({ tree: { words: "live", cards: [card("live")] } }),
    change: page => {
      const tree = groupOf(page.tree);
      return {
        tree: { ...tree, cards: [...(tree.cards as Doc[]), card("new")] },
      };
    },
    after: page => {
      const tree = groupOf(page.tree);
      return {
        tree: { ...tree, cards: withLast(tree.cards, { words: "unseen" }) },
      };
    },
    seen: page => (groupOf(page.tree).cards as Doc[]).map(row => row.words),
    approved: () => ["live", "new"],
  },
  "a new row that leaves values out": {
    live: () => ({ cards: [card("live")] }),
    change: page => ({ cards: [...(page.cards as Doc[]), { words: "new" }] }),
    after: page => ({ cards: withLast(page.cards, { price: 3 }) }),
    seen: page =>
      (page.cards as Doc[]).map(row => [row.words, row.price === null]),
    approved: () => [
      ["live", false],
      ["new", true],
    ],
  },
  "a new row's default": {
    live: () => ({ made: [{ words: "live", kind: "chosen" }] }),
    change: page => ({ made: [...(page.made as Doc[]), { words: "new" }] }),
    after: page => ({ made: withLast(page.made, { kind: "unseen" }) }),
    seen: page => (page.made as Doc[]).map(row => row.kind),
    approved: () => ["chosen", "usual"],
  },
  "a new line in a field group": {
    live: () => ({ card: card("live") }),
    change: page => {
      const held = groupOf(page.card);
      return {
        card: { ...held, lines: [...(held.lines as Doc[]), { text: "new" }] },
      };
    },
    after: page => {
      const held = groupOf(page.card);
      return {
        card: { ...held, lines: withLast(held.lines, { text: "unseen" }) },
      };
    },
    seen: page => (groupOf(page.card).lines as Doc[]).map(line => line.text),
    approved: () => ["live", "new"],
  },
  "a date sent as a day": {
    live: () => ({ card: card("live") }),
    change: page => ({ card: { ...groupOf(page.card), day: "2026-02-03" } }),
    after: page => ({ card: { ...groupOf(page.card), day: "2026-02-04" } }),
    seen: page => new Date(String(groupOf(page.card).day)).toISOString(),
    approved: () => "2026-02-03T00:00:00.000Z",
  },
  "a yes or no": {
    live: () => ({ card: { ...card("live"), shown: false } }),
    change: page => ({ card: { ...groupOf(page.card), shown: true } }),
    after: page => ({ card: { ...groupOf(page.card), shown: false } }),
    seen: page => Boolean(groupOf(page.card).shown),
    approved: () => true,
  },
  "a link sent with its entry": {
    live: () => ({
      linked: { words: "live", page: null, pages: [], either: null },
    }),
    change: (page, { one }) => ({
      linked: { ...linkIn(page), page: one, pages: [one] },
    }),
    after: (page, { other }) => ({ linked: { ...linkIn(page), page: other } }),
    seen: page => [linkIn(page).page, linkIn(page).pages],
    approved: ({ one }) => [one.id, [one.id]],
  },
  "a link that may name several collections": {
    live: () => ({
      linked: { words: "live", page: null, pages: [], either: null },
    }),
    change: (page, { one }) => ({
      linked: { ...linkIn(page), either: { relationTo: "topics", value: one } },
    }),
    after: (page, { other }) => ({
      linked: {
        ...linkIn(page),
        either: { relationTo: "topics", value: other.id },
      },
    }),
    seen: page => linkIn(page).either,
    approved: ({ one }) => ({ relationTo: "topics", value: one.id }),
  },
  "the stored words of an entry linked inside a group": {
    live: () => ({
      box: { held: { words: "live", page: null, pages: [], either: null } },
    }),
    change: (page, { one }) => ({
      box: { held: { ...groupOf(groupOf(page.box).held), page: one } },
    }),
    after: (page, { one }) => ({
      box: {
        held: {
          ...groupOf(groupOf(page.box).held),
          page: { ...one, title: "unseen" },
        },
      },
    }),
    seen: page => (groupOf(groupOf(page.box).held).page as Doc | null)?.title,
    approved: ({ one }) => one.title,
  },
};

/**
 * A date as a script sends it, and what each database keeps of it: PostgreSQL its milliseconds,
 * SQLite the second it stands in, MySQL the nearest one.
 */
const DATES: { sent: string; kept: Record<TestDialect, string> }[] = [
  ["2026-01-07T04:05:06.200Z", "2026-01-07T04:05:06Z", "2026-01-07T04:05:06Z"],
  ["2026-01-07T04:05:06.499Z", "2026-01-07T04:05:06Z", "2026-01-07T04:05:06Z"],
  ["2026-01-07T04:05:06.500Z", "2026-01-07T04:05:06Z", "2026-01-07T04:05:07Z"],
  ["2026-01-07T04:05:06.789Z", "2026-01-07T04:05:06Z", "2026-01-07T04:05:07Z"],
  ["2026-01-07T23:59:59.789Z", "2026-01-07T23:59:59Z", "2026-01-08T00:00:00Z"],
].map(([sent = "", sqlite = "", mysql = ""]) => ({
  sent,
  kept: { postgresql: sent, sqlite, mysql },
}));
/** Where a page holds the date: on its own row, or on a field group's. */
const PLACES = {
  "on the page": {
    hold: (_page: Doc, day: string): Doc => ({ at: day }),
    seen: (page: Doc) => page.at,
  },
  "in a field group": {
    hold: (page: Doc, day: string): Doc => ({
      card: { ...groupOf(page.card), day },
    }),
    seen: (page: Doc) => groupOf(page.card).day,
  },
};
const LIVE_DAY = "2026-01-05T00:00:00.000Z";
const later = (day: string) =>
  new Date(new Date(day).getTime() + 1000).toISOString();

/** Asked of a translated document too, whose approval covers its language and what they share. */
const ALSO_TRANSLATED = [
  "a text",
  "a decimal",
  "a new row in a field group's own list",
  "a link sent with its entry",
];
const valuesOf = (kind: Kind) =>
  isTranslated(kind) ? ALSO_TRANSLATED : Object.keys(VALUES);

describeEachDialect("an approved change", dialect => {
  let t: TestNextly;
  let api: Awaited<ReturnType<typeof documentRequests>>;
  let linked: Linked;

  beforeEach(async () => {
    // The clock alone: the site's own timers run as they do.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.now(),
      shouldAdvanceTime: true,
    });
    const inCard = [
      text({ name: "words" }),
      number({ name: "price", dbType: "decimal", precision: 12, scale: 6 }),
      date({ name: "day" }),
      checkbox({ name: "shown" }),
      repeater({ name: "lines", fields: [text({ name: "text" })] }),
    ];
    const kept = {
      status: true,
      versions: { drafts: true },
      workflow: reviewWorkflow(),
      fields: [
        text({ name: "title" }),
        date({ name: "at" }),
        fieldGroup({ name: "card", component: "card" }),
        fieldGroup({ name: "cards", component: "card", repeatable: true }),
        fieldGroup({ name: "tree", component: "tree" }),
        fieldGroup({ name: "made", component: "made", repeatable: true }),
        fieldGroup({ name: "linked", component: "linked" }),
        group({
          name: "box",
          fields: [fieldGroup({ name: "held", component: "linked" })],
        }),
      ],
    };
    // Every version is kept, however many a language is saved in.
    const whole = {
      ...kept,
      versions: { drafts: true, maxPerDoc: false as const },
    };
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
      fieldGroups: [
        defineFieldGroup({ slug: "card", fields: inCard }),
        defineFieldGroup({
          slug: "tree",
          fields: [
            text({ name: "words" }),
            fieldGroup({ name: "cards", component: "card", repeatable: true }),
          ],
        }),
        defineFieldGroup({
          slug: "made",
          fields: [
            text({ name: "words" }),
            text({ name: "kind", defaultValue: "usual" }),
          ],
        }),
        defineFieldGroup({
          slug: "linked",
          fields: [
            text({ name: "words" }),
            relationship({ name: "page", relationTo: "topics" }),
            relationship({
              name: "pages",
              relationTo: "topics",
              hasMany: true,
            }),
            relationship({ name: "either", relationTo: ["topics", "notes"] }),
          ],
        }),
      ],
      collections: [
        defineCollection({ slug: "topics", fields: [text({ name: "title" })] }),
        defineCollection({ slug: "notes", fields: [text({ name: "title" })] }),
        defineCollection({ slug: "pages", ...kept }),
        defineCollection({ slug: "posts", localized: true, ...whole }),
      ],
      singles: [
        defineSingle({ slug: "home", ...kept }),
        defineSingle({ slug: "about", localized: true, ...whole }),
      ],
    });
    api = await documentRequests(t, await superAdminUser(t, "editor"));
    const topic = (title: string) =>
      api.ok(
        api.send("POST", "collections/topics/entries", { title, slug: title })
      );
    linked = { one: await topic("one"), other: await topic("other") };
  });

  afterEach(async () => {
    await t.destroy();
    vi.useRealTimers();
  });

  /**
   * A live document of `kind` with `value`'s change saved over it and approved. With `inSpanish`
   * it is live in Spanish too, with texts of its own. With `noVersions` none is kept of it when the
   * change begins, as of a document written before its type kept versions. `before` runs between the
   * change and its approval.
   */
  async function approved(
    kind: Kind,
    value: Value,
    {
      inSpanish = false,
      noVersions = false,
      before,
    }: {
      inSpanish?: boolean;
      noVersions?: boolean;
      before?: (saveInSpanish: (body: Doc) => Promise<Doc>) => Promise<void>;
    } = {}
  ) {
    const scopeSlug = isSingle(kind)
      ? isTranslated(kind)
        ? "about"
        : "home"
      : isTranslated(kind)
        ? "posts"
        : "pages";
    const within = isTranslated(kind)
      ? "?locale=en&fallback-locale=none&"
      : "?";
    const first = {
      title: "live",
      ...value.live(linked),
      status: "published",
      _overwrite: true,
      _withoutReview: { reason: "The page as it stands" },
    };
    let path = `singles/${scopeSlug}`;
    const language = isTranslated(kind) ? { locale: "en" } : {};
    if (isSingle(kind)) {
      await t.nextly.updateSingle({
        slug: scopeSlug,
        ...language,
        data: first,
      } as never);
    } else {
      const { item } = await t.nextly.create({
        collection: scopeSlug,
        ...language,
        data: { ...first, slug: "page" },
      } as never);
      path = `collections/${scopeSlug}/entries/${String((item as Doc).id)}`;
    }
    if (inSpanish) {
      const spanish = {
        title: "en vivo",
        card: { words: "en vivo" },
        status: "published",
        _overwrite: true,
        _withoutReview: { reason: "The page as it stands" },
      };
      await (isSingle(kind)
        ? t.nextly.updateSingle({
            slug: scopeSlug,
            locale: "es",
            data: spanish,
          } as never)
        : t.nextly.update({
            collection: scopeSlug,
            id: path.split("/").at(-1),
            locale: "es",
            data: spanish,
          } as never));
    }
    if (noVersions) {
      for (const table of ["nextly_version_pins", "nextly_versions"]) {
        await t.adapter.delete(table, {
          and: [{ column: "scopeSlug", op: "=", value: scopeSlug }],
        });
      }
    }
    const read = (draft: boolean) =>
      api.ok(
        api.send(
          "GET",
          `${path}${within}status=all&depth=0&draft=${String(draft)}`
        )
      );
    const patch = (body: Doc) =>
      api.send("PATCH", `${path}${within}`, { ...body, _overwrite: true });

    const live = await read(false);
    await api.ok(patch({ title: "new", ...value.change(live, linked) }));
    const saveInSpanish = (body: Doc) => api.ok(api.save(path, "es", body));
    await before?.(saveInSpanish);
    const document = {
      scopeKind: isSingle(kind) ? "single" : "collection",
      scopeSlug,
      entryId: String(live.id),
    } as const;
    const parts = isTranslated(kind) ? [null, "en"] : [null];
    await submitAndApprove(t, document, parts);
    nextSecond();
    return { live, read, patch, saveInSpanish };
  }

  describe.each(KINDS)("of a %s", kind => {
    it.each(valuesOf(kind))("is published: %s", async name => {
      const value = VALUES[name]!;
      const page = await approved(kind, value);

      const answer = await page.patch({ status: "published" });

      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      const live = await page.read(false);
      expect(live.title).toBe("new");
      expect(value.seen(live)).toEqual(value.approved(linked));
    });

    it.each(valuesOf(kind))(
      "is refused once it was changed after the approval: %s",
      async name => {
        const value = VALUES[name]!;
        const page = await approved(kind, value);
        const change = value.after(await page.read(true), linked);

        const together = await page.patch({ ...change, status: "published" });
        const afterTogether = await page.read(false);
        await api.ok(page.patch(change));
        const alone = await page.patch({ status: "published" });

        expect(together.status).toBe(400);
        expect(JSON.stringify(together.json)).toContain(
          "changed since it was approved. Save the change"
        );
        expect(alone.status).toBe(400);
        expect(JSON.stringify(alone.json)).toContain("NOT_APPROVED");
        for (const live of [afterTogether, await page.read(false)]) {
          expect(live.title).toBe("live");
          expect(value.seen(live)).toEqual(value.seen(page.live));
        }
      }
    );
  });

  describe.each(["entry", "Single"] as const)("of a %s", kind => {
    describe.each(Object.entries(PLACES))(
      "with a date %s",
      (_place, { hold, seen }) => {
        const dated = (sent: string): Value => ({
          live: () => ({ at: LIVE_DAY, card: card("live") }),
          change: page => hold(page, sent),
          after: page => hold(page, later(sent)),
          seen: page => new Date(String(seen(page))).getTime(),
          approved: () => sent,
        });

        it.each(DATES)("is published: $sent", async ({ sent, kept }) => {
          const value = dated(sent);
          const page = await approved(kind, value);

          const answer = await page.patch({ status: "published" });

          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          const live = await page.read(false);
          expect(live.title).toBe("new");
          expect(value.seen(live)).toBe(new Date(kept[dialect]).getTime());
        });

        it.each(DATES)(
          "is refused once it was moved by a second after the approval: $sent",
          async ({ sent }) => {
            const value = dated(sent);
            const page = await approved(kind, value);
            const moved = value.after(await page.read(true), linked);

            const together = await page.patch({
              ...moved,
              status: "published",
            });
            await api.ok(page.patch(moved));
            const alone = await page.patch({ status: "published" });

            expect(together.status).toBe(400);
            expect(alone.status).toBe(400);
            const live = await page.read(false);
            expect(live.title).toBe("live");
            expect(value.seen(live)).toBe(new Date(LIVE_DAY).getTime());
          }
        );
      }
    );
  });

  // The save that begins a change over such a document records it as it is live first, a version
  // the approval must neither name nor be compared with.
  describe.each(KINDS)("of a %s no version was kept of", kind => {
    it("is published", async () => {
      const value = VALUES["a decimal"]!;
      const page = await approved(kind, value, { noVersions: true });

      const answer = await page.patch({ status: "published" });

      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      const live = await page.read(false);
      expect(live.title).toBe("new");
      expect(value.seen(live)).toEqual(value.approved(linked));
    });

    it("is refused once it was changed after the approval", async () => {
      const value = VALUES["a decimal"]!;
      const page = await approved(kind, value, { noVersions: true });

      await api.ok(page.patch(value.after(await page.read(true), linked)));
      const answer = await page.patch({ status: "published" });

      expect(answer.status).toBe(400);
      const live = await page.read(false);
      expect(live.title).toBe("live");
      expect(value.seen(live)).toEqual(value.seen(page.live));
    });
  });

  // Spanish is live with texts of its own, and its first change begins after English was approved.
  // A page is answered alike whether its versions were kept or not.
  describe.each(KINDS.filter(isTranslated))(
    "of a %s live in Spanish too",
    kind => {
      describe.each([
        ["kept", false],
        ["not kept", true],
      ])("its versions %s", (_kept, noVersions) => {
        const page = () =>
          approved(kind, VALUES["a decimal"]!, { inSpanish: true, noVersions });

        it("is published", async () => {
          const { patch, read } = await page();

          const answer = await patch({ status: "published" });

          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          expect((await read(false)).title).toBe("new");
        });

        it("is refused once Spanish began a change after the approval", async () => {
          const { patch, read, saveInSpanish } = await page();

          await saveInSpanish({ title: "nuevo" });
          const answer = await patch({ status: "published" });

          expect(answer.status).toBe(400);
          expect((await read(false)).title).toBe("live");
        });

        it("is published once Spanish saved what is live after the approval", async () => {
          const { patch, read, saveInSpanish } = await page();

          await saveInSpanish({ title: "en vivo" });
          const answer = await patch({ status: "published" });

          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          expect((await read(false)).title).toBe("new");
        });
      });
    }
  );

  // English is approved with the date Spanish saved last, many versions after its own.
  describe.each(KINDS.filter(isTranslated))(
    "of a %s saved in Spanish many times before its approval",
    kind => {
      const sent = "2026-03-07T04:05:06.200Z";
      const inTitleAlone: Value = {
        live: () => ({}),
        change: () => ({}),
        after: () => ({ title: "unseen" }),
        seen: page => page.at,
        approved: () => sent,
      };
      const page = () =>
        approved(kind, inTitleAlone, {
          before: async saveInSpanish => {
            for (let count = 1; count <= 60; count += 1) {
              await saveInSpanish({ title: `nuevo ${count}` });
            }
            await saveInSpanish({ at: sent });
          },
        });

      it("is published", async () => {
        const { patch, read } = await page();

        const answer = await patch({ status: "published" });

        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const live = await read(false);
        expect(live.title).toBe("new");
        expect(String(live.at)).toMatch(/^2026-03-07T04:05:06/);
      }, 120_000);

      it("is refused once the date was changed after the approval", async () => {
        const { patch, read, saveInSpanish } = await page();

        await saveInSpanish({ at: later(sent) });
        const answer = await patch({ status: "published" });

        expect(answer.status).toBe(400);
        const live = await read(false);
        expect([live.title, live.at]).toEqual(["live", null]);
      }, 120_000);
    }
  );

  it("shows a new row's default to the reviewer, and keeps a value emptied on purpose", async () => {
    const page = await approved("entry", {
      ...VALUES["a new row's default"]!,
      change: live => ({
        made: [
          ...(live.made as Doc[]),
          { words: "new" },
          { words: "emptied", kind: null },
        ],
      }),
    });

    const waiting = (await page.read(true)).made as Doc[];

    expect(waiting.map(row => row.kind)).toEqual(["chosen", "usual", null]);
  });
});
