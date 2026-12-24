/**
 * A decimal written as its text is the number it names, wherever a decimal is judged.
 *
 * A decimal column is exact, so its value may come back as text: from a read, from a version that
 * holds what a read gave, or from a group an earlier release or an import stored that way, which a
 * save then sends back. Refused, such a text stopped every save of the document, and every restore
 * of a version holding one. So:
 *
 * - a version holding a decimal restores;
 * - text stored in an inline group is taken back by every save, and stored as the number it names
 *   on the next save that writes it, where that number is exactly the text; a longer decimal stays
 *   text, never rounded;
 * - only the strict spelling is a decimal's text: an optional sign, digits, an optional fraction.
 *   An empty or padded text, an exponent, a comma, NaN or Infinity is refused, as before;
 * - its bounds and its column's digits are judged on the number, as for a number;
 * - a field its writer may not change is compared by its digits: the same number written as text is
 *   no change, and one differing only in a last digit no JavaScript number holds still is.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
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
import {
  documentRequests,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";

const NOTES = "dtn_notes";
const LOCKED = "dtn_locked";
const HOME = "dtn_home";
/** More digits than a JavaScript number holds: 1234567890123456.1234 reads as ...456.1 as a number. */
const LONG = "1234567890123456.1234";
const LONG_NEXT = "1234567890123456.1235";

const decimal = (name: string, more: Record<string, unknown> = {}) =>
  number({
    name,
    dbType: "decimal",
    precision: 12,
    scale: 3,
    ...more,
  } as never);
const fields = () => [
  text({ name: "title" }),
  decimal("score", { min: -1000, max: 1000 }),
  group({
    name: "geo",
    fields: [
      decimal("latitude", { precision: 10, scale: 6 }),
      decimal("longitude", { precision: 10, scale: 6 }),
    ],
  }),
  repeater({ name: "steps", fields: [decimal("price")] }),
  group({
    name: "exact",
    fields: [decimal("amount", { precision: 20, scale: 4 })],
  }),
  fieldGroup({ name: "box", component: "dtn_box" } as never),
];

