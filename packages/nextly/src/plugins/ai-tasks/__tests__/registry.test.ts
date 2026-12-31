/**
 * The AI task registry: what a start records from the plugins it starts, the
 * refusals that stop a start, and the context a task's result function gets.
 */
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { z as zodV3 } from "zod/v3";

import { recordedAITasks } from "../../../domains/ai/ai-task-list";
import { apiKeyScope } from "../../../auth/authenticated-scope";
import {
  currentCallerScope,
  currentRequestCaller,
  currentRouteActor,
  runWithCallerScope,
  runWithRequestCaller,
  runWithRouteActor,
} from "../../../auth/caller-scope";
import { NextlyError } from "../../../errors/nextly-error";
import type { AuthUserId } from "../../../types/auth";
import type { PluginDefinition } from "../../plugin-context";
import {
  collectAITasks,
  createAITaskContext,
  forgetAITaskRegistry,
  keepAITasksOf,
  recordStartedAITasks,
  registeredAITask,
} from "../registry";
import type { AITaskDeclaration } from "../types";

function task(over: Partial<AITaskDeclaration> = {}): AITaskDeclaration {
  return {
    name: "alt-text",
    version: 1,
    title: "Alt text",
    description: "Describes an image for people who can't see it.",
    input: z.object({ image: z.string() }),
    output: z.object({ alt: z.string() }),
    role: "vision",
    instructions: "Describe the image in one sentence.",
    resultGoesTo: "suggestion",
    ...over,
  };
}

function plugin(
  name: string,
  aiTasks: unknown[],
  over: Partial<PluginDefinition> = {}
): PluginDefinition {
  return {
    name,
    version: "1.0.0",
    nextly: ">=0.0.1",
    contributes: { aiTasks: aiTasks as AITaskDeclaration[] },
    ...over,
  } as PluginDefinition;
}

/** The refusal's reason and what it names, for the start that throws it. */
function refusalOf(fn: () => unknown): Record<string, unknown> | undefined {
  try {
    fn();
  } catch (error) {
    if (NextlyError.is(error)) return error.logContext ?? {};
    throw error;
  }
  return undefined;
}

/**
 * A start's two steps for `plugins`, all of them started: the check before
 * any database work, then recording what it checked.
 */
function start(plugins: PluginDefinition[]): void {
  recordStartedAITasks(
    collectAITasks(plugins),
    plugins.map(p => p.name)
  );
}

afterEach(() => forgetAITaskRegistry());

describe("the AI tasks a start records", () => {
  it("keeps two owners' tasks of one name apart, by owner-qualified name", () => {
    const tasks = collectAITasks([
      plugin("@test/seo", [task()]),
      plugin("@test/media", [task({ resultGoesTo: "caller" })]),
    ]);
    expect(tasks.map(t => [t.owner, t.name])).toEqual([
      ["@test/seo", "alt-text"],
      ["@test/media", "alt-text"],
    ]);
  });

  it("records them for the AI contract, with where each result goes", () => {
    start([
      plugin("@test/seo", [task()]),
      plugin("@test/media", [
        task({ name: "caption", resultGoesTo: "caller" }),
      ]),
    ]);
    expect(recordedAITasks()).toEqual([
      {
        owner: "@test/seo",
        name: "alt-text",
        role: "vision",
        writesToTarget: true,
      },
      {
        owner: "@test/media",
        name: "caption",
        role: "vision",
        writesToTarget: false,
      },
    ]);
    // Frozen, so code handed one (a provider, a status reader) can't change
    // what later runs see.
    expect(recordedAITasks().every(ref => Object.isFrozen(ref))).toBe(true);
    // Looked up by owner and name, so the other owner's task is never the one found.
    expect(registeredAITask("@test/media", "caption")?.resultGoesTo).toBe(
      "caller"
    );
    expect(registeredAITask("@test/media", "alt-text")).toBeUndefined();
  });

  it("leaves out a turned-off plugin's tasks, and forgets the last start's", () => {
    start([plugin("@test/seo", [task()])]);
    start([
      plugin("@test/seo", [task()], { enabled: false }),
      plugin("@test/media", [task({ name: "caption" })]),
    ]);
    expect(recordedAITasks().map(t => `${t.owner}/${t.name}`)).toEqual([
      "@test/media/caption",
    ]);
    expect(registeredAITask("@test/seo", "alt-text")).toBeUndefined();
  });

  it("records what the start checked, of the plugins that started, whatever their declarations say afterwards", () => {
    const seo = plugin("@test/seo", [task()]);
    const late = plugin("@test/late", [task({ name: "caption" })]);
    const checked = collectAITasks([seo, late]);
    // After the check, as a plugin's init might: one task broken, one added.
    const declared = seo.contributes?.aiTasks ?? [];
    (declared[0] as { output?: unknown }).output = undefined;
    declared.push(task({ name: "added" }));
    // `@test/late` did not start.
    recordStartedAITasks(checked, ["@test/seo"]);
    expect(recordedAITasks().map(t => `${t.owner}/${t.name}`)).toEqual([
      "@test/seo/alt-text",
    ]);
    expect(registeredAITask("@test/seo", "alt-text")?.output).toBeDefined();
  });

  it("records none for a start whose plugins declare none", () => {
    start([plugin("@test/seo", [task()])]);
    start([plugin("@test/plain", [])]);
    expect(recordedAITasks()).toEqual([]);
  });
});

