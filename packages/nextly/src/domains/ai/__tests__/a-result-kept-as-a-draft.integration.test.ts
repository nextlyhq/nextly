/**
 * The run of a task whose result is a draft: saved in the one field it names, as its person, never
 * live; what they may not change left as it was and named; and refused before the provider is asked
 * where no draft could be kept.
 *
 * The person holds every permission, so what is refused is refused by a field's own rule.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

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
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { AIProvider, AIProviderRunRequest } from "../ai-contract";

perLanguageStorageSuite();

const POSTS = "aid_posts";
const STATES = "aid_states";
const PLAIN = "aid_plain";
/** Translated, each language published by itself, and keeping no drafts beside a live one. */
const WORDS = "aid_words";
const CARD = "aid_card";

type Doc = Record<string, unknown>;

const no = () => false;
const trusted = { overrideAccess: true } as const;
const open = { access: { read: () => true } };

const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
} as const;

/** What the model answers, the last request the provider was handed, and what happens meanwhile. */
let answer: unknown;
let asked: AIProviderRunRequest | undefined;
let meanwhile: (() => Promise<unknown>) | undefined;
let saves = true;
let hookPublishes = false;
/** What a save of an entry is followed by, once. */
let savedAfter: ((id: string) => Promise<void>) | undefined;

const usage = {
  model: "stub",
  tokensIn: 1,
  tokensOut: 1,
  estimatedCostMicroUsd: null,
};
const provider: AIProvider = {
  permissions: DECLARED,
  status: () => ({ roles: { writer: true } }),
  run: async request => {
    asked = request;
    await meanwhile?.();
    const output = { value: answer };
    if (saves) await request.draft?.save(output);
    return { output: request.probe ? { cached: true } : output, usage };
  },
  stream: () => Promise.reject(new Error("not used here")),
  embed: () => Promise.reject(new Error("not used here")),
};

const task = (name: string, resultGoesTo: "draft" | "caller") => ({
  name,
  version: 1,
  title: name,
  description: name,
  input: z.object({}),
  output: z.object({ value: z.unknown() }),
  role: "writer" as const,
  instructions: "Write it.",
  resultGoesTo,
  toResult: (output: unknown) => (output as { value: unknown }).value,
});
const plugin = definePlugin({
  name: "@test/ai",
  version: "1.0.0",
  nextly: ">=0.0.0",
  provides: ["ai"],
  contributes: {
    services: { ai: () => provider },
    permissions: Object.values(DECLARED).map(each => ({ ...each })),
    aiTasks: [task("write", "draft"), task("tell", "caller")],
  },
});

const fields = () => [
  text({ name: "title" }),
  text({ name: "sealed", access: { update: no } }),
  group({
    name: "seo",
    fields: [
      text({ name: "words" }),
      text({ name: "locked", access: { update: no } }),
      text({ name: "hidden", access: { read: no, update: no } }),
      group({
        name: "nested",
        fields: [
          text({ name: "open" }),
          text({ name: "veiled", access: { read: no } }),
        ],
      }),
    ],
  }),
  repeater({
    name: "items",
    fields: [
      text({ name: "label" }),
      text({ name: "price", required: true, access: { update: no } }),
      text({ name: "note", access: { update: no } }),
    ],
  }),
  // A row holding "kept" may not be taken away.
  repeater({
    name: "steps",
    fields: [
      text({ name: "label" }),
      text({
        name: "mark",
        access: {
          update: ({ data }: { data?: Doc }) => data?.mark !== "kept",
        },
      }),
    ],
  }),
  fieldGroup({ name: "card", component: CARD }),
];

