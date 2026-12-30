/**
 * An instance held in a container keeps the values its writer may not read where the save sends
 * the same instance back, and one of another kind holds what its writer sends. The field groups
 * here declare read rules alone.
 *
 * Told by the kinds the field offers: where it offers the stored instance's kind, and where it no
 * longer does. An instance of a kind the field no longer offers, sent back, stays stored for when
 * the kind is offered again. A row of a plain repeater is the row its id names. In a container of
 * the document and in one of an instance stored in its own table, on entries and Singles, in both
 * storage layouts.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import {
  describeEachDialectAndStorage,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "knd-maker";
const WRITER = "knd-writer";
const HOLDERS = ["an entry", "a Single"] as const;

/** The writer reads no `note` that carries this rule. */
const unreadByWriter = {
  read: ({ user }: { user?: { id?: string } | null }) => user?.id !== WRITER,
};

/** A plain group holding a card inline. */
const box = () =>
  group({
    name: "box",
    fields: [fieldGroup({ name: "card", component: "knd_card" })],
  });

/** The field groups, `poly` and `polys` offering the kinds given. */
const fieldGroupsOffering = (kinds: string[]) => [
  defineFieldGroup({
    slug: "knd_quote",
    fields: [
      text({ name: "words" }),
      text({ name: "note", access: unreadByWriter }),
    ],
  }),
  defineFieldGroup({
    slug: "knd_plain",
    fields: [text({ name: "words" }), text({ name: "note" })],
  }),
  defineFieldGroup({
    slug: "knd_card",
    fields: [
      text({ name: "words" }),
      fieldGroup({ name: "poly", components: kinds }),
      fieldGroup({ name: "polys", components: kinds, repeatable: true }),
    ],
  }),
  // Stored in its own table where a document holds it directly, holding a card inline.
  defineFieldGroup({
    slug: "knd_lead",
    fields: [text({ name: "words" }), box()],
  }),
];

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    box(),
    fieldGroup({ name: "lead", component: "knd_lead" }),
    repeater({
      name: "lines",
      fields: [
        text({ name: "words" }),
        text({ name: "note", access: unreadByWriter }),
      ],
    }),
  ],
};

const singleOf = (n: number) => `knd_home_${String(n)}`;
/** A site with one Single for each of `singles` cases. */
const siteWith = (kinds: string[], singles: number) => ({
  localization: { locales: ["en", "de"], defaultLocale: "en" },
  fieldGroups: fieldGroupsOffering(kinds),
  collections: [defineCollection({ slug: "knd_pages", ...shape })],
  singles: Array.from({ length: singles }, (_, n) =>
    defineSingle({ slug: singleOf(n), ...shape })
  ),
});

const quote = { _componentType: "knd_quote", words: "q", note: "kept" };
const PLACES = [
  "in a container of the document",
  "in a container of an instance stored in its own table",
] as const;
/** How the card holds the instance: the field, whether in a list, and the id it is stored under. */
const FORMS = [
  { form: "by itself", field: "poly", list: false, id: "a1" },
  { form: "in a list of one", field: "poly", list: true, id: "a1" },
  { form: "by itself without an id", field: "poly", list: false },
  { form: "in a list of one without an id", field: "poly", list: true },
  { form: "in a list of instances", field: "polys", list: true, id: "a1" },
] as const;
interface Case {
  holder: (typeof HOLDERS)[number];
  place: (typeof PLACES)[number];
  form: string;
  field: "poly" | "polys";
  list: boolean;
  id?: string;
  n: number;
}
const CASES: Case[] = HOLDERS.flatMap(holder =>
  PLACES.flatMap(place => FORMS.map(form => ({ holder, place, ...form })))
).map((each, n) => ({ ...each, n }));

/** The content holding `instance` where the case puts it. */
function holding({ place, field, list, id }: Case, instance: Doc): Doc {
  const one = { ...instance, ...(id === undefined ? {} : { id }) };
  const card = { words: "card", [field]: list ? [one] : one };
  return place === "in a container of the document"
    ? { box: { card } }
    : { lead: { words: "lead", box: { card } } };
}
/** The instance where the case puts it, as `doc` holds it. */
function instanceIn({ place, field }: Case, doc: Doc): Doc | undefined {
  const holder =
    place === "in a container of the document" ? doc : one(doc.lead);
  return one(one((holder?.box as Doc | undefined)?.card)?.[field]);
}
const lines = [{ id: "l1", words: "l", note: "kept" }];

/** The document each case starts from, written by whoever may read all of it. */
async function made(t: TestNextly, each: Case): Promise<string> {
  const maker = await documentRequests(t, MAKER);
  const start = {
    title: "one",
    status: "published",
    ...holding(each, quote),
    lines,
  };
  if (each.holder === "a Single") {
    await maker.ok(maker.save(`singles/${singleOf(each.n)}`, "en", start));
    return `singles/${singleOf(each.n)}`;
  }
  const { id } = await maker.ok(
    maker.send("POST", "collections/knd_pages/entries?locale=en", start)
  );
  return `collections/knd_pages/entries/${String(id)}`;
}

/** What the writer sends of the kind whose fields everyone reads. */
const plain = { _componentType: "knd_plain", words: "x" };
/** The instance is what its writer sent, and holds no value they did not send. */
function expectAsSent(instance: Doc | undefined): void {
  expect(instance).toMatchObject(plain);
  expect(instance?.note ?? null).toBeNull();
}