describe("an AI task's name", () => {
  it("of 100 characters is registered whole, counted as the database counts them", () => {
    for (const name of ["a".repeat(100), "😀".repeat(100)]) {
      const [found] = collectAITasks([plugin("@test/seo", [task({ name })])]);
      expect(found?.name).toBe(name);
    }
  });
});

describe("a start refuses", () => {
  it("one owner's two tasks of the same name, naming both", () => {
    expect(
      refusalOf(() =>
        collectAITasks([plugin("@test/seo", [task(), task({ version: 2 })])])
      )
    ).toMatchObject({
      reason: "ai-task-name-taken",
      plugin: "@test/seo",
      task: "alt-text",
    });
  });

  it.each([
    ["no name", undefined],
    ["an empty name", ""],
  ])("a task with %s, naming its owner", (_what, name) => {
    expect(
      refusalOf(() =>
        collectAITasks([plugin("@test/seo", [task({ name: name as never })])])
      )
    ).toMatchObject({ reason: "ai-task-no-name", plugin: "@test/seo" });
  });

  it("a task whose name is past 100 characters, naming it, its owner and the limit", () => {
    const name = "a".repeat(101);
    expect(
      refusalOf(() => collectAITasks([plugin("@test/seo", [task({ name })])]))
    ).toMatchObject({
      reason: "ai-task-name-too-long",
      plugin: "@test/seo",
      task: name,
      limit: 100,
    });
  });

  it("a name of 101 characters counted as the database counts them, not as JavaScript's length", () => {
    expect(
      refusalOf(() =>
        collectAITasks([
          plugin("@test/seo", [task({ name: "😀".repeat(101) })]),
        ])
      )
    ).toMatchObject({ reason: "ai-task-name-too-long", limit: 100 });
  });

  it("a task with no input shape, naming it and its owner", () => {
    expect(
      refusalOf(() =>
        collectAITasks([
          plugin("@test/seo", [task({ input: undefined as never })]),
        ])
      )
    ).toMatchObject({
      reason: "ai-task-no-input",
      plugin: "@test/seo",
      task: "alt-text",
    });
  });

  it("a task with no output shape, naming it and its owner", () => {
    expect(
      refusalOf(() =>
        collectAITasks([
          plugin("@test/seo", [task({ output: undefined as never })]),
        ])
      )
    ).toMatchObject({
      reason: "ai-task-no-output",
      plugin: "@test/seo",
      task: "alt-text",
    });
  });

  it.each([
    ["none", undefined],
    ["one no model answers", "telepathy"],
  ])("a task with %s as its role, naming it and its owner", (_what, role) => {
    expect(
      refusalOf(() =>
        collectAITasks([plugin("@test/seo", [task({ role: role as never })])])
      )
    ).toMatchObject({
      reason: "ai-task-no-role",
      plugin: "@test/seo",
      task: "alt-text",
    });
  });

  it("nothing from a turned-off plugin, whose tasks are not read", () => {
    expect(
      refusalOf(() =>
        collectAITasks([
          plugin("@test/seo", [task(), task()], { enabled: false }),
        ])
      )
    ).toBeUndefined();
  });
});

/** A shape whose lazy part builds a new schema each time it is read. */
function rebuiltEachTime(): z.ZodType {
  return z.object({
    name: z.string(),
    child: z.lazy(() => rebuiltEachTime()).optional(),
  });
}

