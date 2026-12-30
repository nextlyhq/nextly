/**
 * A textarea is stored with the line breaks its author typed, wherever the field stands and
 * whichever way the entry is saved; a line break is `\n` however it was sent. A text field
 * beside it, sent the same words, is stored as one line.
 */
import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  repeater,
  text,
  textarea,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

// The layout every installation runs.
perLanguageStorageSuite();

type Doc = Record<string, unknown>;
const SLUG = "places";
const TRUSTED = { overrideAccess: true };

const TYPED = " 12  High <b\r\n>St</b>\r\n\r\nLeeds\rUK\r\n";
const LINES = "12 High St\n\nLeeds\nUK";
const LINE = "12 High St Leeds UK";

/** `note` and `address` at the entry itself and in each kind of container. */
const content = (note: string, address: string): Doc => ({
  note,
  address,
  box: { note, address },
  stops: [{ note, address }],
  card: { note, address },
});
const both = () => [text({ name: "note" }), textarea({ name: "address" })];

describeEachDialect("a textarea keeps its line breaks", dialect => {
  let t: TestNextly;
  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      fieldGroups: [defineFieldGroup({ slug: "card", fields: both() })],
      collections: [
        defineCollection({
          slug: SLUG,
          fields: [
            text({ name: "title" }),
            ...both(),
            group({ name: "box", fields: both() }),
            repeater({ name: "stops", fields: both() }),
            fieldGroup({ name: "card", component: "card" }),
          ],
        }),
      ],
    });
  }, 300_000);
  afterAll(async () => {
    await t?.destroy();
  });

  const make = async (data: Doc): Promise<string> => {
    const made = await t.nextly.create({
      collection: SLUG as never,
      data: { title: "A place", ...data } as never,
    });
    return String((made.item as Doc).id);
  };
  const service = () => t.getService("collectionService");

  /** Each way an entry's content is saved, giving back the entry's id. */
  const DOORS: Record<string, (data: Doc) => Promise<string>> = {
    "a create": make,
    "an update": async data => {
      const id = await make({});
      await t.nextly.update({
        collection: SLUG as never,
        id,
        data: { ...data, _overwrite: true } as never,
      });
      return id;
    },
    "many created at once": async data => {
      const made = await service().createMany(
        SLUG,
        [{ title: "A place", ...data }],
        TRUSTED as never
      );
      expect(made.errors).toEqual([]);
      return String(made.ids?.[0]);
    },
    "many changed at once": async data => {
      const id = await make({});
      const changed = await service().updateMany(
        SLUG,
        [{ id, data: { ...data, _overwrite: true } }],
        TRUSTED as never
      );
      expect(changed.errors).toEqual([]);
      return id;
    },
  };

  it.each(Object.keys(DOORS))("saved by %s", async door => {
    const id = await DOORS[door](content(TYPED, TYPED));
    const read = await t.nextly.findByID({
      collection: SLUG as never,
      id,
    });
    expect(read).toMatchObject(content(LINE, LINES));
  });
});
