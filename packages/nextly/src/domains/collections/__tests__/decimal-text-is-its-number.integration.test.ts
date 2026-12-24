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
 * - its bounds are judged on the number, as for a number;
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
  json,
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

/** What the `seen` field's validator was handed, in order. */
const handed: unknown[] = [];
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
  // Bounds a JavaScript number cannot hold apart from the values just past them.
  decimal("upper", { precision: 20, scale: 17, max: 1 }),
  decimal("lower", { precision: 20, scale: 17, min: 1 }),
  // A validator of its own, which records what it is handed.
  decimal("seen", {
    precision: 20,
    scale: 4,
    validate: (value: unknown) => {
      handed.push(value);
      return true;
    },
  }),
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
            // Nobody may change these once they are written. Inside groups: a field rule keeps a
            // group's child at its stored value, and judges a value sent there.
            group({
              name: "rate",
              fields: [decimal("value", { access: { update: () => false } })],
            }),
            group({
              name: "exactRate",
              fields: [
                decimal("big", {
                  precision: 20,
                  scale: 4,
                  access: { update: () => false },
                }),
              ],
            }),
            json({ name: "data", access: { update: () => false } }),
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

  /** The snapshot version `versionNo` of entry `id` holds, as stored. */
  async function snapshotOf(id: string, versionNo: number): Promise<Doc> {
    const rows = (await t.adapter.select<Record<string, unknown>>(
      "nextly_versions",
      {}
    )) as Record<string, unknown>[];
    const row = rows.find(
      each =>
        (each.entryId ?? each.entry_id) === id &&
        Number(each.versionNo ?? each.version_no) === versionNo
    );
    const snapshot = row?.snapshot;
    return (
      typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot
    ) as Doc;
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

    // A save that does not send the group, held: the version it records holds the group as live
    // holds it, its text.
    await by.ok(save(path, { title: "held" }));
    const seededVersion = (await versionsOf(path)).at(-1) as number;
    expect(((await snapshotOf(id, seededVersion)).geo as Doc).latitude).toBe(
      "39.114593"
    );
    // And published.
    await by.ok(save(path, { title: "live", status: "published" }));

    // The admin's save: the whole document as it was read, the group's text included.
    const asSent = await read(path);
    const { id: _id, createdAt: _c, updatedAt: _u, ...asRead } = asSent;
    await by.ok(save(path, { ...asRead, title: "saved", status: "published" }));
    const healed = await read(path);
    expect(healed.geo).toEqual({ latitude: 39.114593, longitude: -108.614287 });
    expect((healed.steps as Doc[])[0]?.price).toBe(2.5);

    // That version, taken while the group still held text, restores too.
    const restored = await by.send(
      "POST",
      `${path}/versions/${seededVersion}/restore`,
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
    ["a plus", "+1.250"],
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
          geo: { latitude: "1.5" },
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

  it("hands a field's own validator the number a decimal's text names, or its text where no number holds it", async () => {
    const path = await note();
    handed.length = 0;
    await by.ok(save(path, { seen: "5.000", status: "published" }));
    await by.ok(save(path, { seen: LONG, status: "published" }));
    expect(handed).toContain(5);
    expect(handed).toContain(LONG);
    expect(handed).not.toContain(Number(LONG));
  });

  it("judges a decimal's text against its bounds by its digits", async () => {
    const path = await note();
    const over = await save(path, {
      upper: "1.0000000000000001",
      status: "published",
    });
    expect(over.status, JSON.stringify(over.json)).toBe(400);
    expect(JSON.stringify(over.json)).toContain("TOO_HIGH");
    const under = await save(path, {
      lower: "0.99999999999999999",
      status: "published",
    });
    expect(under.status, JSON.stringify(under.json)).toBe(400);
    expect(JSON.stringify(under.json)).toContain("TOO_LOW");
    // Exactly at each bound: taken.
    await by.ok(
      save(path, {
        upper: "1.00000000000000000",
        lower: "1",
        status: "published",
      })
    );
  });

  it("judges a decimal's text against its bounds as the number it names", async () => {
    const path = await note();
    const over = await save(path, { score: "1000.001", status: "published" });
    expect(over.status, JSON.stringify(over.json)).toBe(400);
    expect(JSON.stringify(over.json)).toContain("TOO_HIGH");
    await by.ok(save(path, { score: "999.999", status: "published" }));
    expect((await read(path)).score).toBe(999.999);
  });

  /** A published locked entry, with a change waiting that trusted code made; its id and address. */
  async function lockedWithWaitingChange(
    live: Doc,
    waiting: Doc
  ): Promise<{ id: string; path: string }> {
    const made = await t.nextly.create({
      collection: LOCKED,
      data: { title: "locked", ...live, status: "published" },
      overrideAccess: true,
    });
    const id = String((made.item as { id: unknown }).id);
    await t.nextly.update({
      collection: LOCKED,
      id,
      data: { title: "held", ...waiting, _overwrite: true },
      overrideAccess: true,
    });
    return { id, path: `collections/${LOCKED}/entries/${id}` };
  }

  it("takes a decimal sent as its text as no change to a field its writer may not change", async () => {
    const { path } = await lockedWithWaitingChange(
      { rate: { value: 5 } },
      { rate: { value: 5 } }
    );
    await by.ok(save(path, { title: "held again", rate: { value: "5.000" } }));
    // The control: another number is a change, refused.
    const changed = await save(path, {
      title: "held again",
      rate: { value: "5.001" },
    });
    expect(changed.status, JSON.stringify(changed.json)).toBe(400);
    expect(JSON.stringify(changed.json)).toContain("FORBIDDEN");
  });

  it("takes back a protected decimal live and the waiting change hold as text, unchanged", async () => {
    const made = await t.nextly.create({
      collection: LOCKED,
      data: { title: "locked", rate: { value: 5 }, status: "published" },
      overrideAccess: true,
    });
    const id = String((made.item as { id: unknown }).id);
    const path = `collections/${LOCKED}/entries/${id}`;
    // As an earlier release or an import left it: the group's decimal stored as text.
    await t.adapter.update(
      await tableOf(LOCKED),
      { rate: JSON.stringify({ value: "5.000" }) } as never,
      { and: [{ column: "id", op: "=", value: id }] } as never
    );
    // A change waits, built over live, so it holds that text too.
    await t.nextly.update({
      collection: LOCKED,
      id,
      data: { title: "held", _overwrite: true },
      overrideAccess: true,
    });
    // The document sent back as read: the same number, no change.
    await by.ok(save(path, { title: "held again", rate: { value: "5.000" } }));
    // The control: another number is a change, refused.
    const changed = await save(path, {
      title: "held again",
      rate: { value: "5.001" },
    });
    expect(changed.status, JSON.stringify(changed.json)).toBe(400);
    expect(JSON.stringify(changed.json)).toContain("FORBIDDEN");
  });

  it("refuses publishing a JSON field's number turned into text by a publisher who may not change it", async () => {
    const { id, path } = await lockedWithWaitingChange(
      { data: { v: 1 } },
      { data: { v: "1" } }
    );
    const published = await by.send("POST", `${path}/publish`, {
      locales: "all",
      shared: true,
      _overwrite: true,
    });
    expect(published.status, JSON.stringify(published.json)).toBe(400);
    expect(JSON.stringify(published.json)).toContain("data");
    const live = (await t.nextly.findByID({
      collection: LOCKED,
      id,
      overrideAccess: true,
    } as never)) as unknown as Doc;
    expect((live.data as Doc).v).toBe(1);
  });

  it("refuses a change to a decimal its writer may not change by its digits, never as a rounded number", async () => {
    // As a group holds it: its text, since no JavaScript number holds it exactly.
    const { id, path } = await lockedWithWaitingChange(
      { exactRate: { big: LONG } },
      { exactRate: { big: LONG } }
    );
    // Its last digit changed: a JavaScript number would not tell the two apart; the digits do.
    const changed = await save(path, {
      title: "held again",
      exactRate: { big: LONG_NEXT },
    });
    expect(changed.status, JSON.stringify(changed.json)).toBe(400);
    expect(JSON.stringify(changed.json)).toContain("FORBIDDEN");
    // Resent as it was read: the same value, no change, so the save goes through.
    await by.ok(
      save(path, { title: "held once more", exactRate: { big: LONG } })
    );
    // And spelled otherwise, with a leading zero or a trailing one: still the same value.
    await by.ok(
      save(path, { title: "held, led by 0", exactRate: { big: `0${LONG}` } })
    );
    await by.ok(
      save(path, { title: "held, ended by 0", exactRate: { big: `${LONG}0` } })
    );
    const live = (await t.nextly.findByID({
      collection: LOCKED,
      id,
      overrideAccess: true,
    } as never)) as unknown as Doc;
    expect((live.exactRate as Doc).big).toBe(LONG);
  });

  it("publishes a waiting change that spells a long protected decimal otherwise, as no change to it", async () => {
    // Live holds the long decimal; the waiting change holds the same value with a leading zero.
    const { id, path } = await lockedWithWaitingChange(
      { exactRate: { big: LONG } },
      { exactRate: { big: `0${LONG}` } }
    );
    await by.ok(
      by.send("POST", `${path}/publish`, {
        locales: "all",
        shared: true,
        _overwrite: true,
      })
    );
    const live = (await t.nextly.findByID({
      collection: LOCKED,
      id,
      overrideAccess: true,
    } as never)) as unknown as Doc;
    expect((live.exactRate as Doc).big).toBe(LONG);
    // The control: a waiting change to its last digit is refused at the publish.
    const other = await lockedWithWaitingChange(
      { exactRate: { big: LONG } },
      { exactRate: { big: LONG_NEXT } }
    );
    const refused = await by.send("POST", `${other.path}/publish`, {
      locales: "all",
      shared: true,
      _overwrite: true,
    });
    expect(refused.status, JSON.stringify(refused.json)).toBe(400);
    expect(JSON.stringify(refused.json)).toContain("exactRate");
  });
});
