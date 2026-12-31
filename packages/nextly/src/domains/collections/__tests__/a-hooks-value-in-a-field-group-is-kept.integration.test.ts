/**
 * What a site's own hook writes in a field group under a field's column (`text_word` for
 * `textWord`) is stored as that field where the field keeps a value per language, over what was
 * sent and where nothing was, and left out where it keeps one value for all: in every phase that
 * can write it, on a create, an update and a Single's save, in a caller's transaction too, for a
 * person and for trusted code, in the field group on the document and in one inside it.
 *
 * Each save sends and is given values of its own, one the hook leaves alone among them, so a save
 * that stored nothing fails, over a document that holds an earlier save's too.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { resetEpochForTests } from "../../../services/lib/rbac-epoch";

perLanguageStorageSuite();

const PAGES = "hvk_pages";
const HOME = "hvk_home";
const CARD = "hvk_card";
const INNER = "hvk_inner";
const EDITOR = "hvk-editor";

type Doc = Record<string, unknown>;

const words = () => [
  text({ name: "note" }),
  text({ name: "textWord", localized: true }),
  number({ name: "wordCount" }),
];

/** The phase whose hook writes, set by the row about to save. */
let writesIn: string | undefined;
/** Counts the saves, so that no two write the same values. */
let saves = 0;
/** What the hook writes, in the card and in the one inside it. */
const byHook = () => ({ text_word: `hook ${saves}`, word_count: -saves });
const written = (data: Doc): Doc => {
  const card = data.card as Doc;
  return {
    ...data,
    card: {
      ...card,
      ...byHook(),
      within: { ...(card.within as Doc), ...byHook() },
    },
  };
};
const hookAt =
  (phase: string) =>
  ({ data }: { data?: Doc }) =>
    writesIn === phase && data?.card ? written(data) : data;
const operationHook = ({ args }: { args?: { data?: Doc } }) =>
  writesIn === "beforeOperation" && args?.data?.card
    ? { ...args, data: written(args.data) }
    : args;
const documentHooks = {
  beforeValidate: [hookAt("beforeValidate")],
  beforeChange: [hookAt("beforeChange")],
};

describeEachDialect("a hook's value in a field group is kept", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      fieldGroups: [
        defineFieldGroup({
          slug: CARD,
          fields: [
            ...words(),
            fieldGroup({ name: "within", component: INNER }),
          ],
        }),
        defineFieldGroup({ slug: INNER, fields: words() }),
      ],
      collections: [
        defineCollection({
          slug: PAGES,
          fields: [
            text({ name: "title" }),
            fieldGroup({ name: "card", component: CARD }),
          ],
          hooks: {
            ...documentHooks,
            beforeOperation: [operationHook as never],
          },
        }),
      ],
      singles: [
        defineSingle({
          slug: HOME,
          fields: [
            text({ name: "title" }),
            fieldGroup({ name: "card", component: CARD }),
          ],
          hooks: documentHooks,
        }),
      ],
    });
    expect(t.adapter.dialect).toBe(dialect);
    await userWhoMay(t, EDITOR, "create", [PAGES]);
    await grantTo(t, EDITOR, "read", [PAGES, HOME]);
    await grantTo(t, EDITOR, "update", [PAGES, HOME]);
  }, 300_000);
  afterAll(async () => {
    await t?.destroy();
  });

  const callers = {
    "a person": { overrideAccess: false, user: { id: EDITOR } },
    "trusted code": { overrideAccess: true },
  };
  const read = async (id: string): Promise<Doc> =>
    (await t.nextly.findByID({
      collection: PAGES,
      id,
      overrideAccess: true,
    } as never)) as unknown as Doc;
  const made = async (data: Doc): Promise<string> => {
    const before = writesIn;
    writesIn = undefined;
    const { item } = (await t.nextly.create({
      collection: PAGES,
      data: data as never,
      overrideAccess: true,
    })) as unknown as { item: Doc };
    writesIn = before;
    return String(item.id);
  };
  const service = () => t.getService("collectionService");

  /** Each road a document is saved by, answering what is stored after it. */
  const roads: Record<string, (data: Doc, as: object) => Promise<Doc>> = {
    "a create": async (data, as) => {
      const { item } = (await t.nextly.create({
        collection: PAGES,
        data,
        ...as,
      } as never)) as unknown as { item: Doc };
      return read(String(item.id));
    },
    "a create in a caller's transaction": async (data, as) => {
      const { id } = await t.adapter.transaction(tx =>
        service().createEntryInTransaction(
          tx as never,
          PAGES,
          data,
          as as never
        )
      );
      return read(String(id));
    },
    "an update": async (data, as) => {
      const id = await made({ title: "First" });
      await t.nextly.update({
        collection: PAGES,
        id,
        data: { ...data, _overwrite: true },
        ...as,
      } as never);
      return read(id);
    },
    "an update in a caller's transaction": async (data, as) => {
      const id = await made({ title: "First" });
      await t.adapter.transaction(tx =>
        service().updateEntryInTransaction(
          tx as never,
          PAGES,
          id,
          { ...data, _overwrite: true },
          as as never
        )
      );
      return read(id);
    },
    "a Single's save": async (data, as) => {
      // Read afresh: a person's rights that ran out during the save would be asked inside it.
      resetEpochForTests();
      await t.nextly.updateSingle({
        slug: HOME,
        data: { ...data, _overwrite: true },
        ...as,
      } as never);
      return (await t.nextly.findSingle({
        slug: HOME,
        overrideAccess: true,
      } as never)) as unknown as Doc;
    },
  };

  const rows = Object.keys(roads).flatMap(road =>
    ["beforeOperation", "beforeValidate", "beforeChange"]
      // A Single declares no hook of its operation.
      .filter(phase => phase !== "beforeOperation" || !road.includes("Single"))
      .flatMap(phase =>
        Object.keys(callers).map(who => [phase, road, who] as const)
      )
  );
  it.each(rows)("%s of %s by %s", async (phase, road, who) => {
    const as = callers[who as keyof typeof callers];
    for (const sent of [{ textWord: "sent" }, { textWord: null }, {}]) {
      saves += 1;
      const own = { note: `n ${saves}`, wordCount: saves };
      const card = { ...sent, ...own };
      writesIn = phase;
      let stored: Doc;
      try {
        stored = await (roads[road] as (typeof roads)[string])(
          { title: "T", card: { ...card, within: { ...card } } },
          as
        );
      } finally {
        writesIn = undefined;
      }
      const outer = stored.card as Doc;
      for (const held of [outer, outer.within as Doc]) {
        expect(held).toMatchObject({ ...own, textWord: `hook ${saves}` });
        expect(held).not.toHaveProperty("text_word");
      }
    }
  });
});
