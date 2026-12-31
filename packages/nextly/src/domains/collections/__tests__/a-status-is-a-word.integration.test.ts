/**
 * With Draft/Published on, a status is a word: a write that sends an object as one is refused with
 * UNKNOWN_STATUS, naming `status`, and stores nothing, on every road an entry or a Single is written
 * by, in the default language and in another. The word itself is taken by the same roads.
 */
import { afterAll, beforeAll, expect, it } from "vitest";

import { defineCollection, defineSingle, text } from "../../../config";
import { NextlyError } from "../../../errors/nextly-error";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;
const POSTS = "siw_posts";
const HOME = "siw_home";
const trusted = { overrideAccess: true } as const;

/** The codes a refused write carries, by the path each names. */
const codesOf = (error: unknown): string[] => {
  if (!NextlyError.is(error)) return [`untyped ${String(error)}`];
  const { errors = [] } = (error.publicData ?? {}) as {
    errors?: { path: string; code: string }[];
  };
  return errors.map(({ path, code }) => `${path} ${code}`);
};
const answer = (write: Promise<unknown>): Promise<string[] | "taken"> =>
  write.then(() => "taken" as const, codesOf);

describeEachDialect("a status is a word", dialect => {
  let t: TestNextly;
  beforeAll(async () => {
    const title = text({ name: "title", localized: true });
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      collections: [
        defineCollection({
          slug: POSTS,
          status: true,
          localized: true,
          fields: [title],
        }),
      ],
      singles: [
        defineSingle({
          slug: HOME,
          status: true,
          localized: true,
          fields: [title],
        }),
      ],
    });
  }, 300_000);
  afterAll(async () => {
    await t?.destroy();
  });

  const service = () => t.getService("collectionService");
  const made = async () => {
    const { item } = await t.nextly.create({
      collection: POSTS,
      data: { title: "First", status: "draft" },
      ...trusted,
    });
    return String((item as Doc).id);
  };
  const rows = async () => (await t.adapter.select(`dc_${POSTS}`, {})) as Doc[];
  const several = async (written: Promise<unknown>) => {
    const { errors } = (await written) as { errors: { code?: string }[] };
    return errors.length === 0 ? "taken" : errors.map(({ code }) => code);
  };

  const creates: Record<string, (data: Doc) => Promise<unknown>> = {
    "a create": data =>
      answer(t.nextly.create({ collection: POSTS, data, ...trusted })),
    "a create in another language": data =>
      answer(
        t.nextly.create({
          collection: POSTS,
          data,
          locale: "de",
          ...trusted,
        } as never)
      ),
    "a create in a caller's transaction": data =>
      answer(
        t.adapter.transaction(tx =>
          service().createEntryInTransaction(tx as never, POSTS, data, trusted)
        )
      ),
  };
  it.each(Object.keys(creates))("asked by %s", async road => {
    const write = creates[road] as (typeof creates)[string];
    const before = (await rows()).length;
    expect(await write({ title: "New", status: { is: "draft" } })).toEqual([
      "status UNKNOWN_STATUS",
    ]);
    expect(await rows()).toHaveLength(before);
    expect(await write({ title: "New", status: "draft" })).toBe("taken");
    expect(await rows()).toHaveLength(before + 1);
  });

  it("asked by a create of several, of the one entry alone", async () => {
    const before = (await rows()).length;
    const written = await service().createMany(
      POSTS,
      [
        { title: "One", status: { is: "draft" } },
        { title: "Two", status: "draft" },
      ],
      trusted
    );
    expect(written.errors.map(({ index }) => index)).toEqual([0]);
    expect(await rows()).toHaveLength(before + 1);
  });

  const updates: Record<string, (id: string, data: Doc) => Promise<unknown>> = {
    "an update": (id, data) =>
      answer(t.nextly.update({ collection: POSTS, id, data, ...trusted })),
    "an update in another language": (id, data) =>
      answer(
        t.nextly.update({
          collection: POSTS,
          id,
          data,
          locale: "de",
          ...trusted,
        } as never)
      ),
    "an update in a caller's transaction": (id, data) =>
      answer(
        t.adapter.transaction(tx =>
          service().updateEntryInTransaction(
            tx as never,
            POSTS,
            id,
            data,
            trusted
          )
        )
      ),
  };
  it.each(Object.keys(updates))("asked by %s", async road => {
    const write = updates[road] as (typeof updates)[string];
    const id = await made();
    const send = (status: unknown) =>
      write(id, { title: "Second", status, _overwrite: true });
    expect(await send({ is: "draft" })).toEqual(["status UNKNOWN_STATUS"]);
    expect((await rows()).find(row => row.id === id)?.status).toBe("draft");
    expect(await send("published")).toBe("taken");
  });

  it("asked by an update of several", async () => {
    const id = await made();
    const send = (status: unknown) =>
      several(
        service().updateMany(
          POSTS,
          [{ id, data: { title: "Second", status, _overwrite: true } }],
          trusted
        )
      );
    expect(await send({ is: "draft" })).not.toBe("taken");
    expect((await rows()).find(row => row.id === id)?.status).toBe("draft");
    expect(await send("published")).toBe("taken");
  });

  it.each(["en", "de"])("asked by a Single's save in %s", async locale => {
    const send = (status: unknown) =>
      answer(
        t.nextly.updateSingle({
          slug: HOME,
          data: { title: `Home ${locale}`, status, _overwrite: true },
          locale,
          ...trusted,
        } as never)
      );
    expect(await send({ is: "draft" })).toEqual(["status UNKNOWN_STATUS"]);
    expect(await send("published")).toBe("taken");
  });
});
