/**
 * A save leaves the passwords in the data object it is given unchanged, so one object can be saved
 * to several documents, or again to the same one, and each save stores what the object says. The
 * same inside one save: a row, a group or a field group that stands at two places, given there or
 * put there by a hook, is stored at each as what it says.
 *
 * For a Single and a collection entry, by every door that takes an object from server code, except
 * a create on the caller's own transaction, whose object becomes the stored row.
 */
import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { verifyPassword } from "../../../auth/password";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  password,
  repeater,
  text,
} from "../../../config";
import { getEventBus } from "../../../events/event-bus";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

const SITE = "sldg_site";
const DOORS = "sldg_doors";
const LOCKBOX = "sldg_lockbox";

type Doc = Record<string, unknown>;

let current: TestNextly | undefined;
/** What the next save's hooks do with the object they are handed. */
let hooked: { beforeChange?(data: Doc): void; afterChange?(data: Doc): void } =
  {};
afterEach(async () => {
  hooked = {};
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

const fields = () => [
  text({ name: "title" }),
  group({
    name: "door",
    fields: [text({ name: "label" }), password({ name: "doorcode" })],
  }),
  repeater({
    name: "lockers",
    fields: [text({ name: "holder" }), password({ name: "pin" })],
  }),
  fieldGroup({ name: "lockbox", component: LOCKBOX }),
  fieldGroup({ name: "crates", component: LOCKBOX, repeatable: true }),
  ...["front", "rear"].map(name =>
    group({
      name,
      fields: [
        text({ name: "label" }),
        password({ name: "doorcode" }),
        fieldGroup({ name: "crate", component: LOCKBOX }),
      ],
    })
  ),
];

const access = {
  read: () => true,
  update: () => true,
  publish: () => true,
  unpublish: () => true,
};
const hooks = {
  beforeChange: [
    ({ data }: { data?: unknown }) => {
      hooked.beforeChange?.(data as Doc);
      return data;
    },
  ],
  afterChange: [
    ({ data }: { data?: unknown }) => hooked.afterChange?.(data as Doc),
  ],
};

async function boot(
  dialect: TestDialect,
  keepsDrafts = false
): Promise<TestNextly> {
  const versions = keepsDrafts
    ? { status: true, versions: { drafts: true } }
    : { versions: true };
  return (current = await createTestNextly({
    dialect,
    fieldGroups: [
      defineFieldGroup({
        slug: LOCKBOX,
        fields: [text({ name: "plate" }), password({ name: "boxcode" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: SITE,
        access,
        hooks,
        ...versions,
        fields: fields(),
      } as never),
    ],
    collections: [
      defineCollection({
        slug: DOORS,
        access: { ...access, create: () => true },
        hooks,
        ...versions,
        fields: fields(),
      } as never),
    ],
  }));
}

const trusted = { overrideAccess: true } as never;

async function made(t: TestNextly, collection: string, data: Doc) {
  const { item } = (await t.nextly.create({
    collection,
    overrideAccess: true,
    data,
  } as never)) as unknown as { item: { id: string | number } };
  return String(item.id);
}

/** Two entries, each with codes of its own. */
const twoDoors = async (t: TestNextly) => [
  await made(t, DOORS, first("one")),
  await made(t, DOORS, first("two")),
];

/** Made anew for each document. */
const first = (whose: string): Doc => ({
  title: whose,
  door: { label: "door", doorcode: `door-code-${whose}` },
  lockers: [
    { holder: "Ana", pin: `ana-pin-${whose}` },
    { holder: "Bo", pin: `bo-pin-${whose}` },
  ],
  lockbox: { plate: "plate", boxcode: `box-code-${whose}` },
});

const read = (value: unknown): unknown =>
  typeof value === "string" && /^[[{]/.test(value) ? JSON.parse(value) : value;

/** The stored field groups under `plate`: a text is kept per language, in a table beside theirs. */
async function boxesOf(t: TestNextly, plate: string) {
  const texts = await t.adapter.executeQuery<Doc>(
    `SELECT _parent, plate FROM fg_${LOCKBOX}_locales`
  );
  const under = new Set(
    texts.filter(text => text.plate === plate).map(text => text._parent)
  );
  return (await t.adapter.select<Doc>(`fg_${LOCKBOX}`)).filter(box =>
    under.has(box.id)
  );
}

/** The codes stored in the group and the repeater's rows of one stored row. */
async function codesOf(t: TestNextly, table: string, id?: string) {
  const row = (await t.adapter.select<Doc>(table)).find(
    one => id === undefined || String(one.id) === id
  );
  const door = read(row?.door) as Doc | undefined;
  const lockers = read(row?.lockers) as Doc[] | undefined;
  return {
    door: String(door?.doorcode),
    lockers: (lockers ?? []).map(locker => String(locker.pin)),
  };
}

/** Whether the document holds these codes, each stored of the plain text. */
async function holds(
  t: TestNextly,
  table: string,
  id: string | undefined,
  whose: string
) {
  const codes = await codesOf(t, table, id);
  return {
    door: await verifyPassword(`door-code-${whose}`, codes.door),
    lockers: await Promise.all(
      [`ana-pin-${whose}`, `bo-pin-${whose}`].map((pin, at) =>
        verifyPassword(pin, String(codes.lockers[at]))
      )
    ),
  };
}
const ALL = { door: true, lockers: [true, true] };

/** One object with no code in it, and one with new codes. */
const without = () => ({
  door: { label: "new label" },
  lockers: [{ holder: "Ana" }, { holder: "Bo" }],
  _overwrite: true,
});
const withNew = () => ({
  door: { label: "new label", doorcode: "door-code-new" },
  lockers: [
    { holder: "Ana", pin: "ana-pin-new" },
    { holder: "Bo", pin: "bo-pin-new" },
  ],
  _overwrite: true,
});

type Write = [string, (t: TestNextly, data: Doc) => Promise<unknown>];
type Save = (t: TestNextly, ids: string[], data: Doc) => Promise<unknown>;
const ENTRY_DOORS: [string, Save][] = [
  [
    "one update after the other",
    async (t, ids, data) => {
      for (const id of ids) {
        await t.nextly.update({
          collection: DOORS,
          id,
          overrideAccess: true,
          data,
        } as never);
      }
    },
  ],
  [
    "an update of several ids",
    (t, ids, data) =>
      t.getService("collectionsHandler").bulkUpdateEntries({
        collectionName: DOORS,
        ids,
        data,
        overrideAccess: true,
      }),
  ],
  [
    "a batch of rows",
    (t, ids, data) =>
      t.getService("collectionService").updateMany(
        DOORS,
        ids.map(id => ({ id, data })),
        trusted
      ),
  ],
  [
    "updates on the caller's transaction",
    (t, ids, data) => {
      const service = t.getService("collectionService");
      return service.withTransaction(async tx => {
        for (const id of ids) {
          await service.updateEntryInTransaction(tx, DOORS, id, data, trusted);
        }
      });
    },
  ],
];

const CREATE_DOORS: [string, (t: TestNextly, data: Doc) => Promise<unknown>][] =
  [
    [
      "one create after the other",
      async (t, data) => {
        await made(t, DOORS, data);
        await made(t, DOORS, data);
      },
    ],
    [
      "a batch of rows",
      (t, data) =>
        t
          .getService("collectionService")
          .createMany(DOORS, [data, data], trusted),
    ],
  ];

describe.each(getConfiguredTestDialects())(
  "a save leaves the passwords it is given unchanged (integration, %s)",
  dialect => {
    describe("one object saved to two entries", () => {
      it.each(ENTRY_DOORS)(
        "leaves each entry the codes it had where the object has none, by %s",
        async (_door, save) => {
          const t = await boot(dialect);
          const ids = await twoDoors(t);

          await save(t, ids, without());

          expect(await holds(t, `dc_${DOORS}`, ids[0], "one")).toEqual(ALL);
          expect(await holds(t, `dc_${DOORS}`, ids[1], "two")).toEqual(ALL);
        },
        90_000
      );

      it.each(ENTRY_DOORS)(
        "gives each entry the codes the object has, by %s",
        async (_door, save) => {
          const t = await boot(dialect);
          const ids = await twoDoors(t);

          await save(t, ids, withNew());

          for (const id of ids) {
            expect(await holds(t, `dc_${DOORS}`, id, "new")).toEqual(ALL);
          }
        },
        90_000
      );

      it.each(CREATE_DOORS)(
        "gives each new entry the codes the object has, by %s",
        async (_door, create) => {
          const t = await boot(dialect);

          await create(t, first("new"));

          const rows = await t.adapter.select<Doc>(`dc_${DOORS}`);
          expect(rows).toHaveLength(2);
          for (const { id } of rows) {
            expect(await holds(t, `dc_${DOORS}`, String(id), "new")).toEqual(
              ALL
            );
          }
          const boxes = await boxesOf(t, "plate");
          expect(boxes).toHaveLength(2);
          for (const { boxcode } of boxes) {
            expect(await verifyPassword("box-code-new", String(boxcode))).toBe(
              true
            );
          }
        },
        90_000
      );
    });

    describe("one object saved twice to a Single", () => {
      const save = (t: TestNextly, data: Doc) =>
        t.nextly.updateSingle({
          slug: SITE,
          overrideAccess: true,
          data,
        } as never);

      it.each([
        ["keeps the codes it had where the object has none", without, "one"],
        ["has the codes the object has", withNew, "new"],
      ] as const)(
        "%s",
        async (_what, object, whose) => {
          const t = await boot(dialect);
          await save(t, { ...first("one"), _overwrite: true });
          const data = object();

          await save(t, data);
          await save(t, data);

          expect(await holds(t, `single_${SITE}`, undefined, whose)).toEqual(
            ALL
          );
        },
        90_000
      );
    });

    describe.each(["an entry", "a Single"] as const)(
      "one object given at two places of a save, for %s",
      kind => {
        const table = kind === "an entry" ? `dc_${DOORS}` : `single_${SITE}`;
        const side = (whose: string) => ({
          label: "side",
          doorcode: `side-code-${whose}`,
          crate: { plate: "crate", boxcode: `crate-code-${whose}` },
        });
        /** A document whose two sides and two rows each hold codes of their own. */
        async function document(t: TestNextly) {
          const start = {
            title: "start",
            front: side("front"),
            rear: side("rear"),
            lockers: [
              { holder: "Same", pin: "pin-first" },
              { holder: "Same", pin: "pin-second" },
            ],
          };
          const id = await made(t, DOORS, start);
          const save = (data: Doc) =>
            kind === "an entry"
              ? t.nextly.update({
                  collection: DOORS,
                  id,
                  overrideAccess: true,
                  data: { ...data, _overwrite: true },
                } as never)
              : t.nextly.updateSingle({
                  slug: SITE,
                  overrideAccess: true,
                  data: { ...data, _overwrite: true },
                } as never);
          if (kind === "a Single") await save(start);
          return save;
        }
        const storedOf = async (t: TestNextly, name: string) =>
          read((await t.adapter.select<Doc>(table))[0]?.[name]);
        const fits = (code: string, stored: unknown) =>
          verifyPassword(code, String(stored));

        it("stores a new code at each", async () => {
          const t = await boot(dialect);
          const save = await document(t);
          const both = side("new");
          const row = { holder: "Same", pin: "pin-new" };
          const crate = { plate: "listed", boxcode: "listed-code" };

          await save({
            front: both,
            rear: both,
            lockers: [row, row],
            crates: [crate, crate],
          });

          for (const name of ["front", "rear"]) {
            const stored = (await storedOf(t, name)) as Doc;
            expect(await fits("side-code-new", stored.doorcode)).toBe(true);
            expect(
              await fits("crate-code-new", (stored.crate as Doc).boxcode)
            ).toBe(true);
          }
          const rows = (await storedOf(t, "lockers")) as Doc[];
          expect(rows).toHaveLength(2);
          expect(rows[0].id).not.toBe(rows[1].id);
          for (const { pin } of rows) {
            expect(await fits("pin-new", pin)).toBe(true);
          }
          const crates = await boxesOf(t, "listed");
          expect(crates).toHaveLength(2);
          for (const { boxcode } of crates) {
            expect(await fits("listed-code", boxcode)).toBe(true);
          }
        }, 90_000);

        it("stores a new code at each where a hook puts the object there", async () => {
          const t = await boot(dialect);
          const save = await document(t);
          hooked = {
            beforeChange: data => {
              const both = side("hook");
              const row = { holder: "Same", pin: "pin-hook" };
              Object.assign(data, {
                front: both,
                rear: both,
                lockers: [row, row],
              });
            },
          };

          await save({ title: "with a hook" });

          for (const name of ["front", "rear"]) {
            const stored = (await storedOf(t, name)) as Doc;
            expect(await fits("side-code-hook", stored.doorcode)).toBe(true);
            expect(
              await fits("crate-code-hook", (stored.crate as Doc).boxcode)
            ).toBe(true);
          }
          const rows = (await storedOf(t, "lockers")) as Doc[];
          expect(rows).toHaveLength(2);
          expect(rows[0].id).not.toBe(rows[1].id);
          for (const { pin } of rows) {
            expect(await fits("pin-hook", pin)).toBe(true);
          }
        }, 90_000);

        it.each([
          ["leaves each the code it had where the object has none", false],
          [
            "leaves each the code it had where a hook puts one with none there",
            true,
          ],
        ])(
          "%s",
          async (_what, byHook) => {
            const t = await boot(dialect);
            const save = await document(t);
            const both = { label: "side", crate: { plate: "crate" } };
            const row = { holder: "Same" };
            const twice = { front: both, rear: both, lockers: [row, row] };
            if (byHook) {
              hooked = {
                beforeChange: data => void Object.assign(data, twice),
              };
            }

            await save(byHook ? { title: "with a hook" } : twice);

            for (const name of ["front", "rear"]) {
              const stored = (await storedOf(t, name)) as Doc;
              expect(await fits(`side-code-${name}`, stored.doorcode)).toBe(
                true
              );
              expect(
                await fits(`crate-code-${name}`, (stored.crate as Doc).boxcode)
              ).toBe(true);
            }
            const [one, two] = (await storedOf(t, "lockers")) as Doc[];
            expect(await fits("pin-first", one.pin)).toBe(true);
            expect(await fits("pin-second", two.pin)).toBe(true);
          },
          90_000
        );
      }
    );

    it("keeps the codes through two restores of one version", async () => {
      // A version is restored only where the content keeps drafts.
      const t = await boot(dialect, true);
      const [id] = await twoDoors(t);
      await t.nextly.update({
        collection: DOORS,
        id,
        overrideAccess: true,
        data: without(),
      } as never);
      for (let time = 0; time < 2; time++) {
        await t.nextly.versions.restore({
          collection: DOORS,
          id,
          versionNo: 1,
          overrideAccess: true,
          _overwrite: true,
        } as never);
      }
      expect(await holds(t, `dc_${DOORS}`, id, "one")).toEqual(ALL);
    }, 90_000);

    // Such a document keeps no held draft (`draft-split-eligibility`), so every save is live.
    // An entry's hooks after the save are handed its row as it is stored, a Single's its document.
    it.each<["an entry" | "a Single", string]>([
      ["an entry", "the stored code"],
      ["a Single", "no code"],
    ])(
      "hands the hooks after the save of %s %s, and none to its events, history or answer",
      async kind => {
        const t = await boot(dialect);
        const id = await made(t, DOORS, first("one"));
        const single = (data: Doc) =>
          t.nextly.updateSingle({
            slug: SITE,
            overrideAccess: true,
            data: { ...data, _overwrite: true },
          } as never);
        if (kind === "a Single") await single(first("one"));
        const told: Doc[] = [];
        hooked = { afterChange: data => void told.push(data) };
        const emitted = vi.spyOn(getEventBus(), "emit");
        const codes = {
          door: { label: "new", doorcode: "door-code-new" },
          front: { crate: { plate: "crate", boxcode: "crate-code-new" } },
          lockbox: { plate: "plate", boxcode: "box-code-new" },
        };

        const answer = await (kind === "a Single"
          ? single(codes)
          : t.nextly.update({
              collection: DOORS,
              id,
              overrideAccess: true,
              data: { ...codes, _overwrite: true },
            } as never));

        expect(told).toHaveLength(1);
        const door = read(told[0].door) as Doc;
        if (kind === "a Single") {
          expect(door).toEqual({ label: "new" });
        } else {
          expect(
            await verifyPassword("door-code-new", String(door.doorcode))
          ).toBe(true);
        }
        const show = (value: unknown) =>
          inspect(value, { depth: Infinity, maxStringLength: Infinity });
        const handedOn = show([
          answer,
          emitted.mock.calls,
          await t.adapter.select("nextly_events"),
          await t.adapter.select("nextly_versions"),
        ]);
        expect(handedOn).toContain("new");
        expect(handedOn).not.toMatch(/\$2[aby]\$/);
        expect(show(told) + handedOn).not.toMatch(
          /door-code-new|crate-code-new|box-code-new/
        );
      },
      90_000
    );

    it.each([
      ["a create", (t, data) => made(t, DOORS, data)],
      ...ENTRY_DOORS.map(
        ([name, save]): Write => [
          name,
          async (t, data) =>
            save(t, [await made(t, DOORS, first("one"))], data),
        ]
      ),
      [
        "an update of a Single",
        (t, data) =>
          t.nextly.updateSingle({
            slug: SITE,
            overrideAccess: true,
            data,
          } as never),
      ],
    ] as Write[])(
      "leaves the passwords in the object as they were given, by %s",
      async (_write, write) => {
        const t = await boot(dialect);
        const object = () => ({
          door: { label: "door", doorcode: "door-code-new" },
          lockers: [{ holder: "Ana" }, { holder: "Bo", pin: "bo-pin-new" }],
          // Its field names one field group, which it is whatever type it claims.
          lockbox: {
            _componentType: "another",
            plate: "plate",
            boxcode: "box-code-new",
          },
          crates: [{ plate: "listed", boxcode: "listed-code" }],
          front: { crate: { plate: "crate", boxcode: "crate-code" } },
          _overwrite: true,
        });
        const data = object();

        await write(t, data);

        const passwords = (of: ReturnType<typeof object>) => [
          of.door.doorcode,
          of.lockers.map(row => row.pin),
          of.lockbox.boxcode,
          of.crates.map(crate => crate.boxcode),
          of.front.crate.boxcode,
        ];
        expect(passwords(data)).toEqual(passwords(object()));
      },
      90_000
    );
  }
);
