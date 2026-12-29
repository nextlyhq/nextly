/**
 * A language's waiting text that names no field group, on a block another registered field group
 * guards a name of, once the editor saves the form over it and once it is published, alone or with
 * every language. What is kept back under that name stays held through a save that doesn't write
 * it, and puts nothing live: a text published there before stays. A cleared text kept by the
 * block's id is the block's own: it is shown cleared and goes live so.
 *
 * On entries and Singles, in a list and in a field holding one block, the live value read as a
 * visitor reads it.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  richText,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { one, type Doc } from "./helpers/document-requests";
import { storedParts, storeInPart } from "./helpers/held-snapshots";
import {
  FIRST,
  liveDocument,
  LOCALES,
  OTHERS,
  peopleOf,
  requestsOf,
  waiting,
  type Requests,
} from "./helpers/waiting-notes";

perLanguageStorageSuite();

const [FR] = OTHERS;
const PAGES = "published_pages";
const homeOf = (index: number) => `published_home_${index}`;

const OPEN = "published_open";
const FIELDS = ["list", "block"] as const;
const KINDS = ["entry", "Single"] as const;
const DOORS = {
  "its language": { locales: [FR], shared: false },
  "every language": { locales: "all" },
};
const doc = (type: string, ...words: string[]) => ({
  root: {
    type: "root",
    children: [
      { type, children: words.map(each => ({ type: "text", text: each })) },
    ],
  },
});
const LIVE = {
  words: "live words",
  title: "live title",
  body: doc("paragraph", "live body"),
  meta: { title: "live inside", label: "live label" },
};

/** A row's waiting text, how it is kept, and what of it is shown and goes live over `LIVE`. */
const TEXTS: {
  what: string;
  /** Kept by field name, as one block's text was before it was kept by the block's id. */
  byName?: true;
  held: Doc;
  shown: Doc;
}[] = [
  {
    what: "a text under a guarded name",
    held: { title: "kept back", body: doc("paragraph", "kept back") },
    shown: { title: LIVE.title, body: LIVE.body },
  },
  { what: "a cleared text", held: { title: "" }, shown: { title: null } },
  {
    what: "a cleared rich text, its heading left",
    held: { body: doc("heading") },
    shown: { body: doc("heading") },
  },
  {
    what: "a cleared text of an earlier block, kept by field name",
    byName: true,
    held: { title: "" },
    shown: { title: LIVE.title },
  },
  {
    what: "a group with a cleared text and one that isn't",
    held: { meta: { title: "", label: "kept back" } },
    shown: { meta: LIVE.meta },
  },
];
const CASES = FIELDS.flatMap(field =>
  KINDS.flatMap(kind =>
    TEXTS.filter(({ byName }) => byName !== true || field === "block").map(
      each => ({ field, kind, ...each })
    )
  )
).map((each, index) => ({ ...each, index }));
const NEVER_LIVE = [...FIELDS, "only"]
  .flatMap(field => KINDS.map(kind => ({ field, kind })))
  .map((each, index) => ({ ...each, index: CASES.length + index }));

