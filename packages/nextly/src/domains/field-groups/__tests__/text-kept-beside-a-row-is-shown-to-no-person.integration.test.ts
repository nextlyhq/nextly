/**
 * What a waiting change's text holds that is laid on nothing, in a site restore's copy of it: left
 * out of what every person is shown of the version, whatever shape it has and wherever its block
 * is, its fields named as withheld where the row shows nothing under them. It stays stored whole: an archive made with no person's
 * limits holds it, but for a password, and the version its own save left shows it to who may read
 * it there. A version holding none of it is shown as it is stored.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  password,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { snapshotRedaction } from "../../data/archive/site/documents";
import { UNPLACED } from "../../i18n/shared-structure";

import { one, type Doc } from "./helpers/document-requests";
import {
  storedVersion,
  storeInPart,
  storeInVersion,
} from "./helpers/held-snapshots";
import { setAsideByARestore } from "./helpers/set-aside-by-a-restore";
import {
  FIRST,
  liveDocument,
  LOCALES,
  noteGroups,
  OTHERS,
  peopleOf,
  PLAIN,
  quote,
  QUOTE,
  requestsOf,
  shownNotes,
  waiting,
  type Requests,
} from "./helpers/waiting-notes";

perLanguageStorageSuite();

const PAGES = "beside_pages";
const OWN = "beside_own";
const [FR] = OTHERS;
const PEOPLE = ["maker", "editor", "writer"] as const;
const ROW = randomUUID();

const note = () => text({ name: "note" });
const ruled = () => text({ name: "note", access: { read: shownNotes } });
const held = { note: "kept back", pin: "a password" };

/**
 * Values a text naming no field group may have, by the shape each has. A name the row's own field
 * groups have is said to be withheld; one they don't have isn't said of the row.
 */
const SHAPES: [string, Doc][] = [
  ["a value of its own", { note: "kept back" }],
  ["a block its kind holds", { innerBlock: held }],
  [
    "a block its kind holds, as JSON text",
    { innerBlock: JSON.stringify(held) },
  ],
  ["a group its kind holds", { meta: held }],
  ["a group its kind holds, as JSON text", { meta: JSON.stringify(held) }],
  ["a group guarded in one kind alone", { box: held }],
  [
    "a group guarded in one kind alone, as JSON text",
    { box: JSON.stringify(held) },
  ],
  ["a list its kind holds, by row id", { list: { [ROW]: held } }],
  ["a block in a list's row", { lines: { [ROW]: { block: held } } }],
  ["a name no kind there has", { gone: held }],
  ["a name no kind there has, as JSON text", { gone: JSON.stringify(held) }],
  [
    "a name guarded inside a list alone",
    { deep: { [ROW]: { inside: "kept back" } } },
  ],
  [
    "the text of a kind that is gone",
    { _componentType: "gone_kind", old: "kept back" },
  ],
];

/** What a version says is withheld, each as often as it is said; the order says nothing. */
const namesOf = ({ withheld }: Doc) =>
  [...((withheld ?? []) as string[])].sort();

/** The names of `SHAPES` the row's own field groups have. */
const NAMED = new Set(["words", "innerBlock", "meta", "box", "list", "lines"]);

