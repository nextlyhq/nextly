/**
 * The run of a task whose result is a suggestion: a value proposed beside one field, with nothing
 * written to the entry; and who is told of one. A proposal may hold what its task read, so it is
 * shown only to somebody who may change its field and is shown the whole of that field and of every
 * field it was made from.
 *
 * What separates a right rule from one that only looks right: a proposal that is a plain text for a
 * group, a part that is empty now, a rule added since, a part a hook takes out, and a field the task
 * read that isn't the one it proposes for.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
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
import { registerFieldFunctions } from "../../../shared/lib/field-level-registry";
import type { AITaskContentReader } from "../../../plugins/ai-tasks/types";
import type { AIProvider, AIProviderRunRequest } from "../ai-contract";
import {
  aiSuggestionsShownTo,
  type AISuggestionAsked,
} from "../ai-run-suggestions";

type Doc = Record<string, unknown>;

const POSTS = "ais_posts";
/** Translated, and writes a change to a live entry in place. */
const WORDS = "ais_words";
/** Counts how often its update rule is asked. */
const COUNTED = "ais_counted";
const EDITOR = "ais-editor";
/** May change the entries as the editor may, and isn't shown all of them. */
const NARROW = "ais-narrow";
/** Is shown the entries whole, and may change none. */
const READER = "ais-reader";

const trusted = { overrideAccess: true } as const;
const notNarrow = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== NARROW;

const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
} as const;

let answer: unknown;
let asked: AIProviderRunRequest | undefined;
let proposed: unknown;
/** What a run says its suggestion was made from, before and after its value was made. */
let readsBefore: unknown;
let keeps = true;
/** What `from-elsewhere` reads as it makes its result. */
let readElsewhere: (content: AITaskContentReader) => Promise<unknown> = () =>
  Promise.resolve();
let ruleAsked = 0;

const provider: AIProvider = {
  permissions: DECLARED,
  status: () => ({ roles: { writer: true } }),
  run: async request => {
    asked = request;
    const output = { value: answer };
    if (request.suggestion !== undefined && keeps) {
      readsBefore = request.suggestion.reads;
      proposed = await request.suggestion.propose(output);
    }
    return {
      output: request.probe ? { cached: false } : output,
      usage: {
        model: "stub",
        tokensIn: 1,
        tokensOut: 1,
        estimatedCostMicroUsd: null,
      },
      ...(keeps && !request.probe ? { suggestionId: "kept-1" } : {}),
    };
  },
  stream: () => Promise.reject(new Error("not used here")),
  embed: () => Promise.reject(new Error("not used here")),
};

const valueOf = (output: unknown) => (output as { value: unknown }).value;
const task = (
  name: string,
  reads: string[],
  toResult: (
    output: unknown,
    ctx: { content: AITaskContentReader }
  ) => unknown = valueOf
) => ({
  name,
  version: 1,
  title: name,
  description: name,
  input: z.looseObject({}),
  output: z.object({ value: z.unknown() }),
  role: "writer" as const,
  instructions: "Write it.",
  resultGoesTo: "suggestion" as const,
  reads,
  toResult,
});

const plugin = definePlugin({
  name: "@test/ai",
  version: "1.0.0",
  nextly: ">=0.0.0",
  provides: ["ai"],
  contributes: {
    services: { ai: () => provider },
    permissions: Object.values(DECLARED).map(each => ({ ...each })),
    aiTasks: [
      task("propose", ["title", "gone"]),
      task("from-notes", ["title", "notes"]),
      task("from-masked", ["masked"]),
      task("from-group", ["openGroup"]),
      task("from-elsewhere", ["title"], async (output, { content }) => {
        // One that fails says something of the content too.
        await readElsewhere(content).catch(() => undefined);
        return valueOf(output);
      }),
    ],
  },
});

