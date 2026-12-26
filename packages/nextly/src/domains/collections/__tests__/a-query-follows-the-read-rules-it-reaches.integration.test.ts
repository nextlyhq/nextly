/**
 * A filter or a sort is judged by the read rules of everything the field it names holds: its groups
 * and repeaters, and the field groups placed in them, at any depth, each by that field group's own
 * rules. One over a field its caller may not read is refused, at every read and at every write by
 * query, on every configured dialect, and so is one naming a field the field group doesn't have. A
 * caller the rules allow is answered.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  number,
  repeater,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";

perLanguageStorageSuite();

type Doc = Record<string, unknown>;
type Problem = { path: string; code: string };
type Call = (args: Doc) => Promise<unknown>;

const PAGES = "qrr_pages";
const CARD = "qrr_card";
const KEYED = "qrr_keyed";
const PLAIN = "qrr_plain";
const SIZED = "qrr_sized";
const HOLDER = "qrr_holder";
const EDITOR = { id: "qrr-editor" };
const ACCOUNTANT = { id: "qrr-accountant" };

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const one = (name: string, component: string) =>
  fieldGroup({ name, component } as never);
/** A number only the accountant may read. */
const priced = (name: string) =>
  number({
    name,
    access: {
      read: ({ req }: { req: { user?: { id?: unknown } } }) =>
        req.user?.id === ACCOUNTANT.id,
    },
  } as never);

async function boot(dialect: TestDialect): Promise<Record<string, Call>> {
  current = await createTestNextly({
    dialect,
    seedPublic: true,
    fieldGroups: [
      defineFieldGroup({
        slug: CARD,
        fields: [
          number({ name: "rank" }),
          priced("cost"),
          priced("unitCost"),
          priced("Levy"),
          group({ name: "sums", fields: [priced("total")] }),
        ],
      }),
      defineFieldGroup({
        slug: KEYED,
        fields: [
          number({
            name: "margin",
            access: {
              read: ({ permissions }: { permissions?: readonly string[] }) =>
                permissions?.includes(`update-${PAGES}`) === true,
            },
          } as never),
        ],
      }),
      defineFieldGroup({ slug: PLAIN, fields: [number({ name: "rank" })] }),
      defineFieldGroup({ slug: SIZED, fields: [number({ name: "size" })] }),
      defineFieldGroup({
        slug: HOLDER,
        fields: [
          number({ name: "rank" }),
          group({ name: "within", fields: [one("card", CARD)] }),
        ],
      }),
    ],
    collections: [
      defineCollection({
        slug: PAGES,
        access: { read: () => true },
        fields: [
          text({ name: "title" }),
          number({ name: "rank" }),
          priced("fee"),
          priced("Toll"),
          text({ name: "Clause", access: { read: () => false } } as never),
          group({ name: "box", fields: [one("card", CARD)] }),
          repeater({ name: "lines", fields: [one("card", CARD)] }),
          group({ name: "deep", fields: [one("holder", HOLDER)] }),
          group({
            name: "several",
            fields: [
              fieldGroup({
                name: "cards",
                components: [PLAIN, CARD],
                repeatable: true,
              } as never),
            ],
          }),
          group({ name: "keyed", fields: [one("sums", KEYED)] }),
          group({ name: "free", fields: [one("plain", PLAIN)] }),
          one("card", CARD),
          one("holder", HOLDER),
          // Neither has a field with a rule.
          one("plain", PLAIN),
          fieldGroup({
            name: "parts",
            components: [PLAIN, SIZED],
            repeatable: true,
          } as never),
        ],
      }),
    ],
  });
  for (const { id } of [EDITOR, ACCOUNTANT]) {
    await userWhoMay(current, id, "read", [PAGES]);
    for (const action of ["update", "delete"]) {
      await grantTo(current, id, action, [PAGES]);
    }
  }
  const api = current.nextly as unknown as Record<string, Call>;
  const card = () => ({ rank: 7, cost: 4815, unitCost: 1623, Levy: 108 });
  await api.create({
    collection: PAGES,
    data: {
      title: "one",
      rank: 1,
      fee: 2342,
      Toll: 2342,
      Clause: "a clause",
      box: { card: card() },
      lines: [{ card: card() }],
      deep: { holder: { rank: 7, within: { card: card() } } },
      several: { cards: [{ _componentType: CARD, ...card() }] },
      keyed: { sums: { margin: 12 } },
      free: { plain: { rank: 48151623 } },
      card: { ...card(), sums: { total: 6438 } },
      holder: { rank: 7, within: { card: card() } },
      plain: { rank: 7 },
      parts: [
        { _componentType: PLAIN, rank: 7 },
        { _componentType: SIZED, size: 3 },
      ],
    },
  });
  return api;
}

/** What a call refuses, as its caller is told it; none where it answers. */
async function refusedBy(call: Promise<unknown>): Promise<Problem[]> {
  try {
    await call;
    return [];
  } catch (error) {
    const { publicData } = error as { publicData?: { errors?: Problem[] } };
    if (publicData?.errors === undefined) throw error;
    return publicData.errors.map(({ path, code }) => ({ path, code }));
  }
}
const as = (user: { id: string }, more: Doc): Doc => ({
  collection: PAGES,
  overrideAccess: false,
  user,
  ...more,
});

