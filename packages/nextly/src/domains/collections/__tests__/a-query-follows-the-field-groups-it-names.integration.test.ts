/**
 * A filter or a sort is judged by everything the field it names holds: its groups and repeaters,
 * and the field groups placed in them, at any depth. One that ends on a password, or passes over a
 * field holding one, is refused at every read and at every write by query, on every configured
 * dialect, and so is one naming a field the field group doesn't have. One over fields that hold no
 * password is answered.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  number,
  password,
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

const PAGES = "qfg_pages";
const CARD = "qfg_card";
const PLAIN = "qfg_plain";
const SIZED = "qfg_sized";
const OUTER = "qfg_outer";
const EDITOR = { id: "qfg-editor" };

let current: TestNextly | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

const one = (name: string, component: string) =>
  fieldGroup({ name, component } as never);

async function boot(dialect: TestDialect): Promise<Record<string, Call>> {
  current = await createTestNextly({
    dialect,
    seedPublic: true,
    fieldGroups: [
      defineFieldGroup({
        slug: CARD,
        fields: [
          number({ name: "rank" }),
          password({ name: "pin" }),
          password({ name: "backupPin" }),
          group({ name: "keys", fields: [password({ name: "spare" })] }),
        ],
      }),
      defineFieldGroup({
        slug: PLAIN,
        fields: [number({ name: "rank" }), text({ name: "label" })],
      }),
      defineFieldGroup({ slug: SIZED, fields: [number({ name: "size" })] }),
      defineFieldGroup({ slug: OUTER, fields: [one("card", CARD)] }),
    ],
    collections: [
      defineCollection({
        slug: PAGES,
        access: { read: () => true },
        fields: [
          text({ name: "title" }),
          number({ name: "rank" }),
          password({ name: "code" }),
          text({ name: "label", localized: false }),
          group({ name: "box", fields: [one("card", CARD)] }),
          repeater({ name: "lines", fields: [one("card", CARD)] }),
          group({ name: "deep", fields: [one("holder", OUTER)] }),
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
          group({
            name: "free",
            fields: [number({ name: "rank" }), one("plain", PLAIN)],
          }),
          one("card", CARD),
          // Neither holds a password.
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
  await userWhoMay(current, EDITOR.id, "read", [PAGES]);
  for (const action of ["update", "delete"]) {
    await grantTo(current, EDITOR.id, action, [PAGES]);
  }
  const api = current.nextly as unknown as Record<string, Call>;
  const card = () => ({ rank: 7, pin: "a pin", backupPin: "b pin" });
  await api.create({
    collection: PAGES,
    data: {
      title: "one",
      rank: 1,
      code: "a code",
      label: "of the entry",
      box: { card: card() },
      lines: [{ card: card() }],
      deep: { holder: { card: card() } },
      several: { cards: [{ _componentType: CARD, ...card() }] },
      free: { rank: 48151623, plain: { rank: 7 } },
      card: { ...card(), keys: { spare: "c pin" } },
      plain: { rank: 7, label: "of the group" },
      parts: [
        { _componentType: PLAIN, rank: 7, label: "of the group" },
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
const asEditor = (more: Doc): Doc => ({
  collection: PAGES,
  overrideAccess: false,
  user: EDITOR,
  ...more,
});

/** Each field holding a password, as a query can name it. */
const HOLDING = [
  "code",
  "box",
  "lines",
  "deep",
  "several",
  "card.pin",
  "card.backupPin",
  "card.backup_pin",
  "card.BackupPin",
  "card.keys",
];

/** Names the field group has no field for. */
const UNKNOWN_THERE = [
  "plain.code",
  "plain.box",
  "plain.createdBy",
  "parts.code",
  "parts.box",
];