describeEachDialect("a decimal written as its text", dialect => {
  let t: TestNextly;
  let by: Awaited<ReturnType<typeof documentRequests>>;
  let made = 0;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      fieldGroups: [
        defineFieldGroup({ slug: "dtn_box", fields: [decimal("amount")] }),
      ],
      collections: [
        defineCollection({
          slug: NOTES,
          status: true,
          versions: { drafts: true },
          fields: fields(),
        }),
        defineCollection({
          slug: LOCKED,
          status: true,
          versions: { drafts: true },
          fields: [
            text({ name: "title" }),
            // Nobody may change it once it is written.
            decimal("big", {
              precision: 20,
              scale: 4,
              access: { update: () => false },
            }),
          ],
        }),
      ],
      singles: [
        defineSingle({
          slug: HOME,
          status: true,
          versions: { drafts: true },
          fields: fields(),
        }),
      ],
    });
    await superAdminUser(t, "dtn-maker");
    by = await documentRequests(t, "dtn-maker");
  }, 120_000);

  afterAll(async () => {
    await t?.destroy();
  });

  const tableOf = async (slug: string) =>
    (
      await (
        t.getService("collectionRegistryService") as unknown as {
          getCollectionBySlug(s: string): Promise<{ tableName: string }>;
        }
      ).getCollectionBySlug(slug)
    ).tableName;

  /** The document at `path`, as a read answers it. */
  const read = async (path: string, more = "") =>
    (await by.ok(
      by.send("GET", more === "" ? path : `${path}?${more}`)
    )) as Doc;
  /** A save of `body` over `path`, overwriting whatever moved meanwhile. */
  const save = (path: string, body: Doc) =>
    by.send("PATCH", path, { ...body, _overwrite: true });

  /** A published note holding each kind of decimal; its address. */
  async function note(): Promise<string> {
    const created = await by.ok(
      by.send("POST", `collections/${NOTES}/entries`, {
        title: `note ${++made}`,
        score: 5,
        geo: { latitude: 39.114593, longitude: -108.614287 },
        steps: [{ price: 2.5 }],
        exact: { amount: 1.25 },
        status: "published",
      })
    );
    return `collections/${NOTES}/entries/${String(created.id)}`;
  }

  /** What `path`'s versions are, oldest first. */
  async function versionsOf(path: string): Promise<number[]> {
    const { json } = await by.send("GET", `${path}/versions?limit=50`);
    return ((json.items ?? json.data) as Doc[])
      .map(v => Number(v.versionNo))
      .filter(n => Number.isFinite(n))
      .sort((a, b) => a - b);
  }

  it("restores an entry's version that holds a decimal", async () => {
    const path = await note();
    await by.ok(save(path, { score: 7.5, status: "published" }));
    const [first] = await versionsOf(path);
    const restored = await by.send(
      "POST",
      `${path}/versions/${first}/restore`,
      {
        _overwrite: true,
      }
    );
    expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(300);
    expect((await read(path, "draft=1")).score).toBe(5);
  });

  it("restores a Single's version that holds a decimal", async () => {
    const path = `singles/${HOME}`;
    await by.ok(save(path, { score: 5, status: "published" }));
    await by.ok(save(path, { score: 7.5, status: "published" }));
    const [first] = await versionsOf(path);
    const restored = await by.send(
      "POST",
      `${path}/versions/${first}/restore`,
      {
        _overwrite: true,
      }
    );
    expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(300);
  });

  it("takes back the text stored in an inline group, and stores it as its number on the next save that writes it", async () => {
    const path = await note();
    const id = path.split("/").pop() as string;
    // As an earlier release or an import left it: the group's decimals stored as text.
    await t.adapter.update(
      await tableOf(NOTES),
      {
        // As the write stores a JSON column, on every dialect: its encoded text.
        geo: JSON.stringify({
          latitude: "39.114593",
          longitude: "-108.614287",
        }),
        steps: JSON.stringify([{ id: "s1", price: "2.500" }]),
      } as never,
      { and: [{ column: "id", op: "=", value: id }] } as never
    );
    const seeded = await read(path);
    expect((seeded.geo as Doc).latitude).toBe("39.114593");

    // A save that does not send the group, held and published.
    await by.ok(save(path, { title: "held" }));
    await by.ok(save(path, { title: "live", status: "published" }));

    // The admin's save: the whole document as it was read, the group's text included.
    const asSent = await read(path);
    const { id: _id, createdAt: _c, updatedAt: _u, ...asRead } = asSent;
    await by.ok(save(path, { ...asRead, title: "saved", status: "published" }));
    const healed = await read(path);
    expect(healed.geo).toEqual({ latitude: 39.114593, longitude: -108.614287 });
    expect((healed.steps as Doc[])[0]?.price).toBe(2.5);

    // A version taken while the group still held text restores too.
    const [first] = await versionsOf(path);
    const restored = await by.send(
      "POST",
      `${path}/versions/${first}/restore`,
      {
        _overwrite: true,
      }
    );
    expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(300);
  });

  it("keeps a group's decimal no JavaScript number holds exactly as its text", async () => {
    const path = await note();
    await by.ok(save(path, { exact: { amount: LONG }, status: "published" }));
    expect(((await read(path)).exact as Doc).amount).toBe(LONG);
  });

  for (const [spelling, written] of [
    ["padded", " 5"],
    ["padded after", "5 "],
    ["an exponent", "5e2"],
    // As SQLite spells a small decimal it reads back: a field group row's own decimal only.
    ["an exponent as SQLite reads one back", "1.2e-05"],
    ["a comma", "5,5"],
    ["NaN", "NaN"],
    ["Infinity", "Infinity"],
    ["a trailing point", "5."],
    ["no digits before the point", ".5"],
  ] as const) {
    it(`refuses a decimal written as ${spelling}, at the top and in a group`, async () => {
      const path = await note();
      for (const body of [{ score: written }, { geo: { latitude: written } }]) {
        const answer = await save(path, { ...body, status: "published" });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("must be a number");
      }
      // The control: the same places take a decimal's strict text.
      await by.ok(
        save(path, {
          score: "-5.250",
          geo: { latitude: "+1.5" },
          status: "published",
        })
      );
    });
  }

  // The one place a decimal's text may carry an exponent: a field group row's own decimal, which
  // SQLite reads back so where it is very small or large. Nowhere wider.
  it("takes a field group row's own decimal spelled with an exponent", async () => {
    const path = await note();
    await by.ok(
      save(path, { box: { amount: "1.2e-05" }, status: "published" })
    );
    const refused = await save(path, {
      geo: { latitude: "1.2e-05" },
      status: "published",
    });
    expect(refused.status, JSON.stringify(refused.json)).toBe(400);
  });

  it("judges a decimal's text against its bounds as the number it names", async () => {
    const path = await note();
    const over = await save(path, { score: "1000.001", status: "published" });
    expect(over.status, JSON.stringify(over.json)).toBe(400);
    expect(JSON.stringify(over.json)).toContain("TOO_HIGH");
    await by.ok(save(path, { score: "999.999", status: "published" }));
    expect((await read(path)).score).toBe(999.999);
  });

  it("judges a decimal's text against its column's digits", async () => {
    const path = await note();
    // decimal(12,3) holds nine digits before the point.
    const wide = await save(path, {
      score: "1234567890.5",
      status: "published",
    });
    expect(wide.status, JSON.stringify(wide.json)).toBe(400);
    expect((await read(path)).score).toBe(5);
  });

  // Exact columns only: SQLite keeps a decimal as a floating-point number, which holds no more
  // digits than a JavaScript number does.
  if (dialect !== "sqlite") {
    it("refuses a change to a field its writer may not change by the decimal's digits, never as a rounded number", async () => {
      const made = await t.nextly.create({
        collection: LOCKED,
        data: { title: "locked", big: LONG, status: "published" },
        overrideAccess: true,
      });
      const id = String((made.item as { id: unknown }).id);
      const path = `collections/${LOCKED}/entries/${id}`;
      const table = await tableOf(LOCKED);
      const stored = async () =>
        String(
          (
            (await t.adapter.executeQuery(
              `SELECT big FROM ${table} WHERE id = '${id}'`
            )) as unknown as Array<{ big: unknown }>
          )[0]?.big
        );
      expect(Number(await stored())).toBe(Number(LONG));
      expect(await stored()).toMatch(/^1234567890123456\.1234/);

      // A change waits that holds the field as a read gives it, a number no longer than a double
      // keeps, made by trusted code that may write it: a held save of the field by a writer who may
      // not is judged against it and the live value, and refused where it is neither.
      const asRead = await read(path);
      await t.nextly.update({
        collection: LOCKED,
        id,
        data: { title: "held", big: asRead.big },
        overrideAccess: true,
      });

      // Its last digit changed: a JavaScript number would not tell the two apart; the digits do.
      const changed = await save(path, { title: "held again", big: LONG_NEXT });
      expect(changed.status, JSON.stringify(changed.json)).toBe(400);
      expect(JSON.stringify(changed.json)).toContain("FORBIDDEN");

      // Resent as it was read: the same value, no change, so the save goes through.
      await by.ok(save(path, { title: "held once more", big: asRead.big }));
      expect(await stored()).toMatch(/^1234567890123456\.1234/);
    });
  }
});
