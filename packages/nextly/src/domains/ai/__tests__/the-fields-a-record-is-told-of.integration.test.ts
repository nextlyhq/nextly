/**
 * Whom the record of what AI put in an entry's fields is for: of the fields the collection declares,
 * those somebody is shown and may change. However many it declares, they are told by as many
 * statements.
 *
 * What separates a right answer from one that only looks right: a rule that decides on the field's
 * own value or on another field's, and a part of a field nobody may change, which the field isn't
 * left out for.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { recordStatements } from "../../../__tests__/helpers/record-statements";
import { defineCollection, group, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { aiFieldsShownTo } from "../ai-run-suggestions";

type Doc = Record<string, unknown>;

const FEW = "airec_few";
const MANY = "airec_many";
const RULED = "airec_ruled";
const EDITOR = "airec-editor";
const READER = "airec-reader";

/** Fields with an update rule each, so each is one the rules judge. */
const ruled = (count: number) =>
  Array.from({ length: count }, (_, at) =>
    text({ name: `field${at}`, access: { update: () => true } })
  );
const values = (count: number): Doc =>
  Object.fromEntries(ruled(count).map(({ name }) => [name, "stored"]));

describeEachDialect("the fields a record is told of", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      collections: [
        defineCollection({ slug: FEW, fields: ruled(1) }),
        defineCollection({ slug: MANY, fields: ruled(12) }),
        defineCollection({
          slug: RULED,
          fields: [
            text({ name: "open" }),
            text({ name: "unread", access: { read: () => false } }),
            text({ name: "fixed", access: { update: () => false } }),
            text({
              name: "bySelf",
              access: {
                update: ({ data }: { data?: Doc }) => data?.bySelf !== "shut",
              },
            }),
            text({
              name: "byOther",
              access: {
                update: ({ data }: { data?: Doc }) => data?.open !== "shut",
              },
            }),
            group({
              name: "box",
              fields: [
                text({ name: "note" }),
                text({ name: "part", access: { update: () => false } }),
              ],
            }),
          ],
        }),
      ],
    });
    const all = [FEW, MANY, RULED];
    await userWhoMay(t, EDITOR, "read", all);
    await grantTo(t, EDITOR, "update", all);
    await userWhoMay(t, READER, "read", all);
  }, 300_000);
  afterAll(async () => {
    await t?.destroy();
  });

  const make = async (collection: string, data: Doc) => {
    const { item } = await t.nextly.create({
      collection,
      data,
      overrideAccess: true,
    });
    return { collection, id: String((item as Doc).id) };
  };
  const toldTo = async (
    who: string,
    entry: { collection: string; id: string }
  ) =>
    [...(await aiFieldsShownTo({ user: { id: who } } as never, entry))].sort();
  /** The entry's own declared fields among those told of, without the ones every collection has. */
  const own = (told: readonly string[]) =>
    told.filter(name => !["title", "slug"].includes(name));

  it("are those they are shown and may change, each rule asked with the entry as it is", async () => {
    const box = { note: "stored", part: "stored" };
    const open = await make(RULED, {
      open: "stored",
      unread: "stored",
      fixed: "stored",
      bySelf: "stored",
      byOther: "stored",
      box,
    });
    expect(own(await toldTo(EDITOR, open))).toEqual([
      "box",
      "byOther",
      "bySelf",
      "open",
    ]);
    const shut = await make(RULED, { open: "shut", bySelf: "shut", box });
    expect(own(await toldTo(EDITOR, shut))).toEqual(["box", "open"]);
  });

  it("are none for somebody who may not change the entry, and of an entry that isn't there", async () => {
    const entry = await make(FEW, values(1));
    expect(await toldTo(READER, entry)).toEqual([]);
    expect(await toldTo(EDITOR, { ...entry, id: "no-such-entry" })).toEqual([]);
  });

  it("are told by as many statements for many fields as for one", async () => {
    const few = await make(FEW, values(1));
    const many = await make(MANY, values(12));
    const statementsOf = async (
      entry: { collection: string; id: string },
      count: number
    ) => {
      // What a process asks once and keeps is asked first.
      await toldTo(EDITOR, entry);
      const recorder = await recordStatements(t.adapter, dialect);
      try {
        expect(own(await toldTo(EDITOR, entry))).toHaveLength(count);
      } finally {
        recorder.uninstall();
      }
      return recorder.statements.length;
    };
    const one = await statementsOf(few, 1);
    expect(one).toBeGreaterThan(0);
    expect(await statementsOf(many, 12)).toBe(one);
  });
});