/** What an untrusted caller's filter on each of those fields is answered with. */
const REFUSED = [
  ...HOLDING.map(key => [key, "FIELD_NOT_FILTERABLE"] as const),
  ...UNKNOWN_THERE.map(key => [key, "FILTER_UNKNOWN_FIELD"] as const),
];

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
  "a query over fields that hold a password (%s)",
  dialect => {
    it.each(Object.keys(ASKED))("is refused at %s", async name => {
      const api = await boot(dialect);
      for (const [key, code] of REFUSED) {
        const [call, args] = ASKED[name]({ [key]: { contains: "a" } });
        expect(await refusedBy(api[call](asEditor(args))), key).toEqual([
          { path: `where.${key}`, code },
        ]);
      }
      // Nothing was written or taken away.
      const kept = (await api.find({ collection: PAGES })) as { items: Doc[] };
      expect(kept.items.map(entry => entry.title)).toEqual(["one"]);
    });

    it("is refused to a visitor's request", async () => {
      await boot(dialect);
      const ask = async (path: string, key: string, compared: string) => {
        const response = await createDynamicHandlers().GET(
          new Request(
            `http://localhost/api/${path}?where[${key}][${compared}]=1`
          ),
          { params: Promise.resolve({ params: path.split("/") }) }
        );
        return { status: response.status, body: await response.text() };
      };
      for (const path of ["", "/count"].map(
        end => `collections/${PAGES}/entries${end}`
      )) {
        for (const [key, code] of REFUSED) {
          const { status, body } = await ask(path, key, "contains");
          expect(status, key).toBe(400);
          expect(body, key).toContain(code);
        }
        expect((await ask(path, "rank", "equals")).status).toBe(200);
      }
    });

    it("is refused whatever compares the value, and at any depth of the filter", async () => {
      const api = await boot(dialect);
      for (const compared of [
        { equals: "a" },
        { like: "a" },
        { greater_than: "a" },
        { in: ["a"] },
        { exists: true },
      ]) {
        const where = { and: [{ or: [{ box: compared }] }] };
        expect(
          await refusedBy(api.find(asEditor({ where }))),
          JSON.stringify(compared)
        ).toEqual([{ path: "where.box", code: "FIELD_NOT_FILTERABLE" }]);
      }
    });

    it("is refused as a sort, in either direction and beside another field", async () => {
      const api = await boot(dialect);
      for (const key of HOLDING) {
        for (const sort of [key, `-${key}`, `title,${key}`]) {
          expect(await refusedBy(api.find(asEditor({ sort }))), sort).toEqual([
            { path: `sort.${key}`, code: "FIELD_NOT_SORTABLE" },
          ]);
        }
      }
    });

    it("is answered where what it names holds none, a field beside a password too", async () => {
      const api = await boot(dialect);
      const matching = async (where: Doc) =>
        ((await api.find(asEditor({ where }))) as { items: Doc[] }).items
          .length;

      expect(await matching({ free: { contains: "48151623" } })).toBe(1);
      expect(await matching({ free: { contains: "48151624" } })).toBe(0);
      expect(await matching({ "card.rank": { equals: 7 } })).toBe(1);
      expect(await matching({ "card.rank": { equals: 8 } })).toBe(0);
      // Of several kinds, the ones that have the field are asked.
      expect(await matching({ "parts.size": { equals: 3 } })).toBe(1);
      expect(await matching({ "parts.size": { equals: 4 } })).toBe(0);
      expect(await matching({ "parts._componentType": SIZED })).toBe(1);
      expect(await refusedBy(api.find(asEditor({ sort: "free" })))).toEqual([]);
    });

    it("is answered to a trusted caller, unless it asks for the field rules", async () => {
      const api = await boot(dialect);
      const trusted = { collection: PAGES, overrideAccess: true };
      for (const key of ["code", "box", "card.pin"]) {
        const where = { [key]: { contains: "$2" } };
        const { items } = (await api.find({ ...trusted, where })) as {
          items: Doc[];
        };
        expect(items, key).toHaveLength(1);
      }

      const handler = current!.getService("collectionsHandler") as unknown as {
        queryReadableProblems: (args: Doc) => Promise<Problem[]>;
      };
      expect(
        await handler.queryReadableProblems({
          collectionName: PAGES,
          overrideAccess: true,
          enforceFieldAccess: true,
          where: { box: { contains: "a" } },
        })
      ).toMatchObject([{ path: "where.box", code: "FIELD_NOT_FILTERABLE" }]);
    });

    // A known fault: it should answer by that text.
    it("fails on a field group's translatable text", async () => {
      const api = await boot(dialect);
      for (const key of ["plain.label", "parts.label"]) {
        for (const text of ["of the entry", "of the group"]) {
          await expect(
            api.find(asEditor({ where: { [key]: { equals: text } } })),
            key
          ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
        }
      }
    });

    it("looks up the field groups of the fields it names, and no others", async () => {
      await boot(dialect);
      const handler = current!.getService("collectionsHandler") as unknown as {
        queryReadableProblems: (args: Doc) => Promise<Problem[]>;
      };
      const looked = vi.spyOn(
        current!.getService("fieldGroupDataService") as unknown as {
          getComponentFields: (slug: string) => Promise<unknown>;
        },
        "getComponentFields"
      );
      const ask = async (where: Doc) => {
        looked.mockClear();
        await handler.queryReadableProblems({
          collectionName: PAGES,
          overrideAccess: false,
          user: EDITOR,
          where,
        });
        return [...new Set(looked.mock.calls.map(([slug]) => slug))].sort();
      };

      expect(await ask({ title: { equals: "one" } })).toEqual([]);
      expect(await ask({ free: { contains: "7" } })).toEqual([PLAIN]);
      expect(await ask({ deep: { contains: "7" } })).toEqual([CARD, OUTER]);
    });
  }
);