describeEachDialect("an AI result kept as a draft", dialect => {
  let t: TestNextly;
  let person: string;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      plugins: [plugin],
      fieldGroups: [
        defineFieldGroup({
          slug: CARD,
          fields: [text({ name: "note", access: { update: no } })],
        }),
      ],
      collections: [
        defineCollection({
          slug: POSTS,
          status: true,
          versions: { drafts: true },
          ...open,
          hooks: {
            beforeChange: [
              ({ data }: { data?: Doc }) =>
                hookPublishes ? { ...data, status: "published" } : data,
            ],
            afterChange: [
              async ({ data }: { data?: Doc }) => {
                const next = savedAfter;
                savedAfter = undefined;
                await next?.(String(data?.id));
              },
            ],
          },
          fields: fields(),
        }),
        defineCollection({
          slug: WORDS,
          localized: true,
          status: true,
          ...open,
          fields: [
            text({ name: "title", localized: true }),
            number({ name: "price" }),
          ],
        }),
        // A password in reach keeps a live entry from holding a draft.
        defineCollection({
          slug: STATES,
          status: true,
          ...open,
          fields: [text({ name: "title" }), password({ name: "pin" })],
        }),
        defineCollection({ slug: PLAIN, fields: [text({ name: "title" })] }),
      ],
    });
    expect(t.adapter.dialect).toBe(dialect);
    const { item } = await t.nextly.users.create({
      email: "writer@ai-drafts.test",
      password: "Password123!",
      data: { name: "Writer", isActive: true },
    });
    person = String((item as { id: string | number }).id);
  }, 300_000);
  afterEach(() => {
    answer = undefined;
    asked = undefined;
    meanwhile = undefined;
    saves = true;
    hookPublishes = false;
    savedAfter = undefined;
  });
  afterAll(async () => {
    await t?.destroy();
  });

  const make = async (collection: string, data: Doc): Promise<string> => {
    const { item } = await t.nextly.create({ collection, data, ...trusted });
    return String((item as Doc).id);
  };
  const run = (target: Doc, over: Doc = {}) =>
    t.nextly.ai.run({
      user: { id: person },
      task: { owner: "@test/ai", name: "write" },
      input: {},
      target,
      ...over,
    } as never);
  /** What visitors read, and what an editor does. */
  const live = async (collection: string, id: string) =>
    (
      await t.nextly.find({
        collection,
        where: { id: { equals: id } },
        overrideAccess: false,
      } as never)
    ).items[0] as Doc | undefined;
  const draft = async (collection: string, id: string) =>
    (await t.nextly.findByID({
      collection,
      id,
      status: "all",
      draft: true,
      ...trusted,
    } as never)) as Doc;
  /** The rows, waiting drafts and history a save could leave. */
  const everything = async (): Promise<string> => {
    const kept: Doc = {};
    for (const table of [
      ...[POSTS, STATES, PLAIN].map(slug => `dc_${slug}`),
      "nextly_versions",
      "nextly_content_events",
    ]) {
      if (!(await t.adapter.tableExists(table))) continue;
      kept[table] = (await t.adapter.select<Doc>(table, {}))
        .map(row => JSON.stringify(row))
        .sort();
    }
    expect(Object.keys(kept)).toContain("nextly_versions");
    return JSON.stringify(kept);
  };
  /** A run that fails and leaves everything as it was, and whether the provider was asked. */
  const refusedRun = async (work: () => Promise<unknown>) => {
    const before = await everything();
    const error = await work().then(
      () => undefined,
      (thrown: unknown) => thrown as { code?: string; publicMessage?: string }
    );
    expect(await everything()).toBe(before);
    return {
      code: String(error?.code),
      message: String(error?.publicMessage),
      paid: asked !== undefined,
    };
  };

  describe("is saved", () => {
    it("beside a live entry, over the draft that waits there already", async () => {
      const id = await make(POSTS, { title: "Live", status: "published" });
      await t.nextly.update({
        collection: POSTS,
        id,
        data: { seo: { words: "waiting" }, _overwrite: true },
        ...trusted,
      } as never);
      answer = "From AI";
      const { draft: kept } = await run({
        collection: POSTS,
        id,
        field: "title",
      });
      expect(kept).toMatchObject({ keptBack: [] });
      expect(asked?.draft?.entry).toMatchObject({
        id,
        title: "Live",
        seo: { words: "waiting" },
      });
      expect(await live(POSTS, id)).toMatchObject({ title: "Live" });
      expect(await draft(POSTS, id)).toMatchObject({
        title: "From AI",
        seo: { words: "waiting" },
      });
    });

    it("on an entry nobody sees yet, which stays unseen", async () => {
      const id = await make(STATES, { title: "Old" });
      answer = "From AI";
      await run({ collection: STATES, id, field: "title", locale: "en" });
      expect(await live(STATES, id)).toBeUndefined();
      expect(await draft(STATES, id)).toMatchObject({
        title: "From AI",
        status: "draft",
      });
    });
  });

  describe("names the version its save recorded", () => {
    /** The entry's versions by number, each with the title it holds. */
    const titles = async (id: string) =>
      Object.fromEntries(
        (await t.adapter.select<Doc>("nextly_versions", {}))
          .filter(row => row.entryId === id && row.versionNo !== null)
          .map(row => [
            String(row.versionNo),
            (row.snapshot as Doc | null)?.title,
          ])
      );

    it.each([
      ["held beside a live entry", "published"],
      ["on an entry nobody sees yet", "draft"],
    ])("%s, and not a later one", async (_place, status) => {
      const id = await make(POSTS, { title: "Old", status });
      answer = "From AI";
      savedAfter = async saved => {
        await t.nextly.update({
          collection: POSTS,
          id: saved,
          data: { title: "By a hook", _overwrite: true },
          ...trusted,
        } as never);
      };
      const { draft: kept } = await run({
        collection: POSTS,
        id,
        field: "title",
      });
      expect(await titles(id)).toEqual({
        "1": "Old",
        "2": "From AI",
        "3": "By a hook",
      });
      expect(kept?.versionNo).toBe(2);
    });

    it("and none where it changed nothing", async () => {
      const id = await make(POSTS, { title: "Same", status: "published" });
      answer = "Same";
      const { draft: kept } = await run({
        collection: POSTS,
        id,
        field: "title",
      });
      expect(Object.keys(await titles(id))).toEqual(["1"]);
      expect(kept?.versionNo).toBeNull();
    });
  });

  describe("keeps back", () => {
    it("what the person may not change, naming it, or what holds it where they aren't shown it", async () => {
      const id = await make(POSTS, {
        seo: { words: "old", locked: "mine", hidden: "secret" },
      });
      answer = { words: "new", locked: "taken", hidden: "guess" };
      const { draft: kept } = await run({
        collection: POSTS,
        id,
        field: "seo",
      });
      expect([...(kept?.keptBack ?? [])].sort()).toEqual(["seo", "seo.locked"]);
      expect(await draft(POSTS, id)).toMatchObject({
        seo: { words: "new", locked: "mine", hidden: "secret" },
      });
    });

    it("nothing it was given back as the person reads it", async () => {
      const id = await make(POSTS, { seo: { words: "old", locked: "mine" } });
      answer = { words: "new", locked: "mine" };
      const { draft: kept } = await run({
        collection: POSTS,
        id,
        field: "seo",
      });
      expect(kept).toMatchObject({ keptBack: [] });
    });

    it("a value in a row that is there, saving the rest of the row", async () => {
      const id = await make(POSTS, { items: [{ label: "A", price: "1" }] });
      const [row] = (await draft(POSTS, id)).items as Doc[];
      answer = [{ ...row, label: "B", price: "2" }];
      const { draft: kept } = await run({
        collection: POSTS,
        id,
        field: "items",
      });
      expect(kept).toMatchObject({ keptBack: ["items.price"] });
      expect(await draft(POSTS, id)).toMatchObject({
        items: [{ label: "B", price: "1" }],
      });
    });
  });

  it("saves the rest where a stored row never had a value new rows need", async () => {
    const id = await make(POSTS, {
      items: [{ label: "A" }, { label: "B", price: "1" }],
    });
    const rows = (await draft(POSTS, id)).items as Doc[];
    answer = [
      { ...rows[0], label: "Changed" },
      { ...rows[1], price: "2" },
    ];
    const { draft: kept } = await run({
      collection: POSTS,
      id,
      field: "items",
    });
    expect(kept).toMatchObject({ keptBack: ["items.price"] });
    expect(await draft(POSTS, id)).toMatchObject({
      items: [{ label: "Changed" }, { label: "B", price: "1" }],
    });
  });

  describe("puts back, and names", () => {
    const steps = [
      { label: "One", mark: "kept" },
      { label: "Two", mark: "free" },
    ];

    it("a row the person may not take away, beside a change they may make", async () => {
      const id = await make(POSTS, { steps });
      const rows = (await draft(POSTS, id)).steps as Doc[];
      answer = [{ ...rows[1], label: "Changed" }];
      const { draft: kept } = await run({
        collection: POSTS,
        id,
        field: "steps",
      });
      expect(kept).toMatchObject({ keptBack: ["steps"] });
      const after = (await draft(POSTS, id)).steps as Doc[];
      expect(after.map(row => row.label).sort()).toEqual(["Changed", "One"]);
    });

    it("a group's part the person may not take away", async () => {
      const id = await make(POSTS, { seo: { words: "old", locked: "mine" } });
      answer = { words: "new" };
      const { draft: kept } = await run({
        collection: POSTS,
        id,
        field: "seo",
      });
      expect(kept).toMatchObject({ keptBack: ["seo.locked"] });
      expect(await draft(POSTS, id)).toMatchObject({
        seo: { words: "new", locked: "mine" },
      });
    });

    it("no part the person isn't shown, which stays without a word", async () => {
      const id = await make(POSTS, {
        seo: { words: "old", nested: { open: "seen", veiled: "secret" } },
      });
      answer = { words: "old" };
      const { draft: kept } = await run({
        collection: POSTS,
        id,
        field: "seo",
      });
      expect(kept).toMatchObject({ keptBack: [] });
      const { nested } = (await draft(POSTS, id)).seo as Doc;
      expect(nested).toMatchObject({ veiled: "secret" });
      expect((nested as Doc).open ?? null).toBeNull();
    });

    it("either where it was all the result changed, saving nothing", async () => {
      const id = await make(POSTS, {
        steps: steps.slice(0, 1),
        seo: { words: "old", locked: "mine" },
      });
      answer = [];
      expect(
        await refusedRun(() => run({ collection: POSTS, id, field: "steps" }))
      ).toMatchObject({
        message:
          "You may not change steps, and nothing else was left to save. Nothing was saved.",
      });
      answer = { words: "old" };
      expect(
        await refusedRun(() => run({ collection: POSTS, id, field: "seo" }))
      ).toMatchObject({
        message:
          "You may not change seo.locked, and nothing else was left to save. Nothing was saved.",
      });
    });
  });

  describe("saves nothing, and says so", () => {
    it.each([
      ["the whole field", "sealed", "x", "sealed"],
      [
        "every part it would change",
        "seo",
        { words: "old", locked: "x" },
        "seo.locked",
      ],
    ])("where the person may not change %s", async (_, field, value, name) => {
      const id = await make(POSTS, {
        sealed: "kept",
        seo: { words: "old", locked: "mine" },
      });
      answer = value;
      expect(
        await refusedRun(() => run({ collection: POSTS, id, field }))
      ).toEqual({
        code: "FORBIDDEN",
        message: `You may not change ${name}, and nothing else was left to save. Nothing was saved.`,
        paid: true,
      });
    });

    it("where a new row would lose a value it needs, beside a row and in an empty list", async () => {
      const id = await make(POSTS, { items: [{ label: "A", price: "1" }] });
      const rows = (await draft(POSTS, id)).items as Doc[];
      const added = { label: "New", price: "2" };
      answer = [...rows, added];
      const target = { collection: POSTS, id, field: "items" };
      expect(await refusedRun(() => run(target))).toMatchObject({
        code: "FORBIDDEN",
        message:
          "You may not change items.price, and a new row needs it. Nothing was saved.",
      });

      const empty = await make(POSTS, { title: "Empty" });
      answer = [added];
      expect(
        await refusedRun(() => run({ ...target, id: empty }))
      ).toMatchObject({
        code: "FORBIDDEN",
        message:
          "You may not change items, and a new row needs it. Nothing was saved.",
      });
    });

    it("where a copy of a row, its id and all, would lose a value it needs", async () => {
      const id = await make(POSTS, { items: [{ label: "A", price: "1" }] });
      const [row] = (await draft(POSTS, id)).items as Doc[];
      answer = [row, { ...row, label: "Copy" }];
      expect(
        await refusedRun(() => run({ collection: POSTS, id, field: "items" }))
      ).toMatchObject({
        code: "FORBIDDEN",
        message:
          "You may not change items.price, and a new row needs it. Nothing was saved.",
      });
    });

    it("where a hook would publish it", async () => {
      const id = await make(POSTS, { title: "Draft" });
      answer = "From AI";
      hookPublishes = true;
      expect(
        await refusedRun(() => run({ collection: POSTS, id, field: "title" }))
      ).toMatchObject({ code: "CONFLICT", paid: true });
      hookPublishes = false;
      await run({ collection: POSTS, id, field: "title" });
      expect(await draft(POSTS, id)).toMatchObject({ title: "From AI" });
    });

    it("where the entry was saved while the model answered", async () => {
      const id = await make(POSTS, { title: "Old" });
      answer = "From AI";
      meanwhile = () =>
        t.nextly.update({
          collection: POSTS,
          id,
          data: { title: "By a person", _overwrite: true },
          ...trusted,
        } as never);
      await expect(
        run({ collection: POSTS, id, field: "title" })
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(await draft(POSTS, id)).toMatchObject({ title: "By a person" });
    });

    it("where the provider saves none", async () => {
      const id = await make(POSTS, { title: "Old" });
      answer = "From AI";
      saves = false;
      expect(
        await refusedRun(() => run({ collection: POSTS, id, field: "title" }))
      ).toMatchObject({ code: "EXTERNAL_SERVICE_ERROR" });
    });
  });

  describe("is refused before the provider is asked", () => {
    it.each<[string, Doc]>([
      ["no field", { field: undefined }],
      ["no entry", { id: undefined }],
      ["a field it hasn't got", { field: "Title" }],
      ["a field inside another", { field: "seo.words" }],
      ["the status", { field: "status" }],
      ["a field group whose parts have edit rules", { field: "card" }],
      ["another language", { locale: "de" }],
    ])("where it names %s", async (_, change) => {
      const id = await make(POSTS, { title: "Old" });
      answer = "From AI";
      expect(
        await refusedRun(() =>
          run({ collection: POSTS, id, field: "title", ...change })
        )
      ).toMatchObject({ code: "INVALID_INPUT", paid: false });
    });

    it("where a save would be live at once", async () => {
      const published = await make(STATES, {
        title: "Live",
        status: "published",
      });
      const plain = await make(PLAIN, { title: "Live" });
      for (const target of [
        { collection: STATES, id: published, field: "title" },
        { collection: PLAIN, id: plain, field: "title" },
      ]) {
        expect(await refusedRun(() => run(target))).toMatchObject({
          code: "CONFLICT",
          paid: false,
        });
      }
    });

    it("where a language is live and the field is every language's", async () => {
      const id = await make(WORDS, { title: "Words", price: 1 });
      const target = { collection: WORDS, id, field: "price" };
      answer = 2;
      await run(target);
      expect(await draft(WORDS, id)).toMatchObject({ price: 2 });
      await t.nextly.update({
        collection: WORDS,
        id,
        locale: "de",
        data: { title: "Worte", status: "published", _overwrite: true },
        ...trusted,
      } as never);
      asked = undefined;
      answer = 3;
      expect(await refusedRun(() => run(target))).toMatchObject({
        paid: false,
      });
      expect(await draft(WORDS, id)).toMatchObject({ price: 2 });
    });

    it("where it names no person, and where it is streamed", async () => {
      const id = await make(POSTS, { title: "Old" });
      const target = { collection: POSTS, id, field: "title" };
      expect(
        await refusedRun(() => run(target, { user: undefined, ...trusted }))
      ).toMatchObject({ code: "INVALID_INPUT", paid: false });
      expect(
        await refusedRun(() =>
          t.nextly.ai.stream({
            user: { id: person },
            task: { owner: "@test/ai", name: "write" },
            input: {},
            target,
          } as never)
        )
      ).toMatchObject({ code: "INVALID_INPUT" });
    });
  });

  describe("asked only whether an answer is kept", () => {
    it("is judged as its run is, told of the entry, and writes nothing", async () => {
      const id = await make(POSTS, { title: "Old" });
      answer = "From AI";
      saves = false;
      const target = { collection: POSTS, id, field: "title" };
      const before = await everything();
      expect(await run(target, { probe: true })).toMatchObject({
        output: { cached: true },
      });
      expect(asked?.draft?.entry).toMatchObject({ id, title: "Old" });
      expect(await everything()).toBe(before);

      asked = undefined;
      expect(
        await refusedRun(() =>
          run({ ...target, field: "card" }, { probe: true })
        )
      ).toMatchObject({ code: "INVALID_INPUT", paid: false });
    });

    it("saves nothing where the provider tries to", async () => {
      const id = await make(POSTS, { title: "Old" });
      answer = "From AI";
      expect(
        await refusedRun(() =>
          run({ collection: POSTS, id, field: "title" }, { probe: true })
        )
      ).toMatchObject({ code: "INTERNAL_ERROR", paid: true });
    });
  });

  it("leaves a result for the caller as it is, writing nothing", async () => {
    const id = await make(POSTS, { title: "Old" });
    answer = "From AI";
    const before = await everything();
    const outcome = await run(
      { collection: POSTS, id },
      { task: { owner: "@test/ai", name: "tell" } }
    );
    expect(outcome).toMatchObject({ output: { value: "From AI" } });
    expect(outcome).not.toHaveProperty("draft");
    expect(asked?.draft).toBeUndefined();
    expect(await everything()).toBe(before);
  });
});