/** Each field holding a value the editor may not read, as a query can name it. */
const HOLDING = [
  "fee",
  "Toll",
  "toll",
  "clause",
  "box",
  "lines",
  "deep",
  "several",
  "card.cost",
  "card.unitCost",
  "card.unit_cost",
  "card.UnitCost",
  "card.Levy",
  "card.levy",
  "card.sums",
  "holder.within",
];

/** What the editor's filter, or a visitor's, is answered with. */
const REFUSED = [
  ...HOLDING.map(key => [key, "FIELD_NOT_FILTERABLE"] as const),
  // Names the field group has no field for.
  ["plain.fee", "FILTER_UNKNOWN_FIELD"],
  ["parts.fee", "FILTER_UNKNOWN_FIELD"],
] as const;

/** Everything that takes a filter from its caller. */
const ASKED: Record<string, (where: Doc) => [string, Doc]> = {
  "a list": where => ["find", { where }],
  "a count": where => ["count", { where }],
  "a grouped read": where => ["group", { where, groupBy: "rank" }],
  "a timeline": where => [
    "timeseries",
    { where, dateField: "createdAt", interval: "day" },
  ],
  "an update by query": where => [
    "update",
    { where, data: { title: "changed", _overwrite: true } },
  ],
  "a delete by query": where => ["delete", { where }],
};

describe.each(getConfiguredTestDialects())(
  "a query over fields its caller may not read (%s)",
  dialect => {
    it.each(Object.keys(ASKED))("is refused at %s", async name => {
      const api = await boot(dialect);
      for (const [key, code] of REFUSED) {
        const [call, args] = ASKED[name]({ [key]: { exists: true } });
        expect(await refusedBy(api[call](as(EDITOR, args))), key).toEqual([
          { path: `where.${key}`, code },
        ]);
      }
      // Nothing was written or taken away.
      const kept = (await api.find({ collection: PAGES })) as { items: Doc[] };
      expect(kept.items.map(entry => entry.title)).toEqual(["one"]);
    });

    it("is refused to a visitor's request", async () => {
      await boot(dialect);
      const ask = async (path: string, key: string) => {
        const response = await createDynamicHandlers().GET(
          new Request(`http://localhost/api/${path}?where[${key}][equals]=1`),
          { params: Promise.resolve({ params: path.split("/") }) }
        );
        return { status: response.status, body: await response.text() };
      };
      for (const path of ["", "/count"].map(
        end => `collections/${PAGES}/entries${end}`
      )) {
        for (const [key, code] of REFUSED) {
          const { status, body } = await ask(path, key);
          expect(status, key).toBe(400);
          expect(body, key).toContain(code);
        }
        expect((await ask(path, "card.rank")).status).toBe(200);
      }
    });

    it("is judged by an API key's own permissions", async () => {
      await boot(dialect);
      const handler = current!.getService("collectionsHandler") as unknown as {
        queryReadableProblems: (args: Doc) => Promise<Problem[]>;
      };
      const ask = (permissions?: string[]) =>
        handler.queryReadableProblems({
          collectionName: PAGES,
          overrideAccess: false,
          user: EDITOR,
          where: { keyed: { contains: "12" } },
          ...(permissions && {
            authenticatedScope: {
              actorType: "apiKey",
              permissions,
              grants: grantsNamed(permissions),
            },
          }),
        });

      // The rule asks for the right to update the pages: the editor has it, their key only if given.
      expect(await ask()).toEqual([]);
      expect(await ask([`read-${PAGES}`])).toMatchObject([
        { path: "where.keyed", code: "FIELD_NOT_FILTERABLE" },
      ]);
      expect(await ask([`read-${PAGES}`, `update-${PAGES}`])).toEqual([]);
    });

    it("is refused as a sort", async () => {
      const api = await boot(dialect);
      for (const key of HOLDING) {
        const sort = `title,-${key}`;
        expect(await refusedBy(api.find(as(EDITOR, { sort }))), sort).toEqual([
          { path: `sort.${key}`, code: "FIELD_NOT_SORTABLE" },
        ]);
      }
    });

    it("is answered for a caller the rules allow, and over fields without a rule", async () => {
      const api = await boot(dialect);
      const matching = async (user: { id: string }, where: Doc) =>
        ((await api.find(as(user, { where }))) as { items: Doc[] }).items
          .length;

      expect(await matching(ACCOUNTANT, { box: { contains: "4815" } })).toBe(1);
      expect(await matching(ACCOUNTANT, { box: { contains: "4816" } })).toBe(0);
      expect(
        await matching(ACCOUNTANT, { "card.cost": { equals: 4815 } })
      ).toBe(1);
      expect(await matching(EDITOR, { free: { contains: "48151623" } })).toBe(
        1
      );
      expect(await matching(EDITOR, { "card.rank": { equals: 7 } })).toBe(1);
      expect(await matching(EDITOR, { "holder.rank": { equals: 8 } })).toBe(0);
    });
  }
);