describe("a start refuses a task it cannot describe to a provider", () => {
  it.each([
    ["a lazy part that rebuilds itself", "input", { input: rebuiltEachTime() }],
    [
      "two parts that share one schema id",
      "output",
      {
        output: z.object({
          a: z.string().meta({ id: "shared" }),
          b: z.number().meta({ id: "shared" }),
        }),
      },
    ],
    [
      "a zod 3 schema",
      "input",
      { input: zodV3.object({ image: zodV3.string() }) as never },
    ],
  ])(
    "with %s, naming the plugin, the task and the shape",
    (_what, shape, over) => {
      expect(
        refusalOf(() =>
          collectAITasks([
            plugin("@test/media", [task(over as Partial<AITaskDeclaration>)]),
          ])
        )
      ).toEqual({
        reason: "ai-task-shape-undescribable",
        plugin: "@test/media",
        task: "alt-text",
        shape,
      });
    }
  );

  it("and so never registers it, nor any task of that start", () => {
    start([plugin("@test/seo", [task({ name: "caption" })])]);
    expect(() =>
      start([
        plugin("@test/seo", [task({ name: "caption" })]),
        plugin("@test/media", [task({ input: rebuiltEachTime() })]),
      ])
    ).toThrow();
    // The refused start recorded nothing over the last one.
    expect(registeredAITask("@test/media", "alt-text")).toBeUndefined();
    expect(recordedAITasks().map(t => `${t.owner}/${t.name}`)).toEqual([
      "@test/seo/caption",
    ]);
  });
});

describe("a start refuses a task whose declaration is malformed", () => {
  it.each([
    ["a version of 0", { version: 0 }, "ai-task-bad-version"],
    ["a fractional version", { version: 1.5 }, "ai-task-bad-version"],
    [
      "a version that is text",
      { version: "1" as never },
      "ai-task-bad-version",
    ],
    [
      "no instructions",
      { instructions: undefined as never },
      "ai-task-no-instructions",
    ],
    ["blank instructions", { instructions: "  " }, "ai-task-no-instructions"],
    ["reads that are text", { reads: "image" as never }, "ai-task-bad-reads"],
    ["reads holding a number", { reads: [1] as never }, "ai-task-bad-reads"],
    ["a bulk that is text", { bulk: "yes" as never }, "ai-task-bad-bulk"],
    [
      "a cost hint missing its output tokens",
      { costHint: { inputTokens: 100 } as never },
      "ai-task-bad-cost-hint",
    ],
    [
      "a cost hint of fractional tokens",
      { costHint: { inputTokens: 1.5, outputTokens: 10 } },
      "ai-task-bad-cost-hint",
    ],
    [
      "a cost hint of negative tokens",
      { costHint: { inputTokens: 10, outputTokens: -1 } },
      "ai-task-bad-cost-hint",
    ],
    [
      "a result target it can't have",
      { resultGoesTo: "publish" as never },
      "ai-task-bad-result-target",
    ],
  ])("with %s, naming the plugin and the task", (_what, over, reason) => {
    expect(
      refusalOf(() =>
        collectAITasks([
          plugin("@test/media", [task(over as Partial<AITaskDeclaration>)]),
        ])
      )
    ).toEqual({ reason, plugin: "@test/media", task: "alt-text" });
  });

  // A result only ever waits for a person, as a draft or a suggestion, or goes back to its caller.
  it.each(["publish", "unpublish", "delete", "email", "settings"])(
    "with a result that goes to %s, naming it",
    target => {
      const declared = task({ resultGoesTo: target as never });
      let refused: unknown;
      try {
        collectAITasks([plugin("@test/media", [declared])]);
      } catch (error) {
        refused = error;
      }
      expect(refused).toMatchObject({
        logMessage: expect.stringContaining(
          `with a result that goes to "${target}"`
        ) as unknown,
      });
    }
  );
});