/** Each kind of field that holds others, open to everybody and with a part kept from somebody. */
const holding = (name: string, part: ReturnType<typeof text>) => [
  group({ name: `${name}Group`, fields: [text({ name: "words" }), part] }),
  group({
    name: `${name}Deep`,
    fields: [
      group({ name: "nested", fields: [text({ name: "words" }), part] }),
    ],
  }),
  repeater({ name: `${name}List`, fields: [text({ name: "words" }), part] }),
];
const fields = () => [
  text({ name: "title" }),
  text({ name: "summary" }),
  // Kept whole from one person.
  text({ name: "notes", access: { read: notNarrow } }),
  // Shown changed to one person, by a hook no declaration tells of.
  text({ name: "masked" }),
  text({ name: "locked", access: { update: () => false } }),
  text({ name: "sealed", admin: { hidden: true } }),
  password({ name: "pin" }),
  ...holding("open", text({ name: "part", access: { read: true } })),
  ...holding("ruled", text({ name: "part", access: { read: notNarrow } })),
  ...holding("hidden", text({ name: "part", admin: { hidden: true } })),
  fieldGroup({ name: "openCard", component: "aisopen" }),
  fieldGroup({ name: "ruledCard", component: "aisruled" }),
  fieldGroup({ name: "hiddenCard", component: "aishidden" }),
  // Shown whole to everybody, with a part nobody may change.
  fieldGroup({ name: "fixedCard", component: "aisfixed" }),
  group({
    name: "fixedGroup",
    fields: [
      text({ name: "words" }),
      text({ name: "part", access: { update: () => false } }),
    ],
  }),
  group({
    name: "heldCard",
    fields: [fieldGroup({ name: "card", component: "aisruled" })],
  }),
];
const KEPT_FROM_SOMEBODY = [
  "ruledGroup",
  "ruledDeep",
  "ruledList",
  "ruledCard",
  "heldCard",
  "hiddenGroup",
  "hiddenDeep",
  "hiddenList",
  "hiddenCard",
  "sealed",
];
const OPEN = ["summary", "openGroup", "openDeep", "openList", "openCard"];

