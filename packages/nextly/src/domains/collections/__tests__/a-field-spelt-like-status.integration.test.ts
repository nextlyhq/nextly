/**
 * A field of a collection's own may be spelt like the lifecycle's `status` but for a capital. It has
 * a column of its own, and is no status: on every road a create takes, only the field named `status`
 * says whether the entry is published.
 */
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

type Doc = Record<string, unknown>;
const NAMES = { cst_one: "statUs", cst_two: "stATUS" } as const;
const slugs = Object.keys(NAMES) as (keyof typeof NAMES)[];
const EDITOR = "cst-editor";
const PUBLISHER = "cst-publisher";

/** The phase in which the site's own hook publishes, for the test at hand. */
let publishesIn: string | undefined;
const hookAt =
  (phase: string) =>
  ({ data }: { data?: Doc }) =>
    publishesIn === phase && data ? { ...data, status: "published" } : data;

describeEachDialect("a field spelt like status but for a capital", dialect => {
  let t: TestNextly;
  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      collections: slugs.map(slug =>
        defineCollection({
          slug,
          status: true,
          versions: { drafts: true },
          fields: [text({ name: "title" }), text({ name: NAMES[slug] })],
          hooks: {
            beforeValidate: [hookAt("beforeValidate")],
            beforeChange: [hookAt("beforeChange")],
          },
        })
      ),
    });
    for (const who of [EDITOR, PUBLISHER]) {
      await userWhoMay(t, who, "create", slugs);
      await grantTo(t, who, "read", slugs);
      await grantTo(t, who, "update", slugs);
    }
    await grantTo(t, PUBLISHER, "publish", slugs);
  }, 300_000);
  afterAll(async () => {
    await t?.destroy();
  });

  const as = (id: string) => ({ overrideAccess: false, user: { id } }) as never;
  const service = () => t.getService("collectionService");
  const roads: Record<
    string,
    (slug: string, data: Doc, who: string) => Promise<unknown>
  > = {
    "one create": (collection, data, who) =>
      t.nextly.create({ collection, data, ...(as(who) as object) } as never),
    "many at once": (slug, data, who) =>
      service().createMany(slug, [data], as(who)),
    "a caller's transaction": (slug, data, who) =>
      t.adapter.transaction(tx =>
        service().createEntryInTransaction(tx as never, slug, data, as(who))
      ),
  };

  const rowsOf = async (slug: string) =>
    (await t.adapter.select(`dc_${slug}`, {})) as Doc[];
  /** What a create of `sent` stored: the entry's status, its own field and its publication date. */
  const stored = async (
    road: string,
    slug: keyof typeof NAMES,
    sent: Doc,
    who: string
  ): Promise<string> => {
    const before = new Set((await rowsOf(slug)).map(row => row.id));
    try {
      await roads[road]?.(slug, { title: "First", ...sent }, who);
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode !== 403) throw error;
    }
    const row = (await rowsOf(slug)).find(each => !before.has(each.id));
    if (!row) return "nothing";
    const entry = (await t.nextly.findByID({
      collection: slug,
      id: String(row.id),
      status: "all",
      overrideAccess: true,
    })) as Doc;
    const own = entry[NAMES[slug]];
    const dated = row.first_published_at != null;
    return `${String(row.status)}, own field ${String(own)}, ${dated ? "dated" : "no date"}`;
  };

  for (const slug of slugs)
    for (const road of Object.keys(roads)) {
      const name = NAMES[slug];
      it.each(["beforeValidate", "beforeChange"])(
        `${name}, ${road}: a hook in %s publishes nothing for a caller who may not`,
        async phase => {
          publishesIn = phase;
          try {
            const got = await stored(
              road,
              slug,
              { status: "draft", [name]: "draft" },
              EDITOR
            );
            expect(got).toBe("nothing");
          } finally {
            publishesIn = undefined;
          }
        }
      );

      it(`${name}, ${road}: with no hook a caller publishes nothing, whatever the order`, async () => {
        for (const sent of [
          { status: "published", [name]: "draft" },
          { [name]: "draft", status: "published" },
        ]) {
          const got = await stored(road, slug, sent, EDITOR);
          expect(got).toBe("nothing");
        }
      });

      it(`${name}, ${road}: a draft whose own field says published is a draft`, async () => {
        const got = await stored(
          road,
          slug,
          { status: "draft", [name]: "published" },
          EDITOR
        );
        expect(got).toBe("draft, own field published, no date");
      });

      it(`${name}, ${road}: who may publish leaves the mark`, async () => {
        const got = await stored(
          road,
          slug,
          { status: "published", [name]: "draft" },
          PUBLISHER
        );
        expect(got).toBe("published, own field draft, dated");
      });
    }
});
