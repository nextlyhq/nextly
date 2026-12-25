/**
 * A language's held text kept by its row's id, in a version and in a person's archive of a waiting
 * change: who may read it is the same whichever field group it names, one its field offers, one it
 * doesn't, one with no rules or one that is gone, or none. The name tells the row the text is laid
 * on, never who may read it, and stays in an archive.
 *
 * Every state of the name, each kind of place a value can be in, as an object and as JSON text,
 * for a person a rule refuses, one every rule on who asks allows, and an administrator.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { snapshotRedaction } from "../../data/archive/site/documents";

import type { Doc } from "./helpers/document-requests";
import { storedVersion, storeInVersion } from "./helpers/held-snapshots";
import {
  FIRST,
  liveDocument,
  LOCALES,
  noteGroups,
  OTHERS,
  peopleOf,
  QUOTE,
  requestsOf,
  shownNotes,
  type Requests,
} from "./helpers/waiting-notes";

perLanguageStorageSuite();

const PAGES = "alike_pages";
const HOME = "alike_home";
const [FR] = OTHERS;
const READERS = ["writer", "editor", "maker"] as const;
/** Which of `READERS`, in turn, are shown a value: `S` for one who is. */
type Shown = `${"S" | "-"}${"S" | "-"}${"S" | "-"}`;

/** The field group a text names, by how the field it is in knows it. */
const NAMED = {
  none: undefined,
  offered: "alike_card",
  "another offered": "alike_tile",
  "registered, not offered": "alike_hero",
  "registered without rules": "alike_plain",
  gone: "alike_gone",
};

const byId = (value: unknown) => ({ [randomUUID()]: value });
const FORMS = ["object", "JSON text"] as const;
type Reader = (typeof READERS)[number];

/**
 * Each place a value can be in, in a field whose own field groups have its name. `limit` is the
 * most it may show: what the rules of the field groups its field offers leave.
 */
const PLACES: { place: string; of: (value: string) => Doc; limit: Shown }[] = [
  { place: "a name", of: note => ({ note }), limit: "SSS" },
  {
    place: "a name in a list",
    of: note => ({ list: byId({ note }) }),
    limit: "SSS",
  },
  { place: "a block", of: note => ({ lead: { note } }), limit: "-SS" },
  {
    place: "a block kept by id",
    of: note => ({ lead: byId({ note }) }),
    limit: "-SS",
  },
  {
    place: "a name whose rule reads the row",
    of: secret => ({ secret, private: true }),
    limit: "SSS",
  },
  { place: "a name nobody guards", of: open => ({ open }), limit: "SSS" },
  {
    place: "a block two levels down",
    of: note => ({ wrapped: { lead: { note } } }),
    limit: "-SS",
  },
  {
    place: "a name in a list of a block",
    of: note => ({ wrapped: { points: byId({ note }) } }),
    limit: "SSS",
  },
];

/**
 * The only places shown to fewer than their limit, each by name, with the forms it is so in, who
 * isn't shown it, and why. Any other place shown to fewer fails.
 */
const FEWER: Record<
  string,
  { forms: readonly string[]; hiddenFrom: readonly Reader[]; why: string }
> = {
  "a name": {
    forms: FORMS,
    hiddenFrom: ["writer"],
    why: "a field group the field doesn't offer guards the name",
  },
  "a name in a list": {
    forms: ["object"],
    hiddenFrom: ["writer"],
    why: "a field group the field doesn't offer guards the name",
  },
  "a name whose rule reads the row": {
    forms: FORMS,
    hiddenFrom: READERS,
    why: "the row isn't there to be read, by an administrator either",
  },
  "a name in a list of a block": {
    forms: ["object"],
    hiddenFrom: ["writer"],
    why: "a field group the field doesn't offer guards the name",
  },
};

const asJson = (value: unknown) =>
  typeof value === "boolean"
    ? value
    : JSON.stringify(typeof value === "object" ? value : { value });

/** Every cell: a field, a name, a place and a form, with who may be and who is shown its value. */
const CELLS = (["items", "bare"] as const).flatMap(field =>
  Object.entries(NAMED).flatMap(([name, kind]) =>
    PLACES.flatMap(({ place, of, limit: most }) =>
      FORMS.map(form => {
        // No field group `bare` offers has any of the names.
        const limit = field === "bare" ? "---" : most;
        const fewer = FEWER[place];
        const hidden = fewer?.forms.includes(form) ? fewer.hiddenFrom : [];
        const shown = READERS.map((reader, index) =>
          hidden.includes(reader) ? "-" : limit[index]
        ).join("");
        const cell = `${field}: ${name}, ${place}, ${form}`;
        return { cell, field, kind, place, of, form, limit, shown };
      })
    )
  )
);