describeEachDialect("a waiting text naming no field group", dialect => {
  let t: TestNextly;
  let by: Requests;

  beforeAll(async () => {
    const guard = {
      access: {
        read: ({ user }: { user?: { id?: string } | null }) =>
          user?.id === "notes-maker",
      },
    };
    const words = text({ name: "words" });
    const fields = [
      text({ name: "title" }),
      text({ name: "summary" }),
      fieldGroup({
        name: "list",
        components: [OPEN, "published_bare"],
        repeatable: true,
      }),
      fieldGroup({ name: "block", components: [OPEN, "published_bare"] }),
      fieldGroup({ name: "only", component: OPEN }),
    ];
    const kept = {
      localized: true,
      status: true,
      versions: { drafts: true },
      access: { read: () => true },
      fields,
    };
    const singles = [...CASES, ...NEVER_LIVE].map(({ index }) => homeOf(index));
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: [...LOCALES], defaultLocale: FIRST },
      fieldGroups: [
        {
          slug: OPEN,
          fields: [
            words,
            text({ name: "title" }),
            richText({ name: "body" }),
            group({
              name: "meta",
              fields: [text({ name: "title" }), text({ name: "label" })],
            }),
          ],
        },
        { slug: "published_bare", fields: [words] },
        // Offered by no field.
        {
          slug: "published_guard",
          fields: [
            text({ name: "title", ...guard }),
            richText({ name: "body", ...guard }),
          ],
        },
      ].map(each => defineFieldGroup({ ...each, localized: true })),
      collections: [defineCollection({ slug: PAGES, ...kept })],
      singles: singles.map(slug => defineSingle({ slug, ...kept })),
    });
    await peopleOf(t, [PAGES, ...singles]);
    by = await requestsOf(t);
  }, 80_000);

  afterAll(async () => {
    await t?.destroy();
  });

  const documentOf = (kind: string, index: number, held?: Doc) =>
    liveDocument(
      by,
      kind === "entry" ? { pages: PAGES } : { home: homeOf(index) },
      held
    );
  const inField = (field: string, block: Doc): Doc => ({
    [field]: field === "list" ? [block] : block,
  });
  const storedText = async (path: string) =>
    JSON.stringify((await storedParts(t, path)).get(FR) ?? null);
  /** The document sent back as the form was given it, a draft's save naming no status. */
  const saveForm = async (path: string, change: Doc) => {
    const { status: _status, ...form } = await waiting(by.editor, path, FR);
    await by.editor.ok(by.editor.save(path, FR, { ...form, ...change }));
  };

  it.each(CASES)(
    "is shown and published as its own, or kept: $what, $field, $kind",
    async ({ field, kind, held, shown, byName, index }) => {
      const block = (more: Doc = {}): Doc => ({
        _componentType: OPEN,
        ...LIVE,
        ...more,
      });
      const path = await documentOf(kind, index, inField(field, block()));
      const id = String(one((await by.maker.read(path, FIRST))[field])?.id);
      const live = async () => {
        const read = one((await by.visitor(path, FR))[field]);
        return Object.fromEntries(
          Object.keys(shown).map(name => [name, read?.[name] || null])
        );
      };
      for (const [door, parts] of Object.entries(DOORS)) {
        for (const change of [undefined, {}, { summary: `with ${door}` }]) {
          const at = `${door}, ${JSON.stringify(change)}`;
          const row = inField(field, block({ id }));
          await by.maker.ok(
            by.maker.save(path, FR, { ...row, status: "published" })
          );
          const waits = inField(field, block({ id, words: "waiting" }));
          await by.maker.ok(by.maker.save(path, FR, waits));
          const own = { words: "waiting", ...held };
          await storeInPart(t, path, FR, {
            [field]: byName ? own : { [id]: own },
          });
          if (change !== undefined) await saveForm(path, change);
          const form = one((await waiting(by.editor, path, FR))[field]);
          for (const [name, value] of Object.entries(shown)) {
            expect(form?.[name] || null, `${at}, ${name}`).toEqual(value);
          }
          const text = await storedText(path);
          expect(text.includes("kept back"), at).toBe(
            JSON.stringify(held).includes("kept back")
          );
          const answer = await by.maker.publish(path, parts);
          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          expect(await live(), at).toEqual(shown);
          expect(one((await by.visitor(path, FR))[field])?.words, at).toBe(
            "waiting"
          );
        }
      }
    },
    60_000
  );

  it.each(NEVER_LIVE)(
    "never published there, it goes live without what is kept back, which its own save's version shows; typed over, the new text does: $field, $kind",
    async ({ field, kind, index }) => {
      const path = await documentOf(kind, index);
      const row = (locale: string, id?: string): Doc =>
        inField(field, {
          ...(field === "only" ? {} : { _componentType: OPEN }),
          ...(id === undefined ? {} : { id }),
          words: locale,
          title: `title ${locale}`,
        });
      await by.maker.ok(by.maker.save(path, FIRST, row(FIRST)));
      const id = one((await waiting(by.maker, path, FIRST))[field])?.id;
      await by.maker.ok(
        by.maker.save(path, FR, row(FR, id === undefined ? id : String(id)))
      );
      const [version] = await versionsOf(path);
      // Stored in the shape it has, naming no field group.
      const stored = (await storedParts(t, path)).get(FR)![field];
      const unnamed = JSON.stringify(stored, (key, value: unknown) =>
        key === "_componentType" ? undefined : value
      );
      await storeInPart(t, path, FR, { [field]: JSON.parse(unnamed) as Doc });
      // One block of the one field group its field offers was only ever that one's.
      const title = field === "only" ? `title ${FR}` : null;
      for (const who of ["maker", "editor", "writer"] as const) {
        const read = one((await waiting(by[who], path, FR))[field]);
        expect([read?.words, read?.title ?? null], who).toEqual([FR, title]);
        const { snapshot } = await by[who].ok(by[who].send("GET", version));
        expect(JSON.stringify(snapshot), who).toContain(`title ${FR}`);
      }
      const live = async () => {
        const answer = await by.maker.publish(path, { locales: "all" });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const read = one((await by.visitor(path, FR))[field]);
        return [read?.words, read?.title ?? null];
      };
      expect(await live()).toEqual([FR, title]);
      const block = one((await waiting(by.editor, path, FR))[field])!;
      await saveForm(path, inField(field, { ...block, title: "typed" }));
      expect(await live()).toEqual([FR, "typed"]);
    },
    60_000
  );

  /** The versions of French, newest first. */
  async function versionsOf(path: string): Promise<string[]> {
    const { json } = await by.maker.send("GET", `${path}/versions?limit=100`);
    return ((json.items ?? json.data) as Doc[])
      .filter(({ locale, versionNo }) => locale === FR && versionNo != null)
      .map(({ versionNo }) => Number(versionNo))
      .sort((a, b) => b - a)
      .map(versionNo => `${path}/versions/${versionNo}`);
  }
});