describe("what a start tells a provider of each task", () => {
  it("is described once, frozen, on the registered task, with its abilities as declared", () => {
    start([
      plugin("@test/media", [
        task({
          abilities: { imageInput: true },
          reads: ["image"],
          cacheable: true,
        }),
      ]),
    ]);
    const described = registeredAITask(
      "@test/media",
      "alt-text"
    )?.providerDeclaration;
    expect(described).toMatchObject({
      version: 1,
      instructions: "Describe the image in one sentence.",
      reads: ["image"],
      resultGoesTo: "suggestion",
      cacheable: true,
      abilities: { imageInput: true, structuredOutput: false },
    });
    expect(Object.isFrozen(described)).toBe(true);
    expect(Object.isFrozen(described?.abilities)).toBe(true);
    expect(Object.isFrozen(described?.reads)).toBe(true);
    expect(Object.isFrozen(described?.input)).toBe(true);
  });

  it("carries the task's bulk mark and cost hint, false and none where it gives neither", () => {
    start([
      plugin("@test/media", [
        task({ bulk: true, costHint: { inputTokens: 900, outputTokens: 40 } }),
      ]),
      plugin("@test/seo", [task({ name: "caption" })]),
    ]);
    const marked = registeredAITask(
      "@test/media",
      "alt-text"
    )?.providerDeclaration;
    expect(marked).toMatchObject({
      bulk: true,
      costHint: { inputTokens: 900, outputTokens: 40 },
    });
    expect(Object.isFrozen(marked?.costHint)).toBe(true);
    expect(
      registeredAITask("@test/seo", "caption")?.providerDeclaration
    ).toMatchObject({ bulk: false, costHint: null });
  });
});