describeEachDialect("a text kept beside its row", dialect => {
  let t: TestNextly;
  let by: Requests;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      localization: { locales: [...LOCALES], defaultLocale: FIRST },
      fieldGroups: [
        ...noteGroups,
        defineFieldGroup({
          slug: OWN,
          localized: true,
          fields: [
            text({ name: "words" }),
            fieldGroup({ name: "innerBlock", component: QUOTE }),
            group({ name: "meta", fields: [note()] }),
            group({ name: "box", fields: [note()] }),
            repeater({ name: "list", fields: [note()] }),
            repeater({
              name: "lines",
              fields: [fieldGroup({ name: "block", component: QUOTE })],
            }),
          ],
        }),
        defineFieldGroup({
          slug: "beside_other",
          localized: true,
          fields: [
            text({ name: "words" }),
            group({ name: "box", fields: [ruled()] }),
            repeater({ name: "list", fields: [ruled()] }),
          ],
        }),
        defineFieldGroup({
          slug: "beside_bare",
          localized: true,
          fields: [text({ name: "plain" })],
        }),
        // Offered by no field: a document that may hold a password keeps no change waiting.
        defineFieldGroup({
          slug: "beside_far",
          localized: true,
          fields: [
            password({ name: "pin" }),
            repeater({
              name: "deep",
              fields: [text({ name: "inside", access: { read: shownNotes } })],
            }),
          ],
        }),
      ],
      collections: [
        defineCollection({
          slug: PAGES,
          localized: true,
          status: true,
          versions: { drafts: true },
          fields: [
            text({ name: "title" }),
            fieldGroup({
              name: "items",
              components: [OWN, "beside_other"],
              repeatable: true,
            }),
            fieldGroup({ name: "block", components: [QUOTE, PLAIN] }),
            fieldGroup({ name: "bare", component: "beside_bare" }),
            repeater({
              name: "holders",
              fields: [fieldGroup({ name: "inRow", component: OWN })],
            }),
          ],
        }),
      ],
    });
    await peopleOf(t, [PAGES]);
    by = await requestsOf(t);
  }, 80_000);

  afterAll(async () => {
    await t?.destroy();
  });

  const read = async (who: (typeof PEOPLE)[number], version: string) =>
    by[who].ok(by[who].send("GET", version));
  /** The version at `path` as an archive holds it that is made with no person's limits. */
  const archived = async (path: string) => {
    const version = await storedVersion(t, path);
    const redact = snapshotRedaction({ overrideAccess: true });
    await redact(version, "collection", PAGES);
    return JSON.stringify(version.snapshot);
  };
  /** A page whose block waits in the first language and in French, there with `more`. */
  async function waitingIn(field: "items" | "block", block: Doc) {
    const path = await liveDocument(by, { pages: PAGES });
    const holding = (value: Doc) => ({
      [field]: field === "items" ? [value] : value,
    });
    await by.maker.ok(
      by.maker.save(path, FIRST, holding({ ...block, words: "words en" }))
    );
    const id = String(one((await waiting(by.maker, path, FIRST))[field])?.id);
    await by.maker.ok(
      by.maker.save(path, FR, holding({ ...block, id, words: "words fr" }))
    );
    return { path, id, holding };
  }

  it.each(SHAPES)(
    "is shown to nobody: %s",
    async (_shape, value) => {
      const { path, id } = await waitingIn("items", { _componentType: OWN });
      await storeInPart(t, path, FR, {
        items: { [id]: { words: "words fr", ...value } },
      });
      const kept = (await setAsideByARestore(t, by, path, LOCALES)).get(FR)!;
      for (const who of PEOPLE) {
        const version = await read(who, kept);
        // The text of a kind that is gone is kept beside its row whole, its words with it.
        const names = Object.keys("old" in value ? { words: "" } : value);
        const [name] = names.filter(key => NAMED.has(key));
        expect(version.withheld ?? [], who).toEqual(
          name === undefined ? [] : [`items.${id}.${name}`]
        );
        expect(JSON.stringify(version), who).not.toMatch(
          /kept back|a password|~unplaced/
        );
        const [document, versionNo] = kept.split("/versions/");
        const compared = await by[who].send(
          "GET",
          `${document}/versions/diff?to=${versionNo}`
        );
        // POPULATION CONTROL: the comparison holds the version's own changes.
        expect(compared.status, JSON.stringify(compared.json)).toBe(200);
        expect(compared.doc.hasChanges, who).toBe(true);
        expect(JSON.stringify(compared.json), who).not.toMatch(
          /kept back|a password|~unplaced/
        );
      }
      expect(await archived(kept)).toContain("kept back");
      expect(await archived(kept)).not.toContain("a password");
    },
    60_000
  );

  it.each([false, true])(
    "is shown to nobody in a block no walk of its fields reaches, its row held as JSON text: %s",
    async asText => {
      const path = await liveDocument(by, { pages: PAGES });
      const kept = (await newestVersion(path))!;
      const row = { inRow: { words: "words fr", [UNPLACED]: held } };
      const rows = { [ROW]: row };
      await storeInVersion(t, kept, {
        holders: asText ? JSON.stringify(rows) : rows,
      });
      for (const who of PEOPLE) {
        const version = await read(who, kept);
        const { holders } = version.snapshot as Doc;
        const shown =
          typeof holders === "string" ? JSON.parse(holders) : holders;
        expect(shown, who).toEqual({ [ROW]: { inRow: { words: "words fr" } } });
      }
    },
    60_000
  );

  /** The newest version of the page at `path`. */
  async function newestVersion(path: string) {
    const { json } = await by.maker.send("GET", `${path}/versions?limit=100`);
    const [newest] = (json.items ?? json.data) as Doc[];
    return newest && `${path}/versions/${String(newest.versionNo)}`;
  }

  /** What each reads of a block a site restore set aside, and what is said to be withheld of it. */
  type Shown = { block?: Doc; withheld: string[] };
  const NOTE = { block: { words: "words fr" }, withheld: ["block.note"] };
  const BOTH = { block: {}, withheld: ["block.words", "block.note"] };
  it.each<[string, { other: boolean; own?: Doc; may: Shown; mayNot: Shown }]>([
    ["the block still there", { other: false, may: NOTE, mayNot: NOTE }],
    ["another there since", { other: true, may: BOTH, mayNot: BOTH }],
    [
      "another there since with text of its own under the same names",
      {
        other: true,
        own: { words: "new words", note: "new note" },
        may: { block: { words: "new words", note: "new note" }, withheld: [] },
        mayNot: { block: { words: "new words" }, withheld: ["block.note"] },
      },
    ],
  ])(
    "names each field nothing is shown under, its value read in the version its own save left: %s",
    async (_how, { other, own, may, mayNot }) => {
      const { path, id, holding } = await waitingIn("block", quote(FR));
      const saved = (await newestVersion(path))!;
      if (other) {
        await by.maker.ok(by.maker.save(path, FIRST, { block: null }));
        const plain = { _componentType: PLAIN, id, words: "own" };
        await by.maker.ok(by.maker.save(path, FIRST, holding(plain)));
      }
      const kept = (await setAsideByARestore(t, by, path, LOCALES)).get(FR)!;
      if (own !== undefined) {
        // As the block's own text stands beside what was held for the other one.
        const { block } = (await storedVersion(t, kept)).snapshot;
        await storeInVersion(t, kept, { block: { ...(block as Doc), ...own } });
      }
      for (const who of PEOPLE) {
        const seen = JSON.stringify((await read(who, saved)).snapshot);
        expect(seen.includes("kept back fr"), who).toBe(who !== "writer");
        const { block, withheld } = who === "writer" ? mayNot : may;
        const version = await read(who, kept);
        expect((version.snapshot as Doc).block, who).toEqual(block);
        expect(namesOf(version), who).toEqual([...withheld].sort());
      }
      expect(await archived(kept)).toContain("kept back fr");
    },
    60_000
  );

  // As a field reads that no longer offers the field groups the text is of.
  it.each<[string, Doc, string[]]>([
    ["with nothing else to show", {}, ["bare"]],
    ["with text of its own", { plain: "own text" }, []],
  ])(
    "names a block that has none of its fields only where nothing else is shown of it: %s",
    async (_how, own, withheld) => {
      const path = await liveDocument(by, { pages: PAGES });
      const kept = (await newestVersion(path))!;
      await storeInVersion(t, kept, { bare: { ...own, [UNPLACED]: held } });
      for (const who of PEOPLE) {
        const version = await read(who, kept);
        expect((version.snapshot as Doc).bare, who).toEqual(own);
        expect(namesOf(version), who).toEqual([...withheld].sort());
      }
    },
    60_000
  );

  it("changes nothing of a version that holds none of it", async () => {
    const { path } = await waitingIn("items", { _componentType: OWN });
    const own = (await newestVersion(path))!;
    const { snapshot } = await storedVersion(t, own);
    expect(JSON.stringify(snapshot)).toContain("words fr");
    const version = await read("writer", own);
    expect(version.snapshot).toEqual(snapshot);
    expect(version.withheld ?? []).toEqual([]);
  }, 60_000);
});