describeEachDialect("an AI result kept as a suggestion", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    const card = (slug: string, part: ReturnType<typeof text>) =>
      defineFieldGroup({ slug, fields: [text({ name: "words" }), part] });
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      plugins: [plugin],
      fieldGroups: [
        card("aisopen", text({ name: "part" })),
        card("aisruled", text({ name: "part", access: { read: notNarrow } })),
        card("aishidden", text({ name: "part", admin: { hidden: true } })),
        card(
          "aisfixed",
          text({ name: "part", access: { update: () => false } })
        ),
      ],
      collections: [
        defineCollection({
          slug: POSTS,
          status: true,
          hooks: {
            afterRead: [
              ({ data, user }: { data?: Doc; user?: { id?: string } }) =>
                user?.id === NARROW && data?.masked
                  ? { ...data, masked: "***" }
                  : data,
            ],
          } as never,
          fields: fields(),
        }),
        defineCollection({
          slug: WORDS,
          localized: true,
          status: true,
          fields: [
            text({ name: "title", localized: true }),
            number({ name: "price" }),
          ],
        }),
        defineCollection({
          slug: COUNTED,
          access: {
            read: true,
            update: () => {
              ruleAsked += 1;
              return true;
            },
          },
          fields: [text({ name: "title" })],
        }),
      ],
    });
    expect(t.adapter.dialect).toBe(dialect);
    const all = [POSTS, WORDS, COUNTED];
    for (const id of [EDITOR, NARROW]) {
      await userWhoMay(t, id, "read", all);
      await grantTo(t, id, "update", all);
    }
    await userWhoMay(t, READER, "read", [POSTS]);
    await grantTo(t, EDITOR, "use", ["ai"]);
  }, 300_000);
  afterEach(() => {
    answer = undefined;
    asked = undefined;
    proposed = undefined;
    readsBefore = undefined;
    readElsewhere = () => Promise.resolve();
    keeps = true;
  });
  afterAll(async () => {
    await t?.destroy();
  });

  const make = async (data: Doc = {}): Promise<string> => {
    const { item } = await t.nextly.create({
      collection: POSTS,
      data: { title: "Old", ...data },
      ...trusted,
    });
    return String((item as Doc).id);
  };
  const run = (target: Doc, over: Doc = {}) =>
    t.nextly.ai.run({
      user: { id: EDITOR },
      task: { owner: "@test/ai", name: "propose" },
      input: {},
      target: { collection: POSTS, ...target },
      ...over,
    } as never);
  const refused = async (work: () => Promise<unknown>) => {
    const error = await work().then(
      () => undefined,
      (thrown: unknown) => thrown as { code?: string; publicMessage?: string }
    );
    return { code: String(error?.code), paid: asked !== undefined };
  };
  type Reads = AISuggestionAsked["reads"];
  /** What a run of the task `name` made for the editor says it was made from. */
  const readsOf = async (id: string, name = "propose"): Promise<Reads> => {
    answer = "From AI";
    await run({ id, field: "summary" }, { task: { owner: "@test/ai", name } });
    return asked?.suggestion?.reads ?? [];
  };
  /** Whether each person is told of a suggestion made for the editor, and of which value now. */
  const toldOf = async (
    id: string,
    field: string,
    value: unknown,
    reads: Reads = []
  ) => {
    const told: Record<string, unknown> = {};
    for (const who of [EDITOR, NARROW, READER]) {
      const [one] = await aiSuggestionsShownTo(
        { user: { id: who } } as never,
        { collection: POSTS, id },
        [{ field, proposed: value, reads, madeFor: EDITOR }]
      );
      told[who] = one === null ? "nothing" : { current: one.current };
    }
    return told;
  };
  const NOBODY = {
    [EDITOR]: "nothing",
    [NARROW]: "nothing",
    [READER]: "nothing",
  };

  describe("a run", () => {
    it("proposes the task's result and writes nothing to the entry", async () => {
      const id = await make({ summary: "Before" });
      const before = JSON.stringify(
        await t.adapter.select<Doc>(`dc_${POSTS}`, {})
      );
      answer = "From AI";
      expect(await run({ id, field: "summary" })).toMatchObject({
        suggestion: { id: "kept-1" },
      });
      expect(proposed).toBe("From AI");
      expect(asked?.draft).toBeUndefined();
      expect(asked?.suggestion).toMatchObject({
        entry: { id, summary: "Before" },
        // Only what the entry has, and the person is shown.
        reads: [{ field: "title", mark: expect.any(String) as unknown }],
      });
      expect(
        JSON.stringify(await t.adapter.select<Doc>(`dc_${POSTS}`, {}))
      ).toBe(before);
    });

    it.each(OPEN)(
      "may propose for %s, all of which everybody is shown",
      async field => {
        const id = await make();
        answer = "anything";
        expect(await run({ id, field })).toHaveProperty("suggestion");
      }
    );

    it.each(KEPT_FROM_SOMEBODY)(
      "is refused before the provider is asked for %s, part of which somebody isn't shown, empty as it is",
      async field => {
        const id = await make();
        expect(await refused(() => run({ id, field }))).toEqual({
          code: "INVALID_INPUT",
          paid: false,
        });
      }
    );

    it("is refused, as a draft is, for a field group with a part under an edit rule, before the provider is asked", async () => {
      const id = await make();
      expect(await refused(() => run({ id, field: "fixedCard" }))).toEqual({
        code: "INVALID_INPUT",
        paid: false,
      });
    });

    it.each<[string, Doc]>([
      ["no field", { field: undefined }],
      ["no entry", { id: undefined }],
      ["a field it hasn't got", { field: "Title" }],
      ["a password", { field: "pin" }],
      ["the status", { field: "status" }],
      ["another language", { locale: "de" }],
    ])("is refused where it names %s", async (_what, change) => {
      const id = await make();
      expect(
        await refused(() => run({ id, field: "summary", ...change }))
      ).toEqual({ code: "INVALID_INPUT", paid: false });
    });

    it("is refused for a field every language shows, in a live entry that keeps no drafts, before the provider is asked", async () => {
      const entry = async (status: string) => {
        const { item } = await t.nextly.create({
          collection: WORDS,
          data: { title: "Words", price: 1, status },
          ...trusted,
        });
        return { collection: WORDS, id: String((item as Doc).id) };
      };
      const live = await entry("published");
      answer = 2;
      expect(await refused(() => run({ ...live, field: "price" }))).toEqual({
        code: "INVALID_INPUT",
        paid: false,
      });
      // Its text is one language's own, and an entry nobody sees can be changed.
      expect(await run({ ...live, field: "title" })).toHaveProperty(
        "suggestion"
      );
      const waiting = await entry("draft");
      expect(await run({ ...waiting, field: "price" })).toHaveProperty(
        "suggestion"
      );
    });

    it("is refused where it names no person, and where the provider keeps none", async () => {
      const id = await make();
      expect(
        await refused(() =>
          run({ id, field: "summary" }, { user: undefined, ...trusted })
        )
      ).toEqual({ code: "INVALID_INPUT", paid: false });
      keeps = false;
      answer = "From AI";
      expect(await refused(() => run({ id, field: "summary" }))).toEqual({
        code: "EXTERNAL_SERVICE_ERROR",
        paid: true,
      });
    });

    it("asked only whether an answer is kept is told of the place, and can propose nothing", async () => {
      const id = await make();
      keeps = false;
      expect(
        await run({ id, field: "summary" }, { probe: true })
      ).toMatchObject({ output: { cached: false } });
      expect(asked?.suggestion?.entry).toMatchObject({ id });
      keeps = true;
      answer = "From AI";
      expect(
        await refused(() => run({ id, field: "summary" }, { probe: true }))
      ).toMatchObject({ code: "INTERNAL_ERROR" });
    });
  });

  describe("a suggestion", () => {
    it("is told to whoever may change its field, beside the value it has now", async () => {
      const id = await make({ summary: "Now" });
      expect(await toldOf(id, "summary", "From AI")).toEqual({
        [EDITOR]: { current: "Now" },
        [NARROW]: { current: "Now" },
        [READER]: "nothing",
      });
      expect(await toldOf(id, "locked", "From AI")).toEqual(NOBODY);
      // A part of it nobody may change is the save's to keep back.
      const told = await toldOf(id, "fixedGroup", { words: "w", part: "p" });
      expect(told[NARROW]).toHaveProperty("current");
    });

    it.each(KEPT_FROM_SOMEBODY)(
      "for %s, part of which somebody isn't shown, is told to nobody, as an object, a list or a text",
      async field => {
        const id = await make();
        for (const value of [
          { words: "w", part: "secret" },
          [{ words: "w", part: "secret" }],
          "the secret, in a text",
        ]) {
          expect(await toldOf(id, field, value)).toEqual(NOBODY);
        }
      }
    );

    it("made from a field somebody isn't shown is told to whoever is shown it", async () => {
      const id = await make({ summary: "Now", notes: "the secret" });
      const reads = await readsOf(id, "from-notes");
      expect(await toldOf(id, "summary", "It says: the secret", reads)).toEqual(
        {
          [EDITOR]: { current: "Now" },
          [NARROW]: "nothing",
          [READER]: "nothing",
        }
      );
    });

    it("is told to nobody who is shown its field, or one it was made from, changed by a hook", async () => {
      const id = await make({ summary: "Now", masked: "the secret" });
      for (const [field, reads] of [
        ["masked", []],
        ["summary", await readsOf(id, "from-masked")],
      ] as const) {
        const told = await toldOf(id, field, "It says: the secret", reads);
        expect(told[EDITOR]).toHaveProperty("current");
        expect(told[NARROW]).toBe("nothing");
      }
    });

    it("is told only to the person it was made for once a field it was made from holds another value, and to the rest again once it is back", async () => {
      const id = await make({ summary: "Now", masked: "the secret" });
      const reads = await readsOf(id, "from-masked");
      const hold = (masked: string | null) =>
        t.nextly.update({
          collection: POSTS,
          id,
          data: { masked, _overwrite: true },
          ...trusted,
        } as never);
      const told = () => toldOf(id, "summary", "It says: the secret", reads);
      // Emptied, it looks whole to everybody; what was made from it still tells it.
      await hold(null);
      expect(await told()).toEqual({
        ...NOBODY,
        [EDITOR]: { current: "Now" },
      });
      const [asKey] = await aiSuggestionsShownTo(
        {
          user: { id: EDITOR },
          authenticatedScope: { actorType: "apiKey", permissions: [] },
        } as never,
        { collection: POSTS, id },
        [{ field: "summary", proposed: "x", reads, madeFor: EDITOR }]
      );
      expect(asKey).toBeNull();
      const open = await make({ summary: "Now", title: "A" });
      const fromTitle = await readsOf(open);
      const toldOpen = async () =>
        (await toldOf(open, "summary", "x", fromTitle))[NARROW];
      expect(await toldOpen()).toEqual({ current: "Now" });
      const title = (value: string) =>
        t.nextly.update({
          collection: POSTS,
          id: open,
          data: { title: value, _overwrite: true },
          ...trusted,
        } as never);
      await title("B");
      expect(await toldOpen()).toBe("nothing");
      await title("A");
      expect(await toldOpen()).toEqual({ current: "Now" });
    });

    it("from a run given an input is told only to the person it was made for, signed in themselves", async () => {
      const id = await make({ summary: "Now" });
      const readsWith = async (input: Doc) => {
        answer = "From AI";
        await run({ id, field: "summary" }, { input });
        return asked?.suggestion?.reads ?? [];
      };
      const told = (reads: Reads) =>
        toldOf(id, "summary", "It says: the secret", reads);
      expect((await told(await readsWith({})))[NARROW]).toEqual({
        current: "Now",
      });
      const given = await readsWith({ brief: "the secret" });
      expect(await told(given)).toEqual({
        ...NOBODY,
        [EDITOR]: { current: "Now" },
      });
      expect(JSON.stringify(given)).not.toContain("the secret");
    });

    describe("whose task reads content as it makes its result", () => {
      const toldAfter = async (
        read: (content: AITaskContentReader, id: string) => Promise<unknown>
      ) => {
        const id = await make({ summary: "Now" });
        readElsewhere = content => read(content, id);
        const reads = await readsOf(id, "from-elsewhere");
        return toldOf(id, "summary", "It says: the secret", reads);
      };

      it.each<
        [string, (content: AITaskContentReader, id: string) => Promise<unknown>]
      >([
        ["other entries", content => content.listEntries(WORDS)],
        ["the entry itself", (content, id) => content.findEntryById(POSTS, id)],
        ["a count", content => content.count(WORDS)],
        ["a Single that isn't there", content => content.findSingle("none")],
      ])(
        "is told only to the person it was made for, where it reads %s",
        async (_what, read) => {
          expect(await toldAfter(read)).toEqual({
            ...NOBODY,
            [EDITOR]: { current: "Now" },
          });
        }
      );

      it("is told to the rest too where it reads none, which is said only once its value is made", async () => {
        const told = await toldAfter(() => Promise.resolve());
        expect(told[NARROW]).toEqual({ current: "Now" });
        expect(readsBefore).toContainEqual({ field: "summary", mark: "" });
        expect(asked?.suggestion?.reads).not.toContainEqual({
          field: "summary",
          mark: "",
        });
      });
    });

    it("is judged by the same rules whether or not one waits, so an answer's work doesn't tell", async () => {
      const { item } = await t.nextly.create({
        collection: COUNTED,
        data: { title: "Now" },
        ...trusted,
      });
      const entry = { collection: COUNTED, id: String((item as Doc).id) };
      const askedOf = async (suggestions: AISuggestionAsked[]) => {
        ruleAsked = 0;
        const told = await aiSuggestionsShownTo(
          { user: { id: EDITOR } } as never,
          entry,
          suggestions
        );
        return { told: told.length, ruleAsked };
      };
      const one = await askedOf([
        { field: "title", proposed: "x", reads: [], madeFor: EDITOR },
      ]);
      expect(one.told).toBe(1);
      expect(one.ruleAsked).toBeGreaterThan(0);
      expect(await askedOf([])).toEqual({ told: 0, ruleAsked: one.ruleAsked });
    });

    it("is told to nobody once a part of its field, or of one it was made from, is under a rule", async () => {
      const id = await make({ summary: "Now" });
      const reads = await readsOf(id, "from-group");
      const both = async () => [
        await toldOf(id, "openGroup", { words: "w", part: "secret" }),
        await toldOf(id, "summary", "It says: secret", reads),
      ];
      for (const told of await both()) {
        expect(told[NARROW]).toHaveProperty("current");
      }
      const ruled = fields().map(each =>
        (each as { name?: string }).name === "openGroup"
          ? group({
              name: "openGroup",
              fields: [
                text({ name: "words" }),
                text({ name: "part", access: { read: notNarrow } }),
              ],
            })
          : each
      );
      registerFieldFunctions("collection", POSTS, ruled);
      try {
        expect(await both()).toEqual([NOBODY, NOBODY]);
      } finally {
        registerFieldFunctions("collection", POSTS, fields());
      }
    });

    it("says the same of an entry that isn't there", async () => {
      expect(await toldOf("no-such-entry", "summary", "From AI")).toEqual(
        NOBODY
      );
    });
  });
});