describe("the context a task's result function gets", () => {
  /** A caller who still stands: the run's recheck, answering yes. */
  const stands = async (): Promise<void> => undefined;
  const person = { id: "u1" as AuthUserId, email: "ana@example.test" };

  /** A collection service whose every method records how it was called. */
  function service() {
    const calls: Array<[string, unknown[]]> = [];
    const method =
      (name: string) =>
      async (...args: unknown[]) => {
        calls.push([name, args]);
        return name === "count" ? 0 : { items: [] };
      };
    const content = Object.fromEntries(
      [
        "listEntries",
        "findEntryById",
        "count",
        "createEntry",
        "updateEntry",
        "deleteEntry",
        "rewriteField",
      ].map(name => [name, method(name)])
    );
    return { calls, content };
  }

  it("reads as the person, whatever the task passes after its own arguments", async () => {
    const { calls, content } = service();
    const ctx = createAITaskContext({
      recheckCaller: stands,
      content: content as never,
      person,
      scope: null,
      claims: null,
    });
    const reader = ctx.content as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    // A task asking to read as the system: the extra argument is not read.
    await reader.listEntries("posts", { where: { a: 1 } }, { as: "system" });
    await reader.findEntryById("posts", "p1", { as: "system" });
    await reader.count("posts", { search: "x" }, { as: "system" });
    const asPerson = { as: "user", user: person };
    expect(calls).toEqual([
      ["listEntries", ["posts", { where: { a: 1 } }, asPerson]],
      ["findEntryById", ["posts", "p1", asPerson]],
      ["count", ["posts", { search: "x" }, asPerson]],
    ]);
  });

  it("reads with an API key's own scope, on every read, when the run acts for a key", async () => {
    const { calls, content } = service();
    // Narrower than its owner: judged on this, not on the owner's roles.
    const scope = apiKeyScope([
      { slug: "read-notes", action: "read", resource: "notes" },
    ]);
    const ctx = createAITaskContext({
      recheckCaller: stands,
      content: content as never,
      person,
      scope,
      claims: null,
    });
    await ctx.content.listEntries("posts");
    await ctx.content.findEntryById("posts", "p1");
    await ctx.content.count("posts");
    const asKey = { as: "user", user: person, authenticatedScope: scope };
    expect(calls).toEqual([
      ["listEntries", ["posts", undefined, asKey]],
      ["findEntryById", ["posts", "p1", asKey]],
      ["count", ["posts", undefined, asKey]],
    ]);
  });

  it("asks the caller again before every read, and reads nothing once they no longer stand", async () => {
    const { calls, content } = service();
    const singleReads: string[] = [];
    const singles = {
      get: async (slug: string) => {
        singleReads.push(slug);
        return { success: true, statusCode: 200, data: { id: "s" } };
      },
    };
    let standing = true;
    const asked: number[] = [];
    const ctx = createAITaskContext({
      recheckCaller: async () => {
        asked.push(calls.length + singleReads.length);
        if (!standing) throw NextlyError.authRequired();
      },
      content: content as never,
      singles: () => singles as never,
      person,
      scope: null,
      claims: null,
    });
    const reads = [
      () => ctx.content.listEntries("posts"),
      () => ctx.content.findEntryById("posts", "p1"),
      () => ctx.content.count("posts"),
    ];
    for (const read of reads) await read();
    // Asked before each read was made, not after.
    expect(asked).toEqual([0, 1, 2]);
    standing = false;
    // A Single's read too, refused before its source is reached.
    for (const read of [...reads, () => ctx.content.findSingle("site")]) {
      const refused = await read().then(
        () => undefined,
        (error: unknown) => error
      );
      expect(NextlyError.is(refused) && refused.code).toBe("AUTH_REQUIRED");
    }
    expect(calls).toHaveLength(3);
    expect(singleReads).toEqual([]);
  });

  it("refuses to build one with no way to ask the caller again, rather than reading on what was captured", () => {
    const { content } = service();
    let refused: unknown;
    try {
      createAITaskContext({
        recheckCaller: undefined as never,
        content: content as never,
        person,
        scope: null,
        claims: null,
      });
    } catch (error) {
      refused = error;
    }
    expect(NextlyError.is(refused) && refused.logContext?.reason).toBe(
      "ai-task-context-without-recheck"
    );
  });

  it("refuses to build one whose caller's scope isn't stated", () => {
    const { content } = service();
    let refused: unknown;
    try {
      createAITaskContext({
        recheckCaller: stands,
        content: content as never,
        person,
        scope: undefined as never,
        claims: null,
      });
    } catch (error) {
      refused = error;
    }
    expect(NextlyError.is(refused) && refused.logContext?.reason).toBe(
      "ai-task-context-without-scope"
    );
  });

  it("holds four reads and no write, and nothing that reaches a model, a key or the network", async () => {
    const { calls, content } = service();
    const ctx = createAITaskContext({
      recheckCaller: stands,
      content: content as never,
      person,
      scope: null,
      claims: null,
    });
    // A task that goes looking for anything beyond the four reads.
    const looking = task({
      toResult: (_output, context) => {
        const found: string[] = [];
        const seen = context as unknown as Record<string, unknown>;
        for (const key of Object.keys(seen))
          if (key !== "content") found.push(key);
        for (const name of [
          "provider",
          "key",
          "apiKey",
          "fetch",
          "env",
          "services",
          "plugins",
        ]) {
          if (name in seen) found.push(name);
        }
        const reader = context.content as unknown as Record<string, unknown>;
        for (const name of [
          "createEntry",
          "updateEntry",
          "deleteEntry",
          "rewriteField",
        ]) {
          if (name in reader) found.push(`content.${name}`);
        }
        return found;
      },
    });
    expect(await looking.toResult?.({ alt: "x" }, ctx)).toEqual([]);
    expect(Object.keys(ctx)).toEqual(["content"]);
    expect(Object.keys(ctx.content).sort()).toEqual([
      "count",
      "findEntryById",
      "findSingle",
      "listEntries",
    ]);
    // Not the service itself, which a task could call with its own options.
    expect(ctx.content).not.toBe(content);
    // Frozen, so a task cannot add what it was not given.
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(Object.isFrozen(ctx.content)).toBe(true);
    expect(calls).toEqual([]);
  });

  it.each([
    ["no person", undefined],
    ["a person with no id", { email: "ana@example.test" }],
  ])(
    "refuses to build one for %s, which would read as the system",
    (_what, who) => {
      const { content } = service();
      let refused: unknown;
      try {
        createAITaskContext({
          recheckCaller: stands,
          content: content as never,
          person: who as never,
          scope: null,
          claims: null,
        });
      } catch (error) {
        refused = error;
      }
      expect(NextlyError.is(refused) && refused.code).toBe("AUTH_REQUIRED");
    }
  );

  it("carries the caller's claims on the person every read is judged as, the identity winning over a claim of its name", async () => {
    const { calls, content } = service();
    const ctx = createAITaskContext({
      recheckCaller: stands,
      content: content as never,
      person,
      scope: null,
      // A token claim named like the identity must not replace it.
      claims: { tenant: "acme", id: "forged", email: "forged@x.test" },
    });
    await ctx.content.listEntries("posts");
    await ctx.content.findEntryById("posts", "p1");
    await ctx.content.count("posts");
    const asTenant = {
      as: "user",
      user: { tenant: "acme", id: "u1", email: "ana@example.test" },
    };
    expect(calls).toEqual([
      ["listEntries", ["posts", undefined, asTenant]],
      ["findEntryById", ["posts", "p1", asTenant]],
      ["count", ["posts", undefined, asTenant]],
    ]);
  });

  it("refuses to build one whose caller's claims aren't stated, rather than reading as if there were none", () => {
    const { content } = service();
    let refused: unknown;
    try {
      createAITaskContext({
        recheckCaller: stands,
        content: content as never,
        person,
        scope: null,
        claims: undefined as never,
      });
    } catch (error) {
      refused = error;
    }
    expect(NextlyError.is(refused) && refused.logContext?.reason).toBe(
      "ai-task-context-without-claims"
    );
  });

  /** A Singles service whose read records the options it was asked with. */
  function singles() {
    const asked: Array<[string, Record<string, unknown>]> = [];
    const service = {
      get: async (slug: string, options: Record<string, unknown>) => {
        asked.push([slug, options]);
        return { success: true, statusCode: 200, data: { id: "s1", slug } };
      },
    };
    return { asked, singles: () => service as never };
  }

  it("reads a Single as the person, with the key's scope and the claims, creating nothing, whatever the task passes after the slug", async () => {
    const { content } = service();
    const { asked, singles: source } = singles();
    // Narrower than its owner, and carrying its own role, so the caller is
    // resolved without asking the database for the owner's.
    const scope = apiKeyScope(
      [{ slug: "read-site", action: "read", resource: "site" }],
      ["reviewer"]
    );
    const ctx = createAITaskContext({
      recheckCaller: stands,
      content: content as never,
      singles: source,
      person,
      scope,
      claims: { tenant: "acme" },
    });
    const reader = ctx.content as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    // A task asking to read as the system, and for more than a depth: only
    // the depth is read, and nothing after the options.
    await expect(
      reader.findSingle(
        "site",
        {
          depth: 0,
          as: "system",
          overrideAccess: true,
          select: { motto: true },
          populate: { author: true },
          createIfMissing: true,
        },
        { as: "system" }
      )
    ).resolves.toEqual({ id: "s1", slug: "site" });
    // With no options, no depth is named and the read's own default holds.
    await reader.findSingle("site");
    expect(asked).toHaveLength(2);
    const [slug, options] = asked[0] ?? [];
    expect(slug).toBe("site");
    expect(options).toMatchObject({
      depth: 0,
      overrideAccess: false,
      authenticatedScope: scope,
      createIfMissing: false,
      whenAbsent: "default",
      user: { id: "u1", tenant: "acme", roles: ["reviewer"] },
    });
    for (const named of ["select", "populate", "as"]) {
      expect(options).not.toHaveProperty(named);
    }
    expect(asked[1]?.[1]).not.toHaveProperty("depth");
  });

  it("reads a task's options before a read leaves the request, so none of its code runs outside it", async () => {
    const keyScope = apiKeyScope([
      { slug: "read-posts", action: "read", resource: "posts" },
    ]);
    // Options whose getters say which frame they ran in.
    const ranIn: unknown[] = [];
    const watched = <T>(value: T) => ({
      get where() {
        ranIn.push(currentCallerScope());
        return value;
      },
    });
    const singleOptions = {
      get depth() {
        ranIn.push(currentCallerScope());
        return 0;
      },
    };
    // The service reads every option it is handed, as the real one does.
    const touch = (options: unknown) =>
      JSON.parse(JSON.stringify(options ?? {})) as unknown;
    const content = {
      listEntries: async (_c: string, options: unknown) => {
        touch(options);
        return { data: [] };
      },
      findEntryById: async () => ({}),
      count: async (_c: string, options: unknown) => {
        touch(options);
        return 0;
      },
    };
    const singles = {
      get: async () => ({ success: true, statusCode: 200, data: { id: "s" } }),
    };
    const ctx = createAITaskContext({
      recheckCaller: stands,
      content: content as never,
      singles: () => singles as never,
      person,
      scope: null,
      claims: null,
    });
    await runWithCallerScope(keyScope, async () => {
      await ctx.content.listEntries("posts", watched({ a: 1 }) as never);
      await ctx.content.count("posts", watched({ a: 1 }) as never);
      await ctx.content
        .findSingle("site", singleOptions)
        .catch(() => undefined);
    });
    // Every getter ran, each in the request's frame, never in the read's.
    expect(ranIn.length).toBeGreaterThanOrEqual(3);
    expect(ranIn.every(scope => scope === keyScope)).toBe(true);
  });

  it("makes each read outside the request around it, which is left as it was for what follows", async () => {
    // A request pinned to an admin key's scope, with its own caller and actor.
    const keyScope = apiKeyScope([
      { slug: "read-posts", action: "read", resource: "posts" },
      { slug: "update-posts", action: "update", resource: "posts" },
    ]);
    const requestCaller = Object.freeze({
      userId: "admin",
      actor: Object.freeze({ type: "user" as const, id: "admin" }),
    });
    const routeActor = Object.freeze({
      userId: "admin",
      actor: Object.freeze({ type: "user" as const, id: "admin" }),
    });
    const seen: unknown[] = [];
    const ambient = () => [
      currentCallerScope(),
      currentRequestCaller(),
      currentRouteActor(),
    ];
    const read = async () => {
      seen.push(ambient());
      return { data: [] };
    };
    const content = {
      listEntries: read,
      findEntryById: read,
      count: read,
    };
    const singles = {
      get: async () => {
        seen.push(ambient());
        return { success: true, statusCode: 200, data: { id: "s1" } };
      },
    };
    const ctx = createAITaskContext({
      recheckCaller: stands,
      content: content as never,
      singles: () => singles as never,
      person,
      scope: null,
      claims: null,
    });
    const after = await runWithCallerScope(keyScope, () =>
      runWithRequestCaller(requestCaller as never, () =>
        runWithRouteActor(routeActor as never, async () => {
          await ctx.content.listEntries("posts");
          await ctx.content.findEntryById("posts", "p1");
          await ctx.content.count("posts");
          // A Single read resolves the session's roles from the database;
          // its frame is what is asked here, so the lookup is left to fail.
          await ctx.content.findSingle("site").catch(() => undefined);
          return ambient();
        })
      )
    );
    // Each read saw none of the request's scope, caller or actor...
    expect(seen.slice(0, 3)).toEqual([
      [undefined, undefined, undefined],
      [undefined, undefined, undefined],
      [undefined, undefined, undefined],
    ]);
    // ...and the code after them still runs in the request as it was.
    expect(after).toEqual([keyScope, requestCaller, routeActor]);
  });

  it("refuses a Single read where no Singles service was handed, rather than reading another way", async () => {
    const { content } = service();
    const ctx = createAITaskContext({
      recheckCaller: stands,
      content: content as never,
      person,
      scope: null,
      claims: null,
    });
    const error = await ctx.content.findSingle("site").then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    expect(NextlyError.is(error) && error.code).toBe("INTERNAL_ERROR");
  });
});

