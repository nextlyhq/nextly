/**
 * A waiting change of a Single's lists stays as its owner left it when somebody else saves.
 *
 * Its owner may take out, add, change and move rows; its editor may change a row's label and
 * nothing else in it. Every pairing of the two is tried at once, in a list, a list in a group and a
 * list in a list's row, and compared with one expectation: the owner's rows, each with all its
 * values. Broken by putting a removed row back, and by a row that comes out with half its values.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineSingle, group, number, repeater, text } from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;
interface Row {
  id: string;
  label: string | null;
  fixed?: string | null;
  code?: string | null;
  weight?: number | null;
  subs?: Row[];
}
type Rows = (rows: Row[]) => Row[];

const OWNER = { id: "ada" };
const EDITOR = { id: "bea" };

const row = () => {
  const access = {
    update: ({ user }: { user?: unknown }) =>
      (user as { id?: string } | null | undefined)?.id === OWNER.id,
  };
  return [
    text({ name: "label" }),
    text({ name: "fixed", access }),
    text({ name: "code", localized: false, access }),
    number({ name: "weight", access }),
  ];
};
const fields = () => [
  text({ name: "title" }),
  repeater({
    name: "items",
    fields: [...row(), repeater({ name: "subs", fields: row() })],
  }),
  group({
    name: "box",
    fields: [
      text({ name: "label" }),
      repeater({ name: "lines", fields: row() }),
    ],
  }),
];

const one = (id: string, weight: number, tag: string): Row => ({
  id,
  label: `${id} ${tag}`,
  fixed: `fixed ${id} ${tag}`,
  code: `code ${id}`,
  weight,
});
/** Three rows holding every value, and one that holds nothing its editor may not change. */
const ROWS = (tag: string): Row[] => [
  one("a", 1, tag),
  one("b", 2, tag),
  one("c", 3, tag),
  { id: "p", label: `p ${tag}` },
];

const by =
  (change: (row: Row) => Row): Rows =>
  rows =>
    rows.map(change);
const without =
  (id: string): Rows =>
  rows =>
    rows.filter(found => found.id !== id);

/** What the owner leaves waiting, in each list. */
const OWNERS: Record<string, Rows> = {
  "takes out a row": without("a"),
  "takes out a row holding nothing guarded": without("p"),
  "takes out every row": () => [],
  "adds a row": rows => [one("n", 7, "new"), ...rows],
  "changes a row": by(found =>
    found.id === "b" ? { ...found, fixed: "by its owner", weight: 9 } : found
  ),
  "moves a row": ([a, b, c, ...rest]) => [c!, a!, b!, ...rest],
};

const relabel = (id?: string): Rows =>
  by(found =>
    id === undefined || found.id === id
      ? { ...found, label: "by the editor" }
      : found
  );
/**
 * What the editor saves: from the waiting change as it is shown, or from the live version, as a
 * client that does not ask for the change does; `undefined` saves the title alone.
 */
const EDITORS: Record<
  string,
  { from: "waiting" | "live"; change?: Rows } | undefined
> = {
  "the title alone": undefined,
  "everything as read": { from: "waiting" },
  "a label of each row": { from: "waiting", change: relabel() },
  "a label of one row": { from: "waiting", change: relabel("c") },
  "a row of their own": {
    from: "waiting",
    change: rows => [...rows, { id: "e", label: "e" }],
  },
  "every row but one they may not take out": {
    from: "waiting",
    change: without("b"),
  },
  "the live rows": { from: "live", change: relabel() },
};

/** The rows the waiting change holds afterwards: `sent`, every guarded value its owner's or live's. */
function expected(waiting: Row[], live: Row[], sent?: Row[]): Row[] {
  if (!sent) return waiting;
  const of = (rows: Row[], id: string) => rows.find(found => found.id === id);
  const rows = sent.map(found => {
    const stands = of(waiting, found.id) ?? of(live, found.id) ?? { id: "" };
    return { ...stands, id: found.id, label: found.label };
  }) as Row[];
  // One the editor leaves out though it holds what they may not change stays, where it was.
  waiting.forEach((found, at) => {
    if (found.fixed && !of(sent, found.id)) {
      rows.splice(Math.min(at, rows.length), 0, found);
    }
  });
  return rows;
}

/** Every value of each row, none for one it does not hold. */
const whole = (rows: unknown) =>
  (rows as Row[]).map(({ id, label, fixed, code, weight }) => ({
    id,
    label,
    fixed: fixed ?? null,
    code: code ?? null,
    weight: weight ?? null,
  }));

const PAIRS = Object.keys(OWNERS).flatMap(owner =>
  Object.keys(EDITORS).map(editor => ({ owner, editor }))
);
const slugOf = (owner: string, editor: string) =>
  `page-${PAIRS.findIndex(p => p.owner === owner && p.editor === editor)}`;

