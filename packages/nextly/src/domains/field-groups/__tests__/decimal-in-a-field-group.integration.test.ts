/**
 * A decimal inside a field group is read as text, so that no digit is lost,
 * and a save takes it back as it was read.
 *
 * What separates a save that does from a plausible wrong one:
 * - the text is judged as the number it writes: a text that is no plain
 *   decimal is refused with the field's name, and so is one outside the
 *   field's bounds, which are as exact as a JavaScript number;
 * - it is stored as written, never through a JavaScript number;
 * - the same value written another way ("1.25", 1.25, "1.250000") is no change:
 *   no version, nothing waiting, no conflict.
 */
import { afterEach, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineFieldGroup,
  fieldGroup,
  group,
  number,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

type Doc = Record<string, unknown>;
type Place = {
  read(draft?: boolean): Promise<Doc>;
  save(data: Doc, locale?: string): Promise<unknown>;
  versions(): Promise<number>;
};

const LONG = "1234567890123456.123456";
const decimal = (name: string, more: Doc = {}) =>
  number({
    name,
    dbType: "decimal",
    precision: 30,
    scale: 6,
    ...more,
  } as never);

const MEASURE = defineFieldGroup({
  slug: "measure",
  fields: [
    text({ name: "name" }),
    decimal("weight", { min: 0, max: 1_000_000_000_000_000_000 }),
    decimal("size"),
    decimal("length", { localized: false }),
    decimal("fine", { scale: 10 }),
    decimal("ownRate", { scale: 10, localized: true }),
    decimal("heavy", { min: 1_000_000_000_000_000_000 }),
    // Bounds whose very number SQLite reads back with digits of its own: 98765432109876.7 as
    // "98765432109876.703", past it by its digits, and 0.000986 as "0.0009859999999999999", under it.
    decimal("atMost", { max: 98765432109876.7 }),
    decimal("atLeast", { scale: 20, min: 0.000986 }),
    decimal("unit", { scale: 20, max: 1 }),
    number({ name: "pieces" }),
    // Names of two words: a column's name is written otherwise than its field's.
    decimal("unitPrice"),
    group({
      name: "packSize",
      fields: [decimal("netWeight"), decimal("unitCap", { scale: 20, max: 1 })],
    }),
    repeater({ name: "priceSteps", fields: [decimal("stepPrice")] }),
  ],
});
const PARCEL = defineFieldGroup({
  slug: "parcel",
  fields: [fieldGroup({ name: "packed", component: "measure" } as never)],
});
const FIELDS = () => [
  text({ name: "title" }),
  decimal("price"),
  fieldGroup({ name: "whole", component: "measure" } as never),
  fieldGroup({
    name: "several",
    component: "measure",
    repeatable: true,
  } as never),
  fieldGroup({ name: "parcel", component: "parcel" } as never),
];
// Made anew each time: a create writes the ids it gives into what it was handed.
const measured = () => ({
  name: "a",
  weight: 1.25,
  size: -3.5,
  length: 1.5,
  pieces: 2,
  unitPrice: 1.25,
  packSize: { netWeight: 2.75 },
  priceSteps: [{ stepPrice: 3.125 }, { stepPrice: 4.5 }],
});
const body = () => ({
  title: "t",
  price: 1.5,
  whole: measured(),
  several: [measured()],
  parcel: { packed: measured() },
  status: "published",
});

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const one = (value: unknown): Doc =>
  (Array.isArray(value) ? value[0] : value) as Doc;

describeEachDialect("a decimal in a field group", dialect => {
  async function start(
    kind: "entry" | "single",
    drafts: boolean,
    languages: boolean
  ): Promise<Place> {
    // Without drafts a save is live at once, and recorded all the same.
    const lifecycle = {
      ...(drafts
        ? { status: true, versions: { drafts: true } }
        : { versions: true }),
      ...(languages ? { localized: true } : {}),
    };
    const t = await createTestNextly({
      dialect,
      fieldGroups: [MEASURE, PARCEL],
      collections: [{ slug: "things", fields: FIELDS(), ...lifecycle }],
      singles: [{ slug: "thing", fields: FIELDS(), ...lifecycle }],
      ...(languages
        ? { localization: { locales: ["en", "de"], defaultLocale: "en" } }
        : {}),
    } as never);
    current = t;
    const api = t.nextly as unknown as Record<
      string,
      (args: Doc) => Promise<Doc>
    >;
    /** `data` as this site takes it: without drafts nothing has a status. */
    const taken = ({ status, ...data }: Doc): Doc =>
      drafts && status !== undefined ? { ...data, status } : data;
    let id = "";
    if (kind === "entry") {
      id = String(
        (
          (await api.create({ collection: "things", data: taken(body()) }))
            .item as Doc
        ).id
      );
    } else {
      await api.updateSingle({
        slug: "thing",
        data: { ...taken(body()), _overwrite: true },
      });
    }
    return {
      read: async (draft = false) =>
        kind === "entry"
          ? api.findByID({ collection: "things", id, draft, depth: 0 })
          : api.findSingle({ slug: "thing", draft, depth: 0 }),
      save: (data, locale) =>
        kind === "entry"
          ? api.update({
              collection: "things",
              id,
              data: { ...taken(data), _overwrite: true },
              ...(locale === undefined ? {} : { locale }),
            })
          : api.updateSingle({
              slug: "thing",
              data: { ...taken(data), _overwrite: true },
              ...(locale === undefined ? {} : { locale }),
            }),
      versions: async () =>
        (
          (await t.adapter.select(
            "nextly_versions" as never,
            {} as never
          )) as Doc[]
        ).filter(row => row.versionNo != null).length,
    };
  }

  /** The document as a form sends it back: everything as it was read. */
  const asRead = (d: Doc): Doc => ({
    title: d.title,
    price: d.price,
    whole: one(d.whole),
    several: d.several,
    parcel: one(d.parcel),
  });
  const rows = (d: Doc) => [
    one(d.whole),
    one(d.several),
    one(one(d.parcel).packed),
  ];
  const weights = (d: Doc) =>
    rows(d).flatMap(row => [row.weight, row.unitPrice]);
  /** The decimals in each instance's own group and repeater. */
  const within = (d: Doc) =>
    rows(d).map(row => [
      (row.packSize as Doc | null)?.netWeight,
      ...((row.priceSteps as Doc[] | null) ?? []).map(step => step.stepPrice),
    ]);
  /** A value's exact digits as a plain decimal, however it is written (`1.0e+18`, `5.000`). */
  const digitsOf = (value: unknown): string => {
    const text = String(value);
    const plain = /e/i.test(text)
      ? Number(text).toLocaleString("en-US", {
          useGrouping: false,
          maximumFractionDigits: 20,
        })
      : text;
    return plain.includes(".")
      ? plain.replace(/0+$/, "").replace(/\.$/, "")
      : plain;
  };
  /** A value as its digits, however it is written. */
  const digits = (value: unknown) =>
    String(value)
      .replace(/^0+(?=\d)/, "")
      .replace(/(\.\d*?)0+$/, "$1")
      .replace(/\.$/, "");

  const SITES = (["entry", "single"] as const).flatMap(kind =>
    [true, false].flatMap(drafts =>
      [true, false].map(languages => ({ kind, drafts, languages }))
    )
  );

  it.each(SITES)(
    "goes back as it was read, at every depth: $kind, drafts $drafts, languages $languages",
    async ({ kind, drafts, languages }) => {
      const place = await start(kind, drafts, languages);
      const first = await place.read();
      expect(weights(first).map(digits)).toEqual(Array(6).fill("1.25"));

      await place.save({ ...asRead(first), title: "new" });
      const held = await place.read(true);
      expect(held.title).toBe("new");
      expect(weights(held)).toEqual(weights(first));
      expect(within(first).map(row => row.map(Number))).toEqual(
        Array(3).fill([2.75, 3.125, 4.5])
      );
      expect(within(held)).toEqual(within(first));
      await place.save({ ...asRead(held), status: "published" });
      const live = await place.read();
      expect(live.title).toBe("new");
      expect(weights(live)).toEqual(weights(first));
      expect(within(live)).toEqual(within(first));
    },
    60_000
  );

  it.each(SITES)(
    "is no change written another way: $kind, drafts $drafts, languages $languages",
    async ({ kind, drafts, languages }) => {
      const place = await start(kind, drafts, languages);
      const first = await place.read();
      // Sent back once first: an entry's first version keeps its own decimal
      // in the driver's form, so the save after it records the number.
      await place.save(asRead(first));
      const before = await place.versions();
      for (const weight of [1.25, "1.25", "1.250000", "01.2500"]) {
        const same = { weight, unitPrice: weight };
        const sent = asRead(await place.read(true));
        await place.save({
          ...sent,
          whole: { ...(sent.whole as Doc), ...same },
          several: [{ ...one(sent.several), ...same }],
          parcel: { packed: { ...one((sent.parcel as Doc).packed), ...same } },
        });
        expect(await place.versions(), String(weight)).toBe(before);
        // What waits is what was typed, the same number.
        expect(weights(await place.read(true)).map(digits)).toEqual(
          Array(6).fill("1.25")
        );
      }
      await place.save({
        ...asRead(await place.read(true)),
        status: "published",
      });
      expect(weights(await place.read())).toEqual(weights(first));
    },
    60_000
  );

  it.each(["entry", "single"] as const)(
    "refuses a text that is no plain decimal, with the field's name: %s",
    async kind => {
      const place = await start(kind, true, false);
      const sent = asRead(await place.read());
      for (const weight of [
        "1e3",
        " 1.25",
        "1,25",
        "0x10",
        "Infinity",
        "NaN",
        "1.",
        ".5",
        "+1",
        "--1",
        "heavy",
      ]) {
        await expect(
          place.save({ ...sent, whole: { ...(sent.whole as Doc), weight } }),
          weight
        ).rejects.toMatchObject({
          code: "VALIDATION_ERROR",
          publicData: {
            errors: [
              expect.objectContaining({
                code: "INVALID_TYPE",
                message: expect.stringMatching(/weight/i),
              }),
            ],
          },
        });
      }
      // A whole number is never read as text, so it is judged as before.
      await expect(
        place.save({ ...sent, whole: { ...(sent.whole as Doc), pieces: "2" } })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    },
    60_000
  );

  it("holds a text to the field's bounds as the number it names", async () => {
    const place = await start("entry", true, false);
    const sent = asRead(await place.read());
    const save = (weight: unknown) =>
      place.save({ ...sent, whole: { ...(sent.whole as Doc), weight } });
    await expect(save("-0.000001")).rejects.toMatchObject({
      publicData: { errors: [expect.objectContaining({ code: "TOO_LOW" })] },
    });
    await expect(save("1000000000000001000")).rejects.toMatchObject({
      publicData: { errors: [expect.objectContaining({ code: "TOO_HIGH" })] },
    });
    // Nearer to the most allowed than a JavaScript number can tell. Past it by its digits, so
    // refused where the column keeps them; SQLite keeps a field group row's decimal as a
    // floating-point number, where it names, and stores, exactly the maximum.
    // (What SQLite then stores is read back below, in "judges a text past a maximum".)
    if (dialect === "sqlite") {
      await save("1000000000000000000.000001");
    } else {
      await expect(save("1000000000000000000.000001")).rejects.toMatchObject({
        publicData: { errors: [expect.objectContaining({ code: "TOO_HIGH" })] },
      });
    }
    await save("1000000000000000000");
    for (const zero of ["-0", "0", "0.000"]) await save(zero);
    // A minimum beyond what a JavaScript number may hold is checked as well.
    const heavy = (value: unknown) =>
      place.save({ ...sent, whole: { ...(sent.whole as Doc), heavy: value } });
    await expect(heavy("999999999999999000")).rejects.toMatchObject({
      publicData: { errors: [expect.objectContaining({ code: "TOO_LOW" })] },
    });
    await heavy("1000000000000000000");
  }, 60_000);

  it("saves a decimal stored exactly at its bound again untouched, and refuses one past it", async () => {
    // Without drafts, so each save is the stored row and a read gives back what the column holds.
    const place = await start("entry", false, false);
    const sent = asRead(await place.read());
    const save = (more: Doc) =>
      place.save({ ...sent, whole: { ...(sent.whole as Doc), ...more } });
    await save({ atMost: 98765432109876.7, atLeast: 0.000986 });
    const stored = one((await place.read()).whole);
    // Read back untouched and resent: taken on every database.
    await place.save({ ...asRead(await place.read()), title: "again" });
    // SQLite's own spellings of the two bounds' numbers: the same doubles, so at the bounds where
    // SQLite keeps doubles, and past them by their digits where the column keeps those.
    const spelled = {
      atMost: "98765432109876.703",
      atLeast: "0.0009859999999999999",
    };
    if (dialect === "sqlite") {
      expect(digitsOf(stored.atMost)).toBe(spelled.atMost);
      expect(digitsOf(stored.atLeast)).toBe(spelled.atLeast);
      await save(spelled);
    } else {
      expect(digitsOf(stored.atMost)).toBe("98765432109876.7");
      expect(digitsOf(stored.atLeast)).toBe("0.000986");
      await expect(save({ atMost: spelled.atMost })).rejects.toMatchObject({
        publicData: { errors: [expect.objectContaining({ code: "TOO_HIGH" })] },
      });
      await expect(save({ atLeast: spelled.atLeast })).rejects.toMatchObject({
        publicData: { errors: [expect.objectContaining({ code: "TOO_LOW" })] },
      });
    }
    // One double past each bound: refused on every database.
    await expect(save({ atMost: "98765432109876.72" })).rejects.toMatchObject({
      publicData: { errors: [expect.objectContaining({ code: "TOO_HIGH" })] },
    });
    await expect(save({ atLeast: "0.000985999999999" })).rejects.toMatchObject({
      publicData: { errors: [expect.objectContaining({ code: "TOO_LOW" })] },
    });
  }, 60_000);

  it.each(["entry", "single"] as const)(
    "publishes a held change over a row stored exactly at its bound: %s",
    async kind => {
      const place = await start(kind, true, false);
      const sent = asRead(await place.read());
      await place.save({
        ...sent,
        whole: {
          ...(sent.whole as Doc),
          atMost: 98765432109876.7,
          atLeast: 0.000986,
        },
        status: "published",
      });
      // A change to the title alone waits, over the row as stored; then it goes live, the row
      // judged as stored (SQLite reads its decimals back with digits of their own).
      await place.save({ ...asRead(await place.read()), title: "held" });
      await place.save({
        ...asRead(await place.read(true)),
        status: "published",
      });
      const live = await place.read();
      expect(live.title).toBe("held");
      expect(Number(one(live.whole).atLeast)).toBe(0.000986);
      expect(Number(one(live.whole).atMost)).toBe(98765432109876.7);
    },
    60_000
  );

  it("judges a text past a maximum by less than a JavaScript number can tell as the database stores it", async () => {
    const place = await start("entry", false, false);
    const sent = asRead(await place.read());
    const whole = sent.whole as Doc;
    const past = "1.0000000000000001";
    // The row's own decimal: SQLite stores it as the double 1, the maximum itself.
    const own = place.save({ ...sent, whole: { ...whole, unit: past } });
    if (dialect === "sqlite") {
      await own;
      expect(digitsOf(one((await place.read()).whole).unit)).toBe("1");
    } else {
      await expect(own).rejects.toMatchObject({
        publicData: { errors: [expect.objectContaining({ code: "TOO_HIGH" })] },
      });
    }
    // In the row's group, which is JSON and keeps its text on every database: refused, and the
    // stored value is unchanged.
    await expect(
      place.save({
        ...sent,
        whole: {
          ...whole,
          packSize: { ...(whole.packSize as Doc), unitCap: past },
        },
      })
    ).rejects.toMatchObject({
      publicData: { errors: [expect.objectContaining({ code: "TOO_HIGH" })] },
    });
    expect(
      (one((await place.read()).whole).packSize as Doc).unitCap ?? null
    ).toBeNull();
    // Under every database: exactly at the maximum in the group, taken and stored.
    await place.save({
      ...sent,
      whole: {
        ...whole,
        packSize: { ...(whole.packSize as Doc), unitCap: "1" },
      },
    });
    expect(
      digitsOf((one((await place.read()).whole).packSize as Doc).unitCap)
    ).toBe("1");
  }, 60_000);

  it.each([
    ["with more digits than the column keeps", 1.23456789],
    ["so small that SQLite spells it longer", 0.000986],
    ["so long that SQLite spells it longer", 98765432109876.7],
  ])(
    "holds up no other language's publish, typed %s",
    async (_, typedAs) => {
      const place = await start("entry", true, true);
      await place.save({ title: "d", status: "published" }, "de");
      const typed = asRead(await place.read(true));
      await place.save({
        ...typed,
        whole: { ...(typed.whole as Doc), length: typedAs },
      });
      // Waits beside it, begun before the shared value went live.
      await place.save({ title: "d2" }, "de");
      await place.save({
        ...asRead(await place.read(true)),
        status: "published",
      });

      const before = await place.versions();
      await place.save(asRead(await place.read(true)));
      expect(await place.versions()).toBe(before);
      await place.save({ title: "d2", status: "published" }, "de");
      expect(Number(one((await place.read()).whole).length)).toBeCloseTo(
        typedAs,
        6
      );
    },
    60_000
  );

  it("still records a text of digits beside it that changed by a character", async () => {
    const place = await start("entry", true, false);
    const put = async (name: string) => {
      const sent = asRead(await place.read(true));
      await place.save({ ...sent, whole: { ...(sent.whole as Doc), name } });
      return place.versions();
    };
    const before = await put("1.25");
    expect(await put("1.250")).toBe(before + 1);
  }, 60_000);

  it("publishes a draft by its status alone, its decimals as stored", async () => {
    const place = await start("entry", true, false);
    await place.save({ status: "draft" });
    await place.save({ status: "published" });
    const live = await place.read();
    expect(live.status).toBe("published");
    expect(weights(live).map(digits)).toEqual(Array(6).fill("1.25"));
  }, 60_000);

  it.each(["entry", "single"] as const)(
    "keeps a long number through every save, however the database spells it: %s",
    async kind => {
      const place = await start(kind, false, false);
      const sent = [0, 1, 2, 3, 4, 5, 6].flatMap(after =>
        ["123456789012345", "987654321098767", "-900719925474099"].map(all =>
          after === 0 ? all : `${all.slice(0, -after)}.${all.slice(-after)}`
        )
      );
      await place.save({
        ...asRead(await place.read()),
        several: sent.map(size => ({ ...measured(), size })),
      });
      const sizes = (d: Doc) => (d.several as Doc[]).map(row => row.size);
      const first = sizes(await place.read());
      expect(first.map(Number)).toEqual(sent.map(Number));
      const before = await place.versions();
      await place.save(asRead(await place.read()));
      expect(await place.versions()).toBe(before);
      await place.save({ ...asRead(await place.read()), title: "new" });
      expect(sizes(await place.read())).toEqual(first);
    },
    60_000
  );

  it("goes back as it was read where the database writes it with an exponent", async () => {
    const place = await start("entry", false, false);
    const put = async (data: Doc) => {
      await place.save({ ...asRead(await place.read()), ...data });
      return one((await place.read()).whole).fine;
    };
    const fine = await put({ whole: { ...measured(), fine: 0.000012 } });
    expect(Number(fine)).toBe(0.000012);
    expect(await put({ title: "new" })).toBe(fine);
    expect((await place.read()).title).toBe("new");
  }, 60_000);

  it.each(["entry", "single"] as const)(
    "goes back as it was read where each language has its own: %s",
    async kind => {
      const place = await start(kind, false, true);
      const rates = ["98765432109876.7", "-0.0000012"];
      for (const ownRate of rates) {
        const sent = asRead(await place.read());
        await place.save({
          ...sent,
          whole: { ...(sent.whole as Doc), ownRate },
        });
        const read = one((await place.read()).whole).ownRate;
        expect(Number(read)).toBe(Number(ownRate));
        await place.save({ ...asRead(await place.read()), title: "new" });
        expect(one((await place.read()).whole).ownRate).toBe(read);
      }
    },
    60_000
  );

  it.skipIf(dialect === "sqlite")(
    "stores every digit of a long decimal, and a change in its last",
    async () => {
      const place = await start("entry", true, false);
      const put = async (weight: string) => {
        const sent = asRead(await place.read(true));
        await place.save({
          ...sent,
          whole: { ...(sent.whole as Doc), weight },
          status: "published",
        });
        return one((await place.read()).whole).weight;
      };
      expect(await put(LONG)).toBe(LONG);
      const before = await place.versions();
      const other = LONG.replace(/6$/, "7");
      expect(Number(other)).toBe(Number(LONG));
      expect(await put(other)).toBe(other);
      expect(await place.versions()).toBe(before + 1);
    },
    60_000
  );
});