describe("a configuration reload that turns a plugin off", () => {
  it("stops listing and running its tasks, and brings them back when it is on again", () => {
    start([
      plugin("@test/seo", [task()]),
      plugin("@test/media", [task({ name: "caption" })]),
    ]);
    keepAITasksOf(new Set(["@test/media"]));
    expect(recordedAITasks().map(t => `${t.owner}/${t.name}`)).toEqual([
      "@test/media/caption",
    ]);
    expect(registeredAITask("@test/seo", "alt-text")).toBeUndefined();

    keepAITasksOf(new Set(["@test/seo", "@test/media"]));
    expect(recordedAITasks().map(t => `${t.owner}/${t.name}`)).toEqual([
      "@test/seo/alt-text",
      "@test/media/caption",
    ]);
    expect(registeredAITask("@test/seo", "alt-text")?.owner).toBe("@test/seo");
  });

  it("adds nothing for a plugin the start did not record", () => {
    start([plugin("@test/media", [task({ name: "caption" })])]);
    keepAITasksOf(new Set(["@test/media", "@test/late"]));
    expect(recordedAITasks().map(t => `${t.owner}/${t.name}`)).toEqual([
      "@test/media/caption",
    ]);
  });

  it("is undone by the next start, which records its own tasks unsuspended", () => {
    start([plugin("@test/seo", [task()])]);
    keepAITasksOf(new Set());
    start([plugin("@test/seo", [task()])]);
    expect(recordedAITasks().map(t => t.owner)).toEqual(["@test/seo"]);
  });
});