describeEachDialect("a waiting change of a Single's lists", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    describe.each([
      ["of a site without languages", false, undefined],
      ["in another language", true, "es"],
    ] as const)("%s", (_site, translated, locale) => {
      let t: TestNextly;
      beforeAll(async () => {
        t = await createTestNextly({
          dialect,
          perLanguageStorage,
          singles: [...PAIRS.keys(), "old"].map(at =>
            defineSingle({
              slug: `page-${at}`,
              localized: translated,
              status: true,
              versions: { drafts: true },
              fields: fields(),
            })
          ),
          ...(translated
            ? { localization: { locales: ["en", "es"], defaultLocale: "en" } }
            : {}),
        });
        const slugs = [...PAIRS.keys(), "old"].map(at => `page-${at}`);
        for (const { id } of [OWNER, EDITOR]) {
          await userWhoMay(t, id, "update", slugs);
          await grantTo(t, id, "read", slugs);
          await grantTo(t, id, "publish", slugs);
        }
      });
      afterAll(() => t?.destroy());

      const pageOf = (slug: string) => ({
        read: async (waiting = false, language: string | undefined = locale) =>
          (await t.nextly.findSingle({
            slug,
            locale: language,
            fallbackLocale: false,
            ...(waiting ? { draft: true, status: "all" } : {}),
          })) as Doc,
        save: (
          data: Doc,
          user = OWNER,
          language: string | undefined = locale
        ) =>
          t.nextly.updateSingle({
            slug,
            locale: language,
            data: { ...data, _overwrite: true },
            user,
            overrideAccess: false,
          }),
      });

      /** The three lists of one document: the Single's, a group's, and the one in row `c`. */
      const lists = (doc: Doc) => ({
        items: doc.items as Row[],
        lines: (doc.box as { lines: Row[] }).lines,
        subs: (doc.items as Row[]).find(({ id }) => id === "c")?.subs ?? [],
      });
      const document = ({ items, lines, subs }: ReturnType<typeof lists>) => ({
        items: items.map(found =>
          found.id === "c" ? { ...found, subs } : found
        ),
        box: { label: "box", lines },
      });

      it.each(PAIRS)(
        "its owner $owner, its editor saves $editor",
        async ({ owner, editor }) => {
          const { read, save } = pageOf(slugOf(owner, editor));
          for (const language of translated ? ["en", "es"] : [undefined]) {
            const rows = ROWS(language ?? "es");
            await save(
              {
                title: "title",
                ...document({ items: rows, lines: rows, subs: rows }),
                status: "published",
              },
              OWNER,
              language
            );
          }
          const live = lists(await read());
          const change = OWNERS[owner]!;
          await save(
            document({
              items: change(live.items),
              lines: change(live.lines),
              subs: change(live.subs),
            })
          );
          const waiting = lists(await read(true));
          const saves = EDITORS[editor];
          const shown = saves?.from === "live" ? live : waiting;
          const edit = saves?.change ?? (rows => rows);
          const sent = saves && {
            items: edit(shown.items),
            lines: edit(shown.lines),
            subs: edit(shown.subs),
          };

          await save(
            { title: "by the editor", ...(sent ? document(sent) : {}) },
            EDITOR
          );

          const held = await read(true);
          const result = lists(held);
          const wanted = {
            items: expected(waiting.items, live.items, sent?.items),
            lines: expected(waiting.lines, live.lines, sent?.lines),
            subs: expected(waiting.subs, live.subs, sent?.subs),
          };
          // The third list is out with the row that holds it.
          if (!wanted.items.some(({ id }) => id === "c")) wanted.subs = [];
          const values = (of: typeof wanted) => ({
            items: whole(of.items),
            lines: whole(of.lines),
            subs: whole(of.subs),
          });
          expect(held.title).toBe("by the editor");
          expect(values(result)).toEqual(values(wanted));
          // Nothing of it is live before its owner publishes it, and then all of it is.
          expect(values(lists(await read()))).toEqual(values(live));
          await save({ status: "published" });
          expect(values(lists(await read()))).toEqual(values(wanted));
        }
      );

      // Live rows saved before rows were given ids: the change saved since holds ids, live none.
      it
        .runIf(!translated)
        .each(
          [
            "takes out a row",
            "adds a row",
            "changes a row",
            "moves a row",
          ].flatMap(owner =>
            ["the title alone", "everything as read", "the live rows"].map(
              editor => ({ owner, editor })
            )
          )
        )(
        "its owner $owner of rows live without ids, its editor saves $editor",
        async ({ owner, editor }) => {
          const { read, save } = pageOf("page-old");
          const rows = ROWS("es").slice(0, 3);
          const both = (items: Row[]) => ({
            items,
            box: { label: "box", lines: items },
          });
          await save({ title: "title", ...both(rows), status: "published" });
          const bare = rows.map(({ id: _id, ...values }) => values) as Row[];
          const table = "single_page_old";
          const [stored] = await t.adapter.select<{ id: string }>(table, {});
          await t.adapter.update(
            table,
            {
              items: JSON.stringify(bare),
              box: JSON.stringify({ label: "box", lines: bare }),
            },
            { and: [{ column: "id", op: "=", value: stored!.id }] }
          );
          const live = lists(await read());
          expect(live.items.map(({ id }) => id)).toEqual([
            undefined,
            undefined,
            undefined,
          ]);
          const change = OWNERS[owner]!;
          const named = live.items.map((found, at) => ({
            ...found,
            id: rows[at]!.id,
          }));
          // The owner's own client names the rows it was shown none for.
          await save(both(change(named)));
          const waiting = lists(await read(true));

          const shown = editor === "the live rows" ? live : waiting;
          await save(
            {
              title: "by the editor",
              ...(editor === "the title alone" ? {} : both(shown.items)),
            },
            EDITOR
          );

          for (const list of ["items", "lines"] as const) {
            const held = whole(lists(await read(true))[list]);
            if (editor !== "the live rows") {
              expect(held).toEqual(whole(waiting[list]));
              continue;
            }
            // Rows without ids can't be told to be the change's own, so all of both stay, whole.
            expect(held).toEqual(expect.arrayContaining(whole(waiting[list])));
            expect(
              held.filter(({ fixed, weight }) => !fixed || !weight)
            ).toEqual([]);
          }
          const held = lists(await read(true));
          await save({ status: "published" });
          const after = lists(await read());
          expect(whole(after.items)).toEqual(whole(held.items));
          expect(whole(after.lines)).toEqual(whole(held.lines));
        }
      );
    });
  });
});