describeEachDialectAndStorage(
  "an instance of a kind its field offers",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        ...siteWith(["knd_quote", "knd_plain"], CASES.length),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it.each(CASES)(
      "keeps a value its writer does not read, then holds what they send of another kind: $form $place of $holder",
      async each => {
        const maker = await documentRequests(t, MAKER);
        const writer = await documentRequests(t, WRITER);
        const path = await made(t, each);
        // POPULATION CONTROL: the stored instance holds a value its writer does not read.
        expect(instanceIn(each, await maker.read(path, "en"))).toMatchObject(
          quote
        );
        const read = await writer.read(path, "en");
        expect(instanceIn(each, read)).not.toHaveProperty("note");

        // The same instance, sent back with other words, and a plain repeater's row beside it.
        await writer.ok(
          writer.save(path, "en", {
            status: "published",
            ...holding(each, { _componentType: "knd_quote", words: "y" }),
            lines: [{ id: "l1", words: "y" }],
          })
        );
        const kept = await maker.read(path, "en");
        expect(kept.lines).toMatchObject([{ words: "y", note: "kept" }]);
        expect(instanceIn(each, kept)).toMatchObject({ ...quote, words: "y" });

        await writer.ok(
          writer.save(path, "en", {
            status: "published",
            ...holding(each, plain),
          })
        );
        for (const reader of [maker, writer]) {
          expectAsSent(instanceIn(each, await reader.read(path, "en")));
        }
      }
    );
  }
);

// The site's list of kinds can shrink under stored content. One database booted three times, with
// the kind offered, no longer offered and offered again, which no dialect changes: SQLite alone.
describe.each(STORAGE_MODES)(
  "an instance of a kind its field no longer offers, $name",
  ({ perLanguageStorage }) => {
    /** What the writer sends while the kind is not offered. */
    const SENT = {
      "another kind": (each: Case) => holding(each, plain),
      "the document as it was read": (_each: Case, read: Doc) => ({
        box: read.box,
        lead: one(read.lead) ?? null,
      }),
      "the instance as it was read before": (each: Case) =>
        holding(each, { _componentType: "knd_quote", words: "q" }),
    };
    type Sent = keyof typeof SENT;
    const cases = (Object.keys(SENT) as Sent[])
      .flatMap(sent => CASES.map(each => ({ ...each, sent })))
      .map((each, n) => ({ ...each, n }));
    /** Each case's answer, and its document while the kind is not offered and once it is again. */
    const seen: {
      status: number;
      answer: string;
      without: Doc[];
      again: Doc[];
    }[] = [];
    let dir: string;
    let t: TestNextly | undefined;

    async function boot(kinds: string[]): Promise<TestNextly> {
      await t?.destroy();
      t = await createTestNextly({
        adapter: await createAdapter({
          type: "sqlite",
          url: `file:${join(dir, "site.db")}`,
        }),
        perLanguageStorage,
        ...siteWith(kinds, cases.length),
      });
      return t;
    }

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-kinds-offered-"));
      const first = await boot(["knd_quote", "knd_plain"]);
      for (const person of [MAKER, WRITER]) await superAdminUser(first, person);
      const paths: string[] = [];
      for (const each of cases) paths.push(await made(first, each));
      const second = await boot(["knd_plain"]);
      const readers = [
        await documentRequests(second, MAKER),
        await documentRequests(second, WRITER),
      ];
      const writer = readers[1];
      for (const each of cases) {
        const path = paths[each.n];
        const { status, json } = await writer.save(path, "en", {
          status: "published",
          ...SENT[each.sent](each, await writer.read(path, "en")),
        });
        const without: Doc[] = [];
        for (const reader of readers) {
          without.push(await reader.read(path, "en"));
        }
        seen[each.n] = {
          status,
          answer: JSON.stringify(json),
          without,
          again: [],
        };
      }
      const third = await boot(["knd_quote", "knd_plain"]);
      for (const person of [MAKER, WRITER]) {
        const reader = await documentRequests(third, person);
        for (const { n } of cases) {
          seen[n].again.push(await reader.read(paths[n], "en"));
        }
      }
    }, 240_000);

    afterAll(async () => {
      await t?.destroy();
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it.each(cases.filter(each => each.sent === "another kind"))(
      "is replaced by what its writer sends: $form $place of $holder",
      each => {
        const { status, answer, without, again } = seen[each.n];
        expect(status, answer).toBeLessThan(300);
        for (const doc of [...without, ...again]) {
          expectAsSent(instanceIn(each, doc));
        }
      }
    );

    // A read gives nothing an instance of such a kind holds, its id included, so a list sent back
    // as it was read names no row: only an instance held by itself is told so.
    const staying = cases.filter(
      each =>
        each.sent !== "another kind" &&
        !(each.sent === "the document as it was read" && each.list)
    );
    it.each(staying)(
      "stays stored when its writer sends $sent: $form $place of $holder",
      each => {
        const { status, answer, again } = seen[each.n];
        expect(
          instanceIn(each, again[0]),
          `${String(status)} ${answer}`
        ).toMatchObject(quote);
      }
    );
  }
);
