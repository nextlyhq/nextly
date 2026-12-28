/**
 * A key no field declares, sent inside a group or inside a repeater's row, changes nothing of how
 * the rows of a list are told apart, though it is the key a field group's instance names its kind
 * by: only where a field holds field groups does it name one. Sent beside a document's own fields,
 * it is refused, and nothing is saved. A group held with one shows every language its own text.
 *
 * By request and through the Direct API, on entries and Singles.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, type Doc } from "./helpers/document-requests";

// The layout every installation runs.
perLanguageStorageSuite();

const MAKER = "knf-maker";
const WRITER = "knf-writer";
const notWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;

const buttons = () =>
  fieldGroup({ name: "buttons", component: "knf_button", repeatable: true });
const fieldGroups = [
  defineFieldGroup({
    slug: "knf_button",
    fields: [
      text({ name: "label" }),
      text({ name: "url", access: { update: notWriter } }),
    ],
  }),
  ...["knf_hero", "knf_card"].map(slug =>
    defineFieldGroup({ slug, fields: [text({ name: "words" }), buttons()] })
  ),
];
const blocks = () =>
  fieldGroup({
    name: "blocks",
    components: ["knf_hero", "knf_card"],
    repeatable: true,
  });
const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    blocks(),
    group({ name: "box", fields: [blocks(), text({ name: "words" })] }),
    repeater({ name: "lines", fields: [blocks(), text({ name: "words" })] }),
  ],
};
const PLACES = ["the document", "a group", "a repeater's row"] as const;
const DOORS = ["a request", "the Direct API"] as const;
const HOLDERS = ["an entry", "a Single"] as const;
const CASES = HOLDERS.flatMap(holder =>
  PLACES.flatMap(place => DOORS.map(door => ({ holder, place, door })))
).map((each, n) => ({ ...each, n }));
type Case = (typeof CASES)[number];
const singleOf = (n: number) => `knf_home_${String(n)}`;

describeEachDialect("a key no field declares", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
      fieldGroups,
      collections: [defineCollection({ slug: "knf_pages", ...shape })],
      singles: [...CASES, ...HOLDERS].map((_, n) =>
        defineSingle({ slug: singleOf(n), ...shape })
      ),
    });
    for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
  }, 240_000);

  afterAll(async () => {
    await t?.destroy();
  });

  /** `rows` where the case holds them, in a level with whatever `more` it is sent with. */
  const holding = ({ place }: Case, rows: Doc[], more: Doc = {}): Doc => {
    if (place === "the document") return { blocks: rows, ...more };
    return place === "a group"
      ? { box: { blocks: rows, ...more } }
      : { lines: [{ id: "l1", blocks: rows, ...more }] };
  };
  const rowsIn = ({ place }: Case, doc: Doc): Doc[] => {
    const level =
      place === "the document"
        ? doc
        : place === "a group"
          ? (doc.box as Doc)
          : (doc.lines as Doc[])[0];
    return level.blocks as Doc[];
  };

  it.each(CASES)(
    "leaves a row of another kind apart from the stored one, sent beside the list in $place of $holder by $door",
    async each => {
      const maker = await documentRequests(t, MAKER);
      const writer = await documentRequests(t, WRITER);
      const start = {
        title: "one",
        status: "published",
        ...holding(each, [
          { _componentType: "knf_card", words: "first" },
          {
            _componentType: "knf_hero",
            words: "stored",
            buttons: [{ label: "go", url: "kept" }],
          },
        ]),
      };
      let path = `singles/${singleOf(each.n)}`;
      let target: Doc = { slug: singleOf(each.n) };
      if (each.holder === "an entry") {
        const { id } = await maker.ok(
          maker.send("POST", "collections/knf_pages/entries", start)
        );
        path = `collections/knf_pages/entries/${String(id)}`;
        target = { collection: "knf_pages", id };
      } else {
        await maker.ok(maker.save(path, "en", start));
      }
      const [first, stored] = rowsIn(each, await maker.read(path, "en"));
      const card = {
        _componentType: "knf_card",
        id: stored.id,
        words: "x",
        buttons: [],
      };
      const sent = {
        status: "published",
        ...holding(each, [card, first], { _componentType: "knf_hero" }),
      };
      const save = async () => {
        if (each.door === "a request") {
          return (await writer.save(path, "en", sent)).status < 300;
        }
        const asked = {
          ...target,
          data: { ...sent, _overwrite: true },
          overrideAccess: false,
          user: { id: WRITER },
        };
        const saving: Promise<unknown> =
          each.holder === "an entry"
            ? t.nextly.update(asked as never)
            : t.nextly.updateSingle(asked as never);
        return saving.then(
          () => true,
          () => false
        );
      };
      const saved = await save();
      if (each.place === "the document") {
        expect(saved).toBe(false);
        expect(rowsIn(each, await maker.read(path, "en"))).toMatchObject([
          { id: first.id, words: "first" },
          { id: stored.id, words: "stored", buttons: [{ url: "kept" }] },
        ]);
        return;
      }
      expect(saved).toBe(true);
      const now = rowsIn(each, await maker.read(path, "en"));
      expect(now.map(row => row._componentType).sort()).toEqual([
        "knf_card",
        "knf_card",
        "knf_hero",
      ]);
      const own = now.find(row => row.words === "x");
      expect(own?.id).not.toBe(stored.id);
      expect(own?.buttons).toEqual([]);
      expect(now.find(row => row._componentType === "knf_hero")).toMatchObject({
        id: stored.id,
        buttons: [{ url: "kept" }],
      });
    }
  );

  it.each(HOLDERS)(
    "takes no language's text from the group it waits in, on %s",
    async holder => {
      const maker = await documentRequests(t, MAKER);
      const box = (kind: string, words: string) => ({
        box: { _componentType: kind, words, blocks: [] },
      });
      const live = { title: "en", status: "published", ...box("one", "en") };
      let path = `singles/${singleOf(CASES.length)}`;
      if (holder === "an entry") {
        const { id } = await maker.ok(
          maker.send("POST", "collections/knf_pages/entries?locale=en", live)
        );
        path = `collections/knf_pages/entries/${String(id)}`;
      } else {
        await maker.ok(maker.save(path, "en", live));
      }
      for (const locale of ["fr", "de"]) {
        await maker.ok(
          maker.save(path, locale, {
            title: locale,
            status: "published",
            ...box("one", locale),
          })
        );
      }
      await maker.ok(maker.save(path, "en", box("two", "en two")));
      for (const [locale, words] of [
        ["en", "en two"],
        ["fr", "fr"],
        ["de", "de"],
      ]) {
        const waiting = await maker.read(path, locale, "&draft=1");
        expect((waiting.box as Doc).words, locale).toBe(words);
      }
    }
  );
});