describeEachDialect("a held text, whichever field group it names", dialect => {
  let t: TestNextly;
  let by: Requests;

  beforeAll(async () => {
    const words = text({ name: "words" });
    /** Each name a place has, guarded or open. */
    const fields = (guarded: boolean) => {
      const byWho = guarded ? { access: { read: shownNotes } } : {};
      const byRow = ({ data }: { data?: Doc }) => data?.private !== true;
      return [
        words,
        text({ name: "note", ...byWho }),
        repeater({ name: "list", fields: [text({ name: "note", ...byWho })] }),
        fieldGroup({ name: "lead", component: QUOTE }),
        text({
          name: "secret",
          ...(guarded ? { access: { read: byRow } } : {}),
        }),
        checkbox({ name: "private" }),
        text({ name: "open" }),
        fieldGroup({ name: "wrapped", component: "alike_middle" }),
      ];
    };
    const deep = fieldGroup({ name: "deep", component: "alike_plain" });
    const kept = {
      localized: true,
      status: true,
      versions: { drafts: true },
      fields: [
        text({ name: "title" }),
        fieldGroup({
          name: "items",
          components: ["alike_card", "alike_tile"],
          repeatable: true,
        }),
        fieldGroup({
          name: "bare",
          components: ["alike_tile", "alike_mini"],
          repeatable: true,
        }),
      ],
    };
    t = await createTestNextly({
      dialect,
      localization: { locales: [...LOCALES], defaultLocale: FIRST },
      fieldGroups: [
        ...noteGroups,
        ...[
          { slug: "alike_card", fields: fields(false) },
          { slug: "alike_tile", fields: [words] },
          { slug: "alike_hero", fields: fields(true) },
          { slug: "alike_plain", fields: fields(false) },
          { slug: "alike_mini", fields: [words, deep] },
          {
            slug: "alike_middle",
            fields: [
              fieldGroup({ name: "lead", component: QUOTE }),
              repeater({ name: "points", fields: [text({ name: "note" })] }),
            ],
          },
        ].map(group => defineFieldGroup({ ...group, localized: true })),
      ],
      collections: [defineCollection({ slug: PAGES, ...kept })],
      singles: [defineSingle({ slug: HOME, ...kept })],
    });
    await peopleOf(t, [PAGES, HOME]);
    by = await requestsOf(t);
  }, 80_000);

  afterAll(async () => {
    await t?.destroy();
  });

  it.each([
    { kind: "entry", at: { pages: PAGES }, scope: "collection", slug: PAGES },
    { kind: "Single", at: { home: HOME }, scope: "single", slug: HOME },
  ] as const)(
    "is shown to the same people in a version and in their archive of it, and in a comparison to no others: $kind",
    async ({ at, scope, slug }) => {
      const held: Record<string, Doc> = { items: {}, bare: {} };
      const keyOf = (index: number) => `value-${index}-`;
      CELLS.forEach(({ field, kind, of, form }, index) => {
        const values = Object.entries(of(keyOf(index)));
        const text = {
          ...(kind === undefined ? {} : { _componentType: kind }),
          words: "words",
          ...Object.fromEntries(
            values.map(([name, each]) => [
              name,
              form === "object" ? each : asJson(each),
            ])
          ),
        };
        Object.assign(held[field], byId(text));
      });
      const path = await liveDocument(by, at);
      await by.maker.ok(
        by.maker.save(path, FIRST, { title: "again", status: "published" })
      );
      const { json } = await by.maker.send("GET", `${path}/versions?limit=100`);
      const [versionNo, earlier] = ((json.items ?? json.data) as Doc[])
        .filter(({ locale }) => locale === FIRST)
        .map(each => Number(each.versionNo))
        .sort((one, other) => other - one);
      const version = `${path}/versions/${String(versionNo)}`;
      await storeInVersion(t, version, held);
      const { entryId } = await storedVersion(t, version);

      const inVersion: string[] = [];
      const inArchive: string[] = [];
      const inComparison: string[] = [];
      for (const who of READERS) {
        const { snapshot } = await by[who].ok(by[who].send("GET", version));
        inVersion.push(JSON.stringify(snapshot));
        const compared = await by[who].ok(
          by[who].send(
            "GET",
            `${path}/versions/diff?from=${earlier}&to=${versionNo}`
          )
        );
        expect(compared.hasChanges, who).toBe(true);
        inComparison.push(JSON.stringify(compared));
        const draft = { snapshot: structuredClone(held), locale: FR, entryId };
        const user = { id: `notes-${who}` };
        const redact = snapshotRedaction({ overrideAccess: false, user });
        expect(await redact(draft, scope, slug), who).toBe(true);
        inArchive.push(JSON.stringify(draft.snapshot));
      }
      const answers = (reads: string[]) =>
        Object.fromEntries(
          CELLS.map(({ cell }, index) => [
            cell,
            reads.map(r => (r.includes(keyOf(index)) ? "S" : "-")).join(""),
          ])
        );
      const expected = Object.fromEntries(CELLS.map(c => [c.cell, c.shown]));
      for (const reads of [inVersion, inArchive, inComparison]) {
        const seen = answers(reads);
        const beyond = CELLS.filter(({ cell, limit }) =>
          READERS.some((_, i) => seen[cell][i] === "S" && limit[i] === "-")
        );
        expect(beyond.map(({ cell }) => cell)).toEqual([]);
        // A comparison shows of a text kept by id only what it can lay out.
        if (reads === inComparison) continue;
        const fewer = CELLS.filter(({ cell, limit }) => seen[cell] !== limit);
        expect([...new Set(fewer.map(({ place }) => place))]).toEqual(
          Object.keys(FEWER)
        );
        expect(seen).toEqual(expected);
      }
      // The name of each text stays with it.
      const named = CELLS.filter(({ kind }) => kind !== undefined).length;
      for (const read of inArchive) {
        expect(read.match(/_componentType/g)).toHaveLength(named);
      }
    },
    80_000
  );
});
