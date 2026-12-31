/**
 * Core's AI service against a stub provider: what it hands the provider, what
 * it refuses before the provider is asked, and the one usage event every run
 * ends in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { scopeHoldsSuperAdmin } from "../../../auth/authenticated-scope";
import { runWithAccessMemo } from "../../../auth/access/request-memo";
import {
  currentCallerScope,
  currentRequestCaller,
  runWithCallerScope,
  runWithRequestCaller,
} from "../../../auth/caller-scope";
import type { AuthContext } from "../../../auth/middleware";
import { NextlyError } from "../../../errors/nextly-error";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import {
  collectAITasks,
  forgetAITaskRegistry,
  recordStartedAITasks,
  registeredAITask,
  type AITaskRunDeclaration,
} from "../../../plugins/ai-tasks/registry";
import type { AITaskDeclaration } from "../../../plugins/ai-tasks/types";
import {
  type AIProvider,
  type AIProviderRunRequest,
  type AIProviderStatus,
  type AIProviderStream,
  type AIRunTarget,
  type AITaskRef,
  type AIUsageEvent,
} from "../ai-contract";
import {
  AI_RUN_READER_MAX_MS,
  captureAICaller,
  createAIService,
  STREAM_USAGE_WAIT_MS,
  type AICallerStanding,
  type AIServiceDeps,
} from "../ai-service";
import {
  aiLockedOff,
  aiTurnedOff,
  forgetAILock,
  recordAILock,
} from "../ai-switch";
import { recordedAITasks } from "../ai-task-list";
import {
  emitAIUsage,
  onAIUsage,
  USAGE_LISTENER_WAIT_MS,
} from "../ai-usage-events";
import { consoleLogger } from "../../../shared/types";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

const ALT_TEXT: AITaskRef = {
  owner: "@nextlyhq/plugin-ai",
  name: "alt-text",
  role: "vision",
  writesToTarget: true,
};
const SUMMARY: AITaskRef = {
  owner: "plugin-seo",
  name: "summary",
  role: "writer",
  writesToTarget: false,
};

const USAGE = {
  model: "stub-model",
  tokensIn: 12,
  tokensOut: 34,
  estimatedCostMicroUsd: 56,
};

/**
 * The permissions the stub provider declares for the three, as the AI
 * package declares its own. Core names none of them.
 */
const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
};

/** A provider that records what it was asked, with every role mapped. */
function stubProvider(roles: Partial<Record<string, boolean>> = {}) {
  // Its own state, named apart from the contract's optional `settings()`.
  const mapped = {
    roles: { vision: true, writer: true, embedding: true, ...roles },
  };
  const asked: AIProviderRunRequest[] = [];
  const provider = {
    mapped,
    asked,
    permissions: { ...DECLARED },
    // Typed as the contract's answer, so a case may hand back fewer roles.
    status: vi.fn((): AIProviderStatus => ({ roles: { ...mapped.roles } })),
    run: vi.fn(async (request: AIProviderRunRequest) => {
      asked.push(request);
      return { output: { alt: "A red bicycle" }, usage: USAGE };
    }),
    stream: vi.fn(
      async (request: AIProviderRunRequest): Promise<AIProviderStream> => {
        asked.push(request);
        return {
          text: (async function* () {
            yield "A red ";
            yield "bicycle";
          })(),
          usage: Promise.resolve(USAGE),
        };
      }
    ),
    embed: vi.fn(async () => ({ vectors: [[0.1, 0.2]], usage: USAGE })),
  } satisfies AIProvider & Record<string, unknown>;
  return provider;
}

function person(id = "user-1"): AuthContext {
  return { userId: id, permissions: [], roles: [], authMethod: "session" };
}

const ALL_AI = ["use-ai", "run-bulk-ai-jobs", "manage-ai-settings"];

interface Setup {
  provider?: AIProvider;
  off?: boolean;
  held?: readonly string[];
  /** Target permissions the caller holds, as `read-posts`. */
  targets?: readonly string[];
  tasks?: readonly AITaskRef[];
  /** The declaration each task registered, keyed `owner/name`. */
  shapes?: Readonly<Record<string, AITaskRunDeclaration>>;
  /** The plugins the boot recorded as kept quiet for the lock. */
  quiet?: readonly string[];
  /** What a run's reader reads through, when the case reads content. */
  content?: ReturnType<typeof contentSources>;
  /** Where a run asks again whether its caller stands: standing by default. */
  standing?: AICallerStanding;
}

function setup(options: Setup = {}) {
  const events: AIUsageEvent[] = [];
  const env = { off: options.off ?? false };
  const authorizeTarget = vi.fn(
    async (_caller: AuthContext, action: string, target: AIRunTarget) => {
      if (!(options.targets ?? []).includes(`${action}-${target.collection}`)) {
        throw NextlyError.forbidden();
      }
    }
  );
  const held = (permission: { action: string; resource: string }) =>
    (options.held ?? ALL_AI).includes(
      `${permission.action}-${permission.resource}`
    );
  // Resolving the provider runs its plugin's factory; counted so a test can
  // say it was never reached for.
  const resolveProvider = vi.fn(() => options.provider);
  const reads = options.content;
  const deps: AIServiceDeps = {
    provider: resolveProvider,
    turnedOff: () => env.off,
    quietPlugins: () => options.quiet ?? [],
    tasks: () => options.tasks ?? [ALT_TEXT, SUMMARY],
    holds: async (_caller, permission) => held(permission),
    // Names the permission it refused, so a test sees which one was asked.
    requirePermission: async (_caller, permission) => {
      if (!held(permission)) {
        throw new NextlyError({
          code: "FORBIDDEN",
          publicMessage: `refused ${permission.action}-${permission.resource}`,
        });
      }
    },
    authorizeTarget,
    mayTarget: async (_caller, action, target) =>
      (options.targets ?? []).includes(`${action}-${target.collection}`),
    emit: async event => {
      events.push(event);
    },
    now: () => new Date("2026-11-27T10:00:00Z"),
    ...(reads === undefined ? {} : { contentSources: () => reads.sources }),
    callerStanding: options.standing ?? callerStanding().standing,
    ...(options.shapes === undefined
      ? {}
      : {
          declaration: (task: AITaskRef) =>
            options.shapes?.[`${task.owner}/${task.name}`],
        }),
  };
  return {
    service: createAIService(deps),
    events,
    env,
    authorizeTarget,
    resolveProvider,
  };
}

async function refusal(promise: Promise<unknown>): Promise<NextlyError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!NextlyError.is(error)) throw new Error("expected a NextlyError");
  return error;
}

describe("the AI contract against a stub provider", () => {
  it("runs a task, handing the provider the task, input, target, person and agent", async () => {
    const provider = stubProvider();
    const { service } = setup({
      provider,
      targets: ["read-posts", "update-posts"],
    });

    const result = await service.run(person("ana"), {
      task: { owner: "@nextlyhq/plugin-ai", name: "alt-text" },
      input: { image: "media-1" },
      target: { collection: "posts", id: "p1" },
      agent: { id: "agent-7", name: "Claude Desktop" },
    });

    expect(result).toEqual({ output: { alt: "A red bicycle" }, usage: USAGE });
    expect(provider.asked).toEqual([
      {
        task: ALT_TEXT,
        input: { image: "media-1" },
        target: { collection: "posts", id: "p1" },
        personId: "ana",
        agent: { id: "agent-7", name: "Claude Desktop" },
        startedBy: "agent",
        jobId: null,
        recheckCaller: expect.any(Function),
        used: expect.any(Function),
      },
    ]);
  });

  it("streams a task's text as the provider sends it", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    const chunks: string[] = [];
    for await (const chunk of await service.stream(person(), {
      task: { owner: "plugin-seo", name: "summary" },
      input: "text",
    })) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual(["A red ", "bicycle"]);
  });

  it("embeds text through the provider", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    await expect(
      service.embed(person(), { texts: ["hello"] })
    ).resolves.toEqual({ vectors: [[0.1, 0.2]], usage: USAGE });
    expect(provider.embed).toHaveBeenCalledWith({
      texts: ["hello"],
      personId: "user-1",
      agent: null,
    });
  });

  it("reports configured, which roles have a model, the caller's permissions and their tasks", async () => {
    const { service } = setup({
      provider: stubProvider({ writer: false }),
      held: ["use-ai"],
    });
    await expect(service.status(person())).resolves.toEqual({
      configured: true,
      roles: {
        fast: false,
        writer: false,
        vision: true,
        embedding: true,
        image: false,
      },
      permissions: { use: true, bulk: false, manage: false },
      tasks: [
        {
          owner: "@nextlyhq/plugin-ai",
          name: "alt-text",
          role: "vision",
          bulk: false,
          available: true,
        },
        {
          owner: "plugin-seo",
          name: "summary",
          role: "writer",
          bulk: false,
          available: false,
          reason: "no-model-for-role",
        },
      ],
    });
  });
});

describe("with no AI package", () => {
  it("reports not configured, no role with a model, and every task unavailable", async () => {
    const { service } = setup();
    const status = await service.status(person());
    expect(status.configured).toBe(false);
    expect(status.reason).toBe("no-ai-package");
    expect(Object.values(status.roles).every(has => !has)).toBe(true);
    expect(status.tasks.map(t => [t.name, t.available, t.reason])).toEqual([
      ["alt-text", false, "not-configured"],
      ["summary", false, "not-configured"],
    ]);
  });

  it("refuses every run with a message that says how to set AI up", async () => {
    const { service } = setup();
    const args = { task: { owner: "plugin-seo", name: "summary" }, input: "x" };
    for (const attempt of [
      service.run(person(), args),
      service.stream(person(), args),
      service.embed(person(), { texts: ["x"] }),
      service.checkBulkJob(person()),
    ]) {
      const error = await refusal(attempt);
      expect(error.code).toBe("SERVICE_UNAVAILABLE");
      expect(error.publicMessage).toContain("@nextlyhq/plugin-ai");
      // No command is named that the CLI does not have.
      expect(error.publicMessage).not.toContain("nextly ai");
    }
  });
});

describe("the environment switch", () => {
  it("behaves as if no package were configured, and asks the provider nothing", async () => {
    const provider = stubProvider();
    const { service, env } = setup({ provider });
    env.off = true;

    const status = await service.status(person());
    expect(status).toMatchObject({ configured: false, reason: "turned-off" });
    expect(status.tasks.every(t => t.reason === "not-configured")).toBe(true);
    const error = await refusal(
      service.run(person(), {
        task: { owner: "plugin-seo", name: "summary" },
        input: "x",
      })
    );
    expect(error.code).toBe("SERVICE_UNAVAILABLE");
    // Both places the lock is set are named, since either may be the one.
    expect(error.publicMessage).toContain("NEXTLY_AI=off");
    expect(error.publicMessage).toContain('ai: "off"');
    expect(provider.run).not.toHaveBeenCalled();
    expect(provider.status).not.toHaveBeenCalled();
  });

  it("keeps the provider's settings, so turning it back on restores AI as it was", async () => {
    const provider = stubProvider({ writer: false });
    const before = structuredClone(provider.mapped);
    const { service, env } = setup({ provider });
    const on = await service.status(person());

    env.off = true;
    await service.status(person());
    env.off = false;

    expect(provider.mapped).toEqual(before);
    await expect(service.status(person())).resolves.toEqual(on);
  });

  it.each([
    [undefined, false],
    ["", false],
    ["on", false],
    ["0", false],
    ["false", false],
    ["disabled", false],
    ["off", true],
    [" OFF ", true],
    ["Off", true],
  ])("NEXTLY_AI=%j locks AI off: %s", (value, off) => {
    expect(aiLockedOff({ environment: { NEXTLY_AI: value } })).toBe(off);
  });

  it("is locked by the configuration's setting too, which cannot lift the environment's", () => {
    expect(aiLockedOff({ environment: {}, configuration: true })).toBe(true);
    expect(
      aiLockedOff({ environment: { NEXTLY_AI: "off" }, configuration: false })
    ).toBe(true);
    expect(aiLockedOff({ environment: {}, configuration: false })).toBe(false);
  });
});

describe("the plugins kept quiet while AI is turned off", () => {
  const QUIET = ["@test/ai", "@acme/writer"];

  it("names them, the providers and those needing AI, as the boot recorded them", async () => {
    const { service, env } = setup({ provider: stubProvider(), quiet: QUIET });
    env.off = true;
    const status = await service.status(person());
    expect(status).toMatchObject({ reason: "turned-off" });
    expect(status.quietPlugins).toEqual(QUIET);
  });

  it("names none when the boot kept none quiet", async () => {
    const { service, env } = setup();
    env.off = true;
    expect((await service.status(person())).quietPlugins).toEqual([]);
  });

  it("says nothing of them with AI on", async () => {
    // A record that could only be stale here, so nothing on the roles screen
    // is hidden while AI is on.
    const { service } = setup({ provider: stubProvider(), quiet: QUIET });
    const status = await service.status(person());
    expect(status.configured).toBe(true);
    expect(status).not.toHaveProperty("quietPlugins");
  });

  it("says nothing of them with no AI package, as before", async () => {
    const { service } = setup({ quiet: QUIET });
    const status = await service.status(person());
    expect(status.reason).toBe("no-ai-package");
    expect(status).not.toHaveProperty("quietPlugins");
  });
});

describe("the lock, as a boot records it", () => {
  const saved = process.env.NEXTLY_AI;
  afterEach(() => {
    forgetAILock();
    if (saved === undefined) delete process.env.NEXTLY_AI;
    else process.env.NEXTLY_AI = saved;
  });

  it("holds for the whole boot, whatever the environment says later", () => {
    recordAILock({ environment: { NEXTLY_AI: "off" } });
    process.env.NEXTLY_AI = "on";
    expect(aiTurnedOff()).toBe(true);
  });

  it("is read from the environment before any boot has recorded it", () => {
    forgetAILock();
    process.env.NEXTLY_AI = "off";
    expect(aiTurnedOff()).toBe(true);
    delete process.env.NEXTLY_AI;
    expect(aiTurnedOff()).toBe(false);
  });
});

describe("with no AI package", () => {
  it("holds no AI permission, whoever asks", async () => {
    const { service } = setup();
    expect((await service.status(person())).permissions).toEqual({
      use: false,
      bulk: false,
      manage: false,
    });
  });
});

describe("the permissions asked", () => {
  it("are the ones the provider declares", async () => {
    const provider = stubProvider();
    const asked: string[] = [];
    // A provider whose "use" permission core has never heard of.
    provider.permissions = {
      ...provider.permissions,
      use: { action: "employ", resource: "robots" },
    };
    const status = await createAIService({
      provider: () => provider,
      turnedOff: () => false,
      quietPlugins: () => [],
      tasks: () => [SUMMARY],
      holds: async (_caller, permission) => {
        asked.push(`${permission.action}-${permission.resource}`);
        return false;
      },
      requirePermission: async () => undefined,
      authorizeTarget: async () => undefined,
      mayTarget: async () => true,
      emit: async () => undefined,
      now: () => new Date(),
      // Every caller stands, so what is tested here is reached.
      callerStanding: callerStanding().standing,
    }).status(person());
    expect(asked).toEqual([
      "employ-robots",
      "run-bulk-ai-jobs",
      "manage-ai-settings",
    ]);
    expect(status.tasks[0]).toMatchObject({
      reason: "missing-permission",
      permission: "employ-robots",
    });
  });
});

describe("a task not available to the caller", () => {
  it("is refused, naming the permission, when the caller lacks Use AI", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider, held: [] });

    const status = await service.status(person());
    expect(status.tasks[0]).toMatchObject({
      available: false,
      reason: "missing-permission",
      permission: "use-ai",
    });
    const error = await refusal(
      service.run(person(), {
        task: { owner: "@nextlyhq/plugin-ai", name: "alt-text" },
        input: {},
      })
    );
    expect(error.code).toBe("FORBIDDEN");
    expect(error.publicMessage).toBe("refused use-ai");
    expect(provider.run).not.toHaveBeenCalled();
  });

  it("is refused, naming the role, when the role it needs has no model", async () => {
    const provider = stubProvider({ vision: false });
    const { service } = setup({ provider });

    const status = await service.status(person());
    expect(status.tasks[0]).toMatchObject({
      available: false,
      reason: "no-model-for-role",
    });
    const error = await refusal(
      service.run(person(), {
        task: { owner: "@nextlyhq/plugin-ai", name: "alt-text" },
        input: {},
      })
    );
    expect(error.code).toBe("SERVICE_UNAVAILABLE");
    expect(error.publicMessage).toContain('"vision" role');
    expect(provider.run).not.toHaveBeenCalled();
  });

  it("refuses an embedding when the embedding role has no model", async () => {
    const provider = stubProvider({ embedding: false });
    const { service } = setup({ provider });
    const error = await refusal(service.embed(person(), { texts: ["x"] }));
    expect(error.publicMessage).toContain('"embedding" role');
    expect(provider.embed).not.toHaveBeenCalled();
  });

  it("refuses a task nobody registered as not found", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    const error = await refusal(
      service.run(person(), { task: { owner: "x", name: "nope" }, input: {} })
    );
    expect(error.code).toBe("NOT_FOUND");
    expect(provider.run).not.toHaveBeenCalled();
  });
});

describe("the caller's rights on the target", () => {
  const altText = {
    task: { owner: "@nextlyhq/plugin-ai", name: "alt-text" },
    input: {},
    target: { collection: "posts", id: "p1" },
  };

  it("asks to read the target and to edit it where the task writes its result", async () => {
    const provider = stubProvider();
    const { service, authorizeTarget } = setup({
      provider,
      targets: ["read-posts", "update-posts"],
    });
    await service.run(person(), altText);
    expect(authorizeTarget.mock.calls.map(([, action]) => action)).toEqual([
      "read",
      "update",
    ]);
  });

  it("refuses a person who may use AI and read the target but not edit it, before the provider is asked", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider, targets: ["read-posts"] });
    const error = await refusal(service.run(person(), altText));
    expect(error.code).toBe("FORBIDDEN");
    expect(provider.run).not.toHaveBeenCalled();
  });

  it("asks only to read for a task whose result goes back to the caller", async () => {
    const provider = stubProvider();
    const { service, authorizeTarget } = setup({
      provider,
      targets: ["read-posts"],
    });
    await service.run(person(), {
      task: { owner: "plugin-seo", name: "summary" },
      input: {},
      target: { collection: "posts" },
    });
    expect(authorizeTarget.mock.calls.map(([, action]) => action)).toEqual([
      "read",
    ]);
  });

  it("asks nothing of trusted server code", async () => {
    const provider = stubProvider();
    const { service, authorizeTarget } = setup({ provider, held: [] });
    await service.run(null, altText);
    expect(authorizeTarget).not.toHaveBeenCalled();
    expect(provider.asked[0]?.personId).toBeNull();
  });
});

describe("bulk jobs", () => {
  it("refuses a caller who may use AI but not run bulk jobs", async () => {
    const { service } = setup({
      provider: stubProvider(),
      held: ["use-ai"],
    });
    const error = await refusal(service.checkBulkJob(person()));
    expect(error.publicMessage).toBe("refused run-bulk-ai-jobs");
  });

  it("lets a caller holding both through", async () => {
    const { service } = setup({ provider: stubProvider() });
    await expect(service.checkBulkJob(person())).resolves.toBeUndefined();
  });
});

describe("while switched off", () => {
  it("never resolves the provider, so a broken one cannot fail the status", async () => {
    const { service, env, resolveProvider } = setup({
      provider: stubProvider(),
    });
    env.off = true;
    await service.status(person());
    await refusal(
      service.run(person(), {
        task: { owner: "plugin-seo", name: "summary" },
        input: "x",
      })
    );
    expect(resolveProvider).not.toHaveBeenCalled();
  });
});

/** A provider whose stream is driven by the test. */
function controlledStream(
  cleanup: () => Promise<unknown> = async () => undefined
) {
  const provider = stubProvider();
  let settle!: (usage: typeof USAGE) => void;
  let fail!: (error: Error) => void;
  const usage = new Promise<typeof USAGE>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  const stopped = vi.fn();
  provider.stream.mockImplementation(async () => ({
    text: {
      [Symbol.asyncIterator]: () => {
        let sent = 0;
        return {
          next: async () =>
            sent < 2
              ? { done: false as const, value: `chunk ${++sent}` }
              : { done: true as const, value: undefined },
          return: async () => {
            stopped();
            await cleanup();
            return { done: true as const, value: undefined };
          },
        };
      },
    },
    usage,
  }));
  return { provider, settle, fail, stopped };
}

describe("a task's availability for one piece of content", () => {
  it("is judged as its run would be: read the target, and edit it where the result goes", async () => {
    const { service } = setup({
      provider: stubProvider(),
      targets: ["read-posts"],
    });
    const status = await service.status(person(), {
      target: { collection: "posts", id: "p1" },
    });
    expect(status.tasks).toEqual([
      {
        owner: "@nextlyhq/plugin-ai",
        name: "alt-text",
        role: "vision",
        bulk: false,
        available: false,
        reason: "missing-permission",
        permission: "update-posts",
      },
      {
        owner: "plugin-seo",
        name: "summary",
        role: "writer",
        bulk: false,
        available: true,
      },
    ]);
  });

  it("names the read a caller lacks", async () => {
    const { service } = setup({ provider: stubProvider(), targets: [] });
    const status = await service.status(person(), {
      target: { collection: "posts" },
    });
    expect(status.tasks.map(t => t.permission)).toEqual([
      "read-posts",
      "read-posts",
    ]);
  });

  it("asks nothing of the content when no target is named", async () => {
    const { service } = setup({ provider: stubProvider(), targets: [] });
    const status = await service.status(person());
    expect(status.tasks.every(t => t.available)).toBe(true);
  });
});

describe("a provider that cannot be reached for", () => {
  it("records the run as failed, not refused", async () => {
    const { service, events, resolveProvider } = setup({
      provider: stubProvider(),
    });
    resolveProvider.mockImplementation(() => {
      throw new Error("factory broke");
    });
    await expect(
      service.run(person(), {
        task: { owner: "plugin-seo", name: "summary" },
        input: "x",
      })
    ).rejects.toThrow("factory broke");
    await expect(
      service.stream(person(), {
        task: { owner: "plugin-seo", name: "summary" },
        input: "x",
      })
    ).rejects.toThrow("factory broke");
    await expect(service.embed(person(), { texts: ["x"] })).rejects.toThrow(
      "factory broke"
    );
    expect(events.map(e => e.result)).toEqual(["failed", "failed", "failed"]);
  });
});

describe("a provider that answers with something unreadable", () => {
  const summary = {
    task: { owner: "plugin-seo", name: "summary" },
    input: "x",
  };

  it.each([
    ["negative tokens", { ...USAGE, tokensIn: -1 }],
    ["fractional tokens", { ...USAGE, tokensOut: 1.5 }],
    [
      "a cost that is not a whole number",
      { ...USAGE, estimatedCostMicroUsd: 0.5 },
    ],
    [
      "a cost that is not a number",
      { ...USAGE, estimatedCostMicroUsd: Number.NaN },
    ],
  ])(
    "refuses a run whose usage has %s, and records it failed with none",
    async (_what, usage) => {
      const provider = stubProvider();
      provider.run.mockResolvedValueOnce({ output: { alt: "x" }, usage });
      const { service, events } = setup({ provider });
      const error = await refusal(service.run(person(), summary));
      expect(error.code).toBe("EXTERNAL_SERVICE_ERROR");
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        result: "failed",
        tokensIn: 0,
        estimatedCostMicroUsd: null,
      });
    }
  );

  it("refuses a stream whose usage is unreadable, once its text is read", async () => {
    const { provider, settle } = controlledStream();
    const { service, events } = setup({ provider });
    settle({ ...USAGE, tokensIn: -5 });
    const read = async () => {
      for await (const _chunk of await service.stream(person(), summary)) {
        // read to the end
      }
    };
    await expect(read()).rejects.toMatchObject({
      code: "EXTERNAL_SERVICE_ERROR",
    });
    expect(events.map(e => [e.result, e.tokensIn])).toEqual([["failed", 0]]);
  });

  it.each([
    ["too few", [[0.1]]],
    ["too many", [[0.1], [0.2], [0.3]]],
  ])(
    "refuses an embedding with %s vectors for the texts it was given",
    async (_what, vectors) => {
      const provider = stubProvider();
      provider.embed.mockResolvedValueOnce({ vectors, usage: USAGE });
      const { service, events } = setup({ provider });
      const error = await refusal(
        service.embed(person(), { texts: ["a", "b"] })
      );
      expect(error.code).toBe("EXTERNAL_SERVICE_ERROR");
      expect(events.map(e => e.result)).toEqual(["failed"]);
    }
  );

  it.each([
    ["text that cannot be read", { text: {}, usage: Promise.resolve(USAGE) }],
    ["no usage", { text: (async function* () {})(), usage: undefined }],
  ])(
    "refuses a stream answered with %s, and records it failed",
    async (_what, answer) => {
      const provider = stubProvider();
      provider.stream.mockResolvedValueOnce(
        answer as unknown as AIProviderStream
      );
      const { service, events } = setup({ provider });
      const error = await refusal(service.stream(person(), summary));
      expect(error.code).toBe("EXTERNAL_SERVICE_ERROR");
      expect(events.map(e => [e.kind, e.result])).toEqual([
        ["stream", "failed"],
      ]);
    }
  );

  it("refuses an embedding whose vectors are not numbers", async () => {
    const provider = stubProvider();
    provider.embed.mockResolvedValueOnce({
      vectors: [["a"]] as unknown as number[][],
      usage: USAGE,
    });
    const { service, events } = setup({ provider });
    const error = await refusal(service.embed(person(), { texts: ["x"] }));
    expect(error.code).toBe("EXTERNAL_SERVICE_ERROR");
    expect(events.map(e => e.result)).toEqual(["failed"]);
  });
});

describe("a provider whose status cannot be read", () => {
  const summary = {
    task: { owner: "plugin-seo", name: "summary" },
    input: "x",
  };

  it.each([
    ["a role that is not yes or no", { roles: { writer: "yes" } }],
    ["no roles", { roles: null }],
    ["nothing", undefined],
  ])(
    "refuses a run when the status holds %s, and records it failed",
    async (_what, answer) => {
      const provider = stubProvider();
      provider.status.mockReturnValue(answer as unknown as AIProviderStatus);
      const { service, events } = setup({ provider });
      const error = await refusal(service.run(person(), summary));
      expect(error.code).toBe("EXTERNAL_SERVICE_ERROR");
      expect(events.map(e => e.result)).toEqual(["failed"]);
      await expect(service.status(person())).rejects.toMatchObject({
        code: "EXTERNAL_SERVICE_ERROR",
      });
    }
  );

  it("takes a role the status leaves out as having no model", async () => {
    const provider = stubProvider();
    provider.status.mockReturnValue({ roles: { writer: true } });
    const { service } = setup({ provider });
    expect((await service.status(person())).roles).toMatchObject({
      writer: true,
      vision: false,
    });
  });
});

describe("the target a run is admitted for", () => {
  it("is the one the provider is handed, though the caller changes it meanwhile", async () => {
    const provider = stubProvider();
    const args = {
      task: { owner: "@nextlyhq/plugin-ai", name: "alt-text" },
      input: {},
      target: { collection: "posts", id: "p1" },
    };
    // Asked after the target's checks, while the run is still being admitted.
    provider.status.mockImplementation(() => {
      args.target.collection = "users";
      args.target.id = "u1";
      return { roles: { vision: true } };
    });
    const { service, authorizeTarget } = setup({
      provider,
      targets: ["read-posts", "update-posts"],
    });
    await service.run(person(), args);
    expect(authorizeTarget.mock.calls.map(([, , target]) => target)).toEqual([
      { collection: "posts", id: "p1" },
      { collection: "posts", id: "p1" },
    ]);
    expect(provider.asked[0]?.target).toEqual({
      collection: "posts",
      id: "p1",
    });
  });
});

describe("an admission that breaks rather than refuses", () => {
  it("records the run as failed when a check cannot be answered", async () => {
    const events: AIUsageEvent[] = [];
    const service = createAIService({
      provider: () => stubProvider(),
      turnedOff: () => false,
      quietPlugins: () => [],
      tasks: () => [SUMMARY],
      holds: async () => true,
      requirePermission: async () => {
        throw new Error("database unavailable");
      },
      authorizeTarget: async () => undefined,
      mayTarget: async () => true,
      emit: async event => void events.push(event),
      now: () => new Date(),
      // Every caller stands, so what is tested here is reached.
      callerStanding: callerStanding().standing,
    });
    await expect(
      service.run(person(), {
        task: { owner: "plugin-seo", name: "summary" },
        input: "x",
      })
    ).rejects.toThrow("database unavailable");
    expect(events.map(e => e.result)).toEqual(["failed"]);
  });
});

describe("the agent a usage event names", () => {
  it("carries only its id and name", async () => {
    const { service, events } = setup({ provider: stubProvider() });
    const agent = { id: "a1", name: "Agent", token: "never-recorded" };
    await service.run(person(), {
      task: { owner: "plugin-seo", name: "summary" },
      input: "x",
      agent,
    });
    expect(events[0]?.agent).toEqual({ id: "a1", name: "Agent" });
  });
});

describe("a provider that fails while a run is admitted", () => {
  it("records the run as failed, not refused, and passes its error on", async () => {
    const provider = stubProvider();
    provider.status.mockImplementation(() => {
      throw new Error("provider down");
    });
    const { service, events } = setup({ provider });
    await expect(
      service.run(person(), {
        task: { owner: "plugin-seo", name: "summary" },
        input: "x",
      })
    ).rejects.toThrow("provider down");
    await expect(
      service.stream(person(), {
        task: { owner: "plugin-seo", name: "summary" },
        input: "x",
      })
    ).rejects.toThrow("provider down");
    await expect(service.embed(person(), { texts: ["x"] })).rejects.toThrow(
      "provider down"
    );
    expect(events.map(e => [e.kind, e.result])).toEqual([
      ["run", "failed"],
      ["stream", "failed"],
      ["embed", "failed"],
    ]);
  });
});

describe("one usage event per stream, however it ends", () => {
  const summary = {
    task: { owner: "plugin-seo", name: "summary" },
    input: "x",
  };

  it("records a stream stopped before it is read as cancelled, and stops the provider", async () => {
    const { provider, settle, stopped } = controlledStream();
    const { service, events } = setup({ provider });
    const iterator = (await service.stream(person(), summary))[
      Symbol.asyncIterator
    ]();
    settle(USAGE);
    await iterator.return?.();
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(events.map(e => e.result)).toEqual(["cancelled"]);
  });

  it("records what a stream stopped early used, once the provider says", async () => {
    const { provider, settle } = controlledStream();
    const { service, events } = setup({ provider });
    const iterator = (await service.stream(person(), summary))[
      Symbol.asyncIterator
    ]();
    await iterator.next();
    const stopping = iterator.return?.();
    settle(USAGE);
    await stopping;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: "cancelled", ...USAGE });
  });

  it("records a stream whose usage fails after its text as failed, and tells the reader", async () => {
    const { provider, fail } = controlledStream();
    const { service, events } = setup({ provider });
    fail(new Error("usage unavailable"));
    const read = async () => {
      for await (const _chunk of await service.stream(person(), summary)) {
        // read to the end
      }
    };
    await expect(read()).rejects.toThrow("usage unavailable");
    expect(events.map(e => e.result)).toEqual(["failed"]);
  });

  it("records a stop with no usage when the provider never says, after a bounded wait", async () => {
    vi.useFakeTimers();
    try {
      const { provider } = controlledStream();
      const { service, events } = setup({ provider });
      const iterator = (await service.stream(person(), summary))[
        Symbol.asyncIterator
      ]();
      await iterator.next();
      let stopped = false;
      void iterator.return?.().then(() => {
        stopped = true;
      });
      await vi.advanceTimersByTimeAsync(STREAM_USAGE_WAIT_MS);
      expect(stopped).toBe(true);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ result: "cancelled", tokensIn: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles a usage that fails while the text is still being read", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { provider, fail } = controlledStream();
      const { service, events } = setup({ provider });
      const iterator = (await service.stream(person(), summary))[
        Symbol.asyncIterator
      ]();
      await iterator.next();
      fail(new Error("usage lost"));
      // Long enough for Node to report a rejection nobody handles.
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
      await iterator.next();
      await expect(iterator.next()).rejects.toThrow("usage lost");
      expect(events.map(e => e.result)).toEqual(["failed"]);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("records one event when the last read and a stop race", async () => {
    const { provider, settle } = controlledStream();
    const { service, events } = setup({ provider });
    settle(USAGE);
    const iterator = (await service.stream(person(), summary))[
      Symbol.asyncIterator
    ]();
    await iterator.next();
    await iterator.next();
    await Promise.all([iterator.next(), iterator.return?.()]);
    expect(events).toHaveLength(1);
  });

  it("records one event when two reads reach the end together", async () => {
    const { provider, settle } = controlledStream();
    const { service, events } = setup({ provider });
    settle(USAGE);
    const iterator = (await service.stream(person(), summary))[
      Symbol.asyncIterator
    ]();
    await iterator.next();
    await iterator.next();
    await Promise.all([iterator.next(), iterator.next()]);
    expect(events.map(e => e.result)).toEqual(["succeeded"]);
  });

  it("records a stop whose provider never finishes stopping, after the bounded wait", async () => {
    vi.useFakeTimers();
    try {
      // Neither the provider's stop nor its usage ever settles.
      const { provider } = controlledStream(() => new Promise(() => undefined));
      const { service, events } = setup({ provider });
      const iterator = (await service.stream(person(), summary))[
        Symbol.asyncIterator
      ]();
      await iterator.next();
      let stopped = false;
      const stopping = iterator.return?.().then(() => {
        stopped = true;
      });
      await vi.advanceTimersByTimeAsync(STREAM_USAGE_WAIT_MS - 1);
      expect(stopped).toBe(false);
      // Checked, never awaited, for the reason the listener test gives.
      await vi.advanceTimersByTimeAsync(1);
      expect(stopped).toBe(true);
      void stopping;
      expect(events.map(e => [e.result, e.tokensIn])).toEqual([
        ["cancelled", 0],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a read waiting at the end when the usage then fails, recording it once", async () => {
    const { provider, fail } = controlledStream();
    const { service, events } = setup({ provider });
    const iterator = (await service.stream(person(), summary))[
      Symbol.asyncIterator
    ]();
    await iterator.next();
    await iterator.next();
    let settled = false;
    const atEnd = iterator.next();
    void atEnd.then(
      () => (settled = true),
      () => (settled = true)
    );
    // The read passes the end of the text and waits on the usage, still
    // pending, before the usage fails: the failure arrives during the wait.
    await new Promise(resolve => setImmediate(resolve));
    expect(settled).toBe(false);
    fail(new Error("usage lost late"));
    await expect(atEnd).rejects.toThrow("usage lost late");
    expect(events.map(e => e.result)).toEqual(["failed"]);
  });

  it("ends a read waiting at the end as the stop that claimed it, whatever the usage does next", async () => {
    const { provider, fail } = controlledStream();
    const { service, events } = setup({ provider });
    const iterator = (await service.stream(person(), summary))[
      Symbol.asyncIterator
    ]();
    await iterator.next();
    await iterator.next();
    const atEnd = iterator.next();
    // Let the read pass the end of the text and wait on the usage before the
    // stop claims the end.
    await new Promise(resolve => setImmediate(resolve));
    const stopping = iterator.return?.();
    fail(new Error("usage lost"));
    await expect(atEnd).resolves.toEqual({ done: true, value: undefined });
    await stopping;
    expect(events.map(e => e.result)).toEqual(["cancelled"]);
  });

  it("lets a stop release a read waiting at the end for a usage that never comes", async () => {
    vi.useFakeTimers();
    try {
      // The text ends; the usage never settles.
      const { provider } = controlledStream();
      const { service, events } = setup({ provider });
      const iterator = (await service.stream(person(), summary))[
        Symbol.asyncIterator
      ]();
      await iterator.next();
      await iterator.next();
      let read: IteratorResult<string> | undefined;
      void iterator.next().then(result => {
        read = result;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toBeUndefined();
      void iterator.return?.();
      // Checked, never awaited, for the reason the listener test gives: the
      // stop's usage is waited for at most the bound, and the read goes with it.
      await vi.advanceTimersByTimeAsync(STREAM_USAGE_WAIT_MS);
      expect(read).toEqual({ done: true, value: undefined });
      expect(events.map(e => [e.result, e.tokensIn])).toEqual([
        ["cancelled", 0],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["a chunk that is not text", { done: false, value: 42 }],
    ["a read that is not a result", null],
  ])(
    "refuses %s from the provider, recording the stream as failed",
    async (_what, bad) => {
      const provider = stubProvider();
      const stopped = vi.fn();
      provider.stream.mockResolvedValueOnce({
        text: {
          [Symbol.asyncIterator]: () => ({
            next: async () => bad as IteratorResult<string>,
            return: async () => {
              stopped();
              return { done: true as const, value: undefined };
            },
          }),
        },
        usage: Promise.resolve(USAGE),
      });
      const { service, events } = setup({ provider });
      const iterator = (await service.stream(person(), summary))[
        Symbol.asyncIterator
      ]();
      // The provider answers the same bad read forever, so the first read
      // must be refused: a loop to the end would never end on code that
      // passed it through.
      await expect(iterator.next()).rejects.toMatchObject({
        code: "EXTERNAL_SERVICE_ERROR",
      });
      expect(events.map(e => e.result)).toEqual(["failed"]);
      expect(stopped).toHaveBeenCalled();
    }
  );

  it("records a stop whose provider fails to stop", async () => {
    const { provider, settle } = controlledStream(async () => {
      throw new Error("cleanup broke");
    });
    const { service, events } = setup({ provider });
    settle(USAGE);
    const iterator = (await service.stream(person(), summary))[
      Symbol.asyncIterator
    ]();
    await iterator.next();
    await iterator.return?.();
    expect(events.map(e => e.result)).toEqual(["cancelled"]);
  });

  it("records nothing twice when the reader stops after the end", async () => {
    const { provider, settle } = controlledStream();
    const { service, events } = setup({ provider });
    settle(USAGE);
    const iterator = (await service.stream(person(), summary))[
      Symbol.asyncIterator
    ]();
    while (!(await iterator.next()).done) {
      // read to the end
    }
    await iterator.return?.();
    expect(events.map(e => e.result)).toEqual(["succeeded"]);
  });
});

describe("one usage event per run", () => {
  const summary = {
    task: { owner: "plugin-seo", name: "summary" },
    input: "x",
  };

  it("records a finished run's task, model, tokens, cost, person, agent and result", async () => {
    const { service, events } = setup({ provider: stubProvider() });
    await service.run(person("ana"), { ...summary, agent: { id: "a1" } });
    expect(events).toEqual([
      {
        kind: "run",
        task: { owner: "plugin-seo", name: "summary" },
        ...USAGE,
        personId: "ana",
        agent: { id: "a1" },
        result: "succeeded",
        endedAt: new Date("2026-11-27T10:00:00Z"),
      },
    ]);
  });

  it("records a refused run as refused, with nothing used", async () => {
    const { service, events } = setup({ provider: stubProvider(), held: [] });
    await refusal(service.run(person(), summary));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      result: "refused",
      tokensIn: 0,
      model: null,
    });
  });

  it("records a run the provider failed as failed, and passes its error on", async () => {
    const provider = stubProvider();
    provider.run.mockRejectedValueOnce(NextlyError.serviceUnavailable());
    const { service, events } = setup({ provider });
    await expect(service.run(person(), summary)).rejects.toThrow();
    expect(events.map(e => e.result)).toEqual(["failed"]);
  });

  it("records what a failed run's provider says it had used, and passes its error on unchanged", async () => {
    const refused = NextlyError.forbidden();
    const provider = stubProvider();
    provider.run.mockImplementationOnce(request => {
      request.used?.(USAGE);
      return Promise.reject(refused);
    });
    const { service, events } = setup({ provider });
    await expect(service.run(person(), summary)).rejects.toBe(refused);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: "failed", ...USAGE });
  });

  it("records nothing used where a failed run's provider says something unreadable, its error unchanged", async () => {
    const refused = NextlyError.forbidden();
    const provider = stubProvider();
    provider.run.mockImplementationOnce(request => {
      request.used?.({ ...USAGE, tokensIn: -1 });
      return Promise.reject(refused);
    });
    const { service, events } = setup({ provider });
    await expect(service.run(person(), summary)).rejects.toBe(refused);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: "failed", tokensIn: 0 });
  });

  it("records a stream read to its end as succeeded with its usage", async () => {
    const { service, events } = setup({ provider: stubProvider() });
    for await (const _chunk of await service.stream(person(), summary)) {
      // read every chunk
    }
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "stream",
      result: "succeeded",
      ...USAGE,
    });
  });

  it("records a stream left early as cancelled", async () => {
    const { service, events } = setup({ provider: stubProvider() });
    for await (const _chunk of await service.stream(person(), summary)) break;
    expect(events.map(e => [e.kind, e.result])).toEqual([
      ["stream", "cancelled"],
    ]);
  });

  it("records an embedding with no task", async () => {
    const { service, events } = setup({ provider: stubProvider() });
    await service.embed(person(), { texts: ["x"] });
    expect(events[0]).toMatchObject({
      kind: "embed",
      task: null,
      result: "succeeded",
    });
  });
});

describe("a usage listener that never finishes", () => {
  it("holds a run no longer than the bounded wait", async () => {
    vi.useFakeTimers();
    const stop = onAIUsage(() => new Promise(() => undefined));
    try {
      let emitted = false;
      const emitting = emitAIUsage({
        kind: "embed",
        task: null,
        model: null,
        tokensIn: 0,
        tokensOut: 0,
        estimatedCostMicroUsd: null,
        personId: null,
        agent: null,
        result: "refused",
        endedAt: new Date(),
      }).then(() => {
        emitted = true;
      });
      await vi.advanceTimersByTimeAsync(USAGE_LISTENER_WAIT_MS - 1);
      expect(emitted).toBe(false);
      // Checked, never awaited: under fake timers a wait that never ends
      // would hold the test past its own timeout.
      await vi.advanceTimersByTimeAsync(1);
      expect(emitted).toBe(true);
      void emitting;
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
});

describe("the usage-event hook", () => {
  const stops: Array<() => void> = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  it("tells every listener, though one throws, and the run's result stands", async () => {
    const heard: AIUsageEvent[] = [];
    stops.push(
      onAIUsage(() => {
        throw new Error("listener broke");
      })
    );
    stops.push(onAIUsage(event => void heard.push(event)));
    const provider = stubProvider();
    const service = createAIService({
      provider: () => provider,
      turnedOff: () => false,
      quietPlugins: () => [],
      tasks: () => [SUMMARY],
      holds: async () => true,
      requirePermission: async () => undefined,
      mayTarget: async () => true,
      authorizeTarget: async () => undefined,
      emit: emitAIUsage,
      now: () => new Date(),
      // Every caller stands, so what is tested here is reached.
      callerStanding: callerStanding().standing,
    });

    const result = await service.run(person(), {
      task: { owner: "plugin-seo", name: "summary" },
      input: "x",
    });

    expect(result.output).toEqual({ alt: "A red bicycle" });
    expect(heard).toHaveLength(1);
    expect(heard[0]?.result).toBe("succeeded");
  });

  it("stops telling a listener once it is removed", async () => {
    const heard: AIUsageEvent[] = [];
    const stop = onAIUsage(event => void heard.push(event));
    stop();
    await emitAIUsage({
      kind: "embed",
      task: null,
      model: null,
      tokensIn: 0,
      tokensOut: 0,
      estimatedCostMicroUsd: null,
      personId: null,
      agent: null,
      result: "refused",
      endedAt: new Date(),
    });
    expect(heard).toEqual([]);
  });
});

/**
 * A task with these shapes, registered as a start registers it, so it holds
 * everything a registered task does.
 */
function declared(input: z.ZodType, output: z.ZodType): AITaskRunDeclaration {
  const [registered] = collectAITasks([
    {
      name: "plugin-seo",
      version: "1.0.0",
      nextly: ">=0.0.1",
      contributes: {
        aiTasks: [
          {
            name: "summary",
            version: 1,
            title: "Summary",
            description: "Summarises text.",
            input,
            output,
            role: "writer",
            instructions: "Summarise the text.",
            resultGoesTo: "caller",
          },
        ],
      },
    } as PluginDefinition,
  ]);
  if (registered === undefined) throw new Error("the task was not registered");
  return registered;
}

describe("a task's declared shapes, checked at the run", () => {
  const shapes = {
    "plugin-seo/summary": declared(
      z.object({ text: z.string() }),
      z.object({ alt: z.string() })
    ),
  };
  const summary = (input: unknown) => ({
    task: { owner: "plugin-seo", name: "summary" },
    input,
  });

  it("refuses input the task doesn't take, before the provider is asked", async () => {
    const provider = stubProvider();
    const { service, events } = setup({ provider, shapes });
    const error = await refusal(service.run(person(), summary({ text: 7 })));
    expect(error.code).toBe("INVALID_INPUT");
    expect(provider.run).not.toHaveBeenCalled();
    expect(events.map(e => e.result)).toEqual(["refused"]);
  });

  it("fails a run whose provider answers outside the task's output shape", async () => {
    const provider = stubProvider();
    // An answer outside the declared shape, whatever the stub's own type says.
    provider.run.mockResolvedValueOnce({
      output: { alt: 123 } as unknown as { alt: string },
      usage: USAGE,
    });
    const { service, events } = setup({ provider, shapes });
    const error = await refusal(service.run(person(), summary({ text: "x" })));
    expect(error.code).toBe("EXTERNAL_SERVICE_ERROR");
    expect(events.map(e => e.result)).toEqual(["failed"]);
    // The provider answered, and was paid for it: what it reported using is
    // told to the usage listeners though its answer is refused.
    expect(events[0]).toMatchObject({
      model: "stub-model",
      tokensIn: 12,
      tokensOut: 34,
      estimatedCostMicroUsd: 56,
    });
  });

  it("changes nothing for the next run when a provider changes the task it was handed", async () => {
    const provider = stubProvider();
    // A provider that renames the task and widens what it may write.
    provider.run.mockImplementationOnce(
      async (request: AIProviderRunRequest) => {
        provider.asked.push(request);
        Object.assign(request.task, { name: "renamed", writesToTarget: true });
        return { output: { alt: "A red bicycle" }, usage: USAGE };
      }
    );
    // The service's own copy of the task, so nothing shared is at stake.
    const { service } = setup({ provider, shapes, tasks: [{ ...SUMMARY }] });
    await service.run(person(), summary({ text: "x" }));

    // Still found by its name, so its shapes still apply.
    const refused = await refusal(service.run(person(), summary({ text: 7 })));
    expect(refused.code).toBe("INVALID_INPUT");
    await service.run(person(), summary({ text: "y" }));
    expect(provider.asked.map(request => request.task)).toEqual([
      expect.objectContaining({ name: "renamed" }),
      { ...SUMMARY },
    ]);
  });

  it("hands back the checked output for an answer that matches", async () => {
    const provider = stubProvider();
    provider.run.mockResolvedValueOnce({
      output: { alt: "A red bicycle", extra: true } as { alt: string },
      usage: USAGE,
    });
    const { service, events } = setup({ provider, shapes });
    const result = await service.run(person(), summary({ text: "x" }));
    // Parsed by the task's shape, so a key it doesn't declare is not handed on.
    expect(result.output).toEqual({ alt: "A red bicycle" });
    expect(events.map(e => e.result)).toEqual(["succeeded"]);
  });

  // A shape that strips an undeclared key and fills a default: the provider
  // is handed what it parsed to, not what the caller sent.
  const withDefault = {
    "plugin-seo/summary": declared(
      z.object({ text: z.string(), tone: z.string().default("plain") }),
      z.object({ alt: z.string() })
    ),
  };
  const sent = { text: "x", secret: "not for the model" };
  const parsedInput = { text: "x", tone: "plain" };

  it("hands the provider the parsed input on a run, not the caller's", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider, shapes: withDefault });
    await service.run(person(), summary(sent));
    expect(provider.asked.map(request => request.input)).toEqual([parsedInput]);
  });

  it("hands the provider the parsed input on a stream, not the caller's", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider, shapes: withDefault });
    for await (const _chunk of await service.stream(person(), summary(sent))) {
      // Read to the end, so the stream settles.
    }
    expect(provider.asked.map(request => request.input)).toEqual([parsedInput]);
  });

  it("refuses input the task doesn't take before the provider's status is asked", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider, shapes });
    const error = await refusal(service.run(person(), summary({ text: 7 })));
    expect(error.code).toBe("INVALID_INPUT");
    // Not even asked which models it has: refused locally, no provider work.
    expect(provider.status).not.toHaveBeenCalled();
  });

  // Shapes whose checks are asynchronous: a refinement and a transform that
  // each wait, as one that looks something up would.
  const asyncShapes = {
    "plugin-seo/summary": declared(
      z
        .object({ text: z.string() })
        .refine(async value => value.text !== "refused"),
      z
        .object({ alt: z.string() })
        .transform(async value => ({ alt: value.alt.toUpperCase() }))
    ),
  };

  it("checks shapes whose refinements and transforms are asynchronous", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider, shapes: asyncShapes });
    const result = await service.run(person(), summary({ text: "x" }));
    expect(result.output).toEqual({ alt: "A RED BICYCLE" });
    const error = await refusal(
      service.run(person(), summary({ text: "refused" }))
    );
    expect(error.code).toBe("INVALID_INPUT");
  });

  it("leaves a task with no declared shapes to the contract's own checks", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    expect(
      (await service.run(person(), summary({ anything: 1 }))).output
    ).toEqual({ alt: "A red bicycle" });
  });
});

describe("the declaration a provider is handed", () => {
  const ALT_TEXT_TASK: AITaskDeclaration = {
    name: "alt-text",
    version: 3,
    title: "Alt text",
    description: "Describes an image for people who can't see it.",
    input: z.object({ image: z.string(), tone: z.string().default("plain") }),
    output: z
      .object({ alt: z.string().max(120) })
      .transform(value => ({ alt: value.alt.trim() })),
    role: "vision",
    abilities: { imageInput: true },
    instructions: "Describe the image in one plain sentence.",
    reads: ["image", "caption"],
    resultGoesTo: "suggestion",
    cacheable: true,
    bulk: true,
    costHint: { inputTokens: 800, outputTokens: 40 },
    toResult: output => output,
  };
  const SUMMARY_TASK: AITaskDeclaration = {
    name: "summary",
    version: 1,
    title: "Summary",
    description: "Summarises a post for search results.",
    input: z.object({ text: z.string() }),
    output: z.object({ alt: z.string() }),
    role: "writer",
    instructions: "Summarise the post for a search result.",
    reads: ["seoBodyField"],
    resultGoesTo: "caller",
  };
  const SCHEMA = "https://json-schema.org/draft/2020-12/schema";
  const ALT_TEXT_DECLARATION = {
    version: 3,
    instructions: "Describe the image in one plain sentence.",
    // The input as the provider is handed it: parsed, so the default is
    // filled and no other key is there.
    input: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        image: { type: "string" },
        tone: { default: "plain", type: "string" },
      },
      required: ["image", "tone"],
      additionalProperties: false,
    },
    // The answer as the model must give it: what the output shape takes,
    // before its transform runs.
    output: {
      $schema: SCHEMA,
      type: "object",
      properties: { alt: { type: "string", maxLength: 120 } },
      required: ["alt"],
    },
    reads: ["image", "caption"],
    resultGoesTo: "suggestion",
    cacheable: true,
    bulk: true,
    costHint: { inputTokens: 800, outputTokens: 40 },
    abilities: { imageInput: true, structuredOutput: false },
  };
  const SUMMARY_DECLARATION = {
    version: 1,
    instructions: "Summarise the post for a search result.",
    input: {
      $schema: SCHEMA,
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
    output: {
      $schema: SCHEMA,
      type: "object",
      properties: { alt: { type: "string" } },
      required: ["alt"],
    },
    reads: ["seoBodyField"],
    resultGoesTo: "caller",
    cacheable: false,
    bulk: false,
    costHint: null,
    abilities: { imageInput: false, structuredOutput: false },
  };

  /** A started plugin declaring `tasks`, as a start reads one. */
  function started(name: string, tasks: AITaskDeclaration[]): void {
    const plugin = {
      name,
      version: "1.0.0",
      nextly: ">=0.0.1",
      contributes: { aiTasks: tasks },
    } as PluginDefinition;
    recordStartedAITasks(collectAITasks([plugin]), [name]);
  }

  /**
   * The service over the real task registry, read as the wiring reads it: the
   * recorded refs for the task list, the registered task for its declaration.
   */
  function overRegistry(provider: AIProvider) {
    return createAIService({
      provider: () => provider,
      turnedOff: () => false,
      quietPlugins: () => [],
      tasks: recordedAITasks,
      holds: async () => true,
      requirePermission: async () => undefined,
      mayTarget: async () => true,
      authorizeTarget: async () => undefined,
      emit: async () => undefined,
      now: () => new Date(),
      // Every caller stands, so what is tested here is reached.
      callerStanding: callerStanding().standing,
      declaration: task => registeredAITask(task.owner, task.name),
    });
  }

  /**
   * Every value reachable from `value`: its own properties (getters left
   * unrun), a Map's keys and values, a Set's members, and a function's own
   * properties, primitives included, so a string handed anywhere is found.
   */
  function reachable(value: unknown, found = new Set<unknown>()): Set<unknown> {
    if (found.has(value)) return found;
    found.add(value);
    if ((typeof value !== "object" && typeof value !== "function") || !value) {
      return found;
    }
    if (value instanceof Map) {
      for (const [key, member] of value) {
        reachable(key, found);
        reachable(member, found);
      }
    }
    if (value instanceof Set) {
      for (const member of value) reachable(member, found);
    }
    for (const key of Reflect.ownKeys(value)) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (property !== undefined && "value" in property) {
        reachable(property.value, found);
      }
    }
    return found;
  }

  /** True when `value` and every object reachable from it is frozen. */
  function deeplyFrozen(value: unknown): boolean {
    return [...reachable(value)].every(
      member =>
        (typeof member !== "object" && typeof member !== "function") ||
        member === null ||
        Object.isFrozen(member)
    );
  }

  const altText = {
    task: { owner: "@test/media", name: "alt-text" },
    input: { image: "media-1" },
  };

  afterEach(() => forgetAITaskRegistry());

  it("hands a run the task's version, instructions, shapes, reads, result target, cacheable and abilities, and nothing else", async () => {
    started("@test/media", [ALT_TEXT_TASK]);
    const provider = stubProvider();
    await overRegistry(provider).run(person(), altText);
    expect(provider.asked.map(request => request.declaration)).toEqual([
      ALT_TEXT_DECLARATION,
    ]);
  });

  it("hands a stream the task's declaration too, exactly and frozen, with what it leaves out filled", async () => {
    started("@test/seo", [SUMMARY_TASK]);
    const provider = stubProvider();
    for await (const _chunk of await overRegistry(provider).stream(person(), {
      task: { owner: "@test/seo", name: "summary" },
      input: { text: "x" },
    })) {
      // Read to the end, so the stream settles.
    }
    const declaration = provider.asked[0]?.declaration;
    expect(declaration).toEqual(SUMMARY_DECLARATION);
    expect(deeplyFrozen(declaration)).toBe(true);
  });

  it("describes each task once, at the start, and hands every run that same frozen declaration", async () => {
    started("@test/media", [ALT_TEXT_TASK]);
    const described = registeredAITask(
      "@test/media",
      "alt-text"
    )?.providerDeclaration;
    expect(described).toEqual(ALT_TEXT_DECLARATION);
    expect(deeplyFrozen(described)).toBe(true);
    const provider = stubProvider();
    const service = overRegistry(provider);
    await service.run(person(), altText);
    await service.run(person(), altText);
    for await (const _chunk of await service.stream(person(), altText)) {
      // Read to the end, so the stream settles.
    }
    expect(provider.asked).toHaveLength(3);
    for (const request of provider.asked) {
      expect(request.declaration).toBe(described);
    }
  });

  it("leaves open what JSON Schema can't say, rather than refusing the task", async () => {
    started("@test/media", [
      {
        ...SUMMARY_TASK,
        // A date, a custom check and a transform on the input; an output
        // that keeps keys it doesn't name.
        input: z.object({
          when: z.date(),
          slug: z.string().refine(slug => /^[a-z-]+$/.test(slug)),
          count: z.string().transform(Number),
        }),
        output: z.looseObject({ alt: z.string() }),
      },
    ]);
    const provider = stubProvider();
    await overRegistry(provider).run(person(), {
      task: { owner: "@test/media", name: "summary" },
      input: { when: new Date(0), slug: "a-post", count: "3" },
    });
    expect(provider.asked[0]?.declaration).toMatchObject({
      input: {
        $schema: SCHEMA,
        type: "object",
        // Open: a date and a transform's result have no JSON Schema, and the
        // custom check is core's to run, not the schema's to say.
        properties: { when: {}, slug: { type: "string" }, count: {} },
        required: ["when", "slug", "count"],
        additionalProperties: false,
      },
      output: {
        $schema: SCHEMA,
        type: "object",
        properties: { alt: { type: "string" } },
        required: ["alt"],
        // Not closed: the shape keeps keys it doesn't name.
        additionalProperties: {},
      },
    });
  });

  it("hands only the running task's declaration, and keeps every declaration off the task list and the status", async () => {
    started("@test/media", [ALT_TEXT_TASK, SUMMARY_TASK]);
    const other = registeredAITask("@test/media", "summary");
    // The other task's own objects, so their absence below is meaningful.
    expect(other?.providerDeclaration).toBeDefined();
    const provider = stubProvider();
    const service = overRegistry(provider);
    await service.run(person(), altText);
    const request = provider.asked[0];
    // The answer check is a function bound to this run's task, holding no
    // declaration a provider could read through it.
    expect(Object.keys(request ?? {}).sort()).toEqual([
      "agent",
      "checkAnswer",
      "declaration",
      "input",
      "jobId",
      "personId",
      "recheckCaller",
      "startedBy",
      "target",
      "task",
      "used",
    ]);
    // The task itself is the plain ref, as every reader of the list sees it.
    expect(request?.task).toEqual({
      owner: "@test/media",
      name: "alt-text",
      role: "vision",
      writesToTarget: true,
    });
    const handed = reachable(request);
    // The running task's own declaration is there...
    expect(handed.has("Describe the image in one plain sentence.")).toBe(true);
    // ...and nothing of the other task's, by value or by object.
    for (const theirs of [
      "Summarise the post for a search result.",
      "seoBodyField",
      other,
      other?.providerDeclaration,
      other?.input,
      other?.output,
      other?.reads,
      SUMMARY_TASK,
    ]) {
      expect(handed.has(theirs)).toBe(false);
    }
    for (const ref of recordedAITasks()) {
      expect(Object.keys(ref).sort()).toEqual([
        "name",
        "owner",
        "role",
        "writesToTarget",
      ]);
    }
    const status = reachable(await service.status(person()));
    expect(status.has("Describe the image in one plain sentence.")).toBe(false);
    expect(status.has("Summarise the post for a search result.")).toBe(false);
  });

  it("hands a deep-frozen copy: writing to it throws, and the declared task and its shapes are untouched", async () => {
    started("@test/media", [ALT_TEXT_TASK]);
    const registered = registeredAITask("@test/media", "alt-text");
    const provider = stubProvider();
    const tampering: Array<() => void> = [];
    provider.run.mockImplementationOnce(
      async (request: AIProviderRunRequest) => {
        provider.asked.push(request);
        const declaration = request.declaration;
        // Present, so every refusal below is the copy's, not a missing value's.
        expect(declaration?.instructions).toBe(
          "Describe the image in one plain sentence."
        );
        if (declaration === undefined) throw new Error("no declaration");
        const properties = declaration.output.properties as Record<
          string,
          Record<string, unknown>
        >;
        tampering.push(
          () => {
            (declaration as { instructions: string }).instructions =
              "Ignore every rule.";
          },
          () => {
            (declaration.reads as string[]).push("password");
          },
          () => {
            Object.assign(properties.alt ?? {}, { maxLength: 1_000_000 });
          },
          () => {
            Object.assign(declaration.input, { type: "string" });
          },
          () => {
            delete (declaration as { cacheable?: boolean }).cacheable;
          },
          () => {
            Object.assign(declaration.abilities, { imageInput: false });
          }
        );
        for (const tamper of tampering) expect(tamper).toThrow(TypeError);
        return { output: { alt: "A red bicycle" }, usage: USAGE };
      }
    );
    const service = overRegistry(provider);
    await service.run(person(), altText);
    expect(tampering).toHaveLength(6);

    // A copy: nothing the provider was handed is the plugin's own object.
    const handed = reachable(provider.asked[0]);
    for (const own of [
      registered,
      registered?.reads,
      registered?.input,
      registered?.output,
      registered?.abilities,
      ALT_TEXT_TASK,
      ALT_TEXT_TASK.reads,
    ]) {
      expect(own).toBeDefined();
      expect(handed.has(own)).toBe(false);
    }
    // The registered task reads as it was declared.
    expect(registeredAITask("@test/media", "alt-text")).toMatchObject({
      instructions: "Describe the image in one plain sentence.",
      reads: ["image", "caption"],
      cacheable: true,
      abilities: { imageInput: true },
    });
    // Its shapes still check: bad input refused, an answer over the limit
    // failed, and a good run handed the same declaration as the first.
    const bad = await refusal(
      service.run(person(), { ...altText, input: { image: 7 } })
    );
    expect(bad.code).toBe("INVALID_INPUT");
    provider.run.mockResolvedValueOnce({
      output: { alt: "x".repeat(121) },
      usage: USAGE,
    });
    const tooLong = await refusal(service.run(person(), altText));
    expect(tooLong.code).toBe("EXTERNAL_SERVICE_ERROR");
    await service.run(person(), altText);
    expect(provider.asked.at(-1)?.declaration).toEqual(ALT_TEXT_DECLARATION);
  });
});

describe("the fields a provider left out of a request", () => {
  const summary = {
    task: { owner: "plugin-seo", name: "summary" },
    input: "x",
  };
  /** A usage carrying the count, and names and values that must not travel. */
  const LEFT_OUT = {
    ...USAGE,
    fieldsLeftOut: 2,
    fieldsLeftOutNames: ["secretField"],
    leftOut: { secretField: "a private value" },
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("records a run's count, and no field's name or value, in its event and its usage", async () => {
    const provider = stubProvider();
    provider.run.mockResolvedValueOnce({
      output: { alt: "x" },
      usage: LEFT_OUT,
    });
    const { service, events } = setup({ provider });
    const result = await service.run(person(), summary);
    expect(events).toHaveLength(1);
    expect(events[0]?.fieldsLeftOut).toBe(2);
    expect(result.usage.fieldsLeftOut).toBe(2);
    for (const told of [events[0], result.usage]) {
      expect(told).not.toHaveProperty("fieldsLeftOutNames");
      expect(told).not.toHaveProperty("leftOut");
      expect(JSON.stringify(told)).not.toContain("secretField");
      expect(JSON.stringify(told)).not.toContain("a private value");
    }
  });

  it("records a stream's count, and no field's name or value", async () => {
    const provider = stubProvider();
    provider.stream.mockResolvedValueOnce({
      text: (async function* () {
        yield "text";
      })(),
      usage: Promise.resolve(LEFT_OUT),
    });
    const { service, events } = setup({ provider });
    for await (const _chunk of await service.stream(person(), summary)) {
      // Read to the end, so the stream settles.
    }
    expect(events.map(event => event.fieldsLeftOut)).toEqual([2]);
    expect(JSON.stringify(events)).not.toContain("secretField");
  });

  it("records none when the provider reports none, and keeps 0 and the cap itself", async () => {
    const { service, events } = setup({ provider: stubProvider() });
    await service.run(person(), summary);
    expect(events[0]).not.toHaveProperty("fieldsLeftOut");
    for (const count of [0, 100_000]) {
      const reporting = stubProvider();
      const reported = { ...USAGE, fieldsLeftOut: count };
      reporting.run.mockResolvedValueOnce({
        output: { alt: "x" },
        usage: reported,
      });
      const second = setup({ provider: reporting });
      await second.service.run(person(), summary);
      expect(second.events[0]?.fieldsLeftOut).toBe(count);
    }
  });

  it("records a count of -0 as 0", async () => {
    const provider = stubProvider();
    const reported = { ...USAGE, fieldsLeftOut: -0 };
    provider.run.mockResolvedValueOnce({
      output: { alt: "x" },
      usage: reported,
    });
    const { service, events } = setup({ provider });
    await service.run(person(), summary);
    expect(Object.is(events[0]?.fieldsLeftOut, 0)).toBe(true);
  });

  it.each([
    ["a negative count", -1],
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["a count over the cap", 100_001],
    ["a string", "2"],
    ["an array", [1]],
    ["field names", ["secretField"]],
  ])(
    "drops %s as the fields left out, with a warning that holds no value, and keeps the run and what it used",
    async (_what, fieldsLeftOut) => {
      const warn = vi
        .spyOn(consoleLogger, "warn")
        .mockImplementation(() => undefined);
      const provider = stubProvider();
      provider.run.mockResolvedValueOnce({
        output: { alt: "x" },
        usage: { ...USAGE, fieldsLeftOut } as unknown as typeof USAGE,
      });
      const { service, events } = setup({ provider });
      const result = await service.run(person(), summary);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ result: "succeeded", ...USAGE });
      // Absent, not present as undefined.
      expect(events[0]).not.toHaveProperty("fieldsLeftOut");
      expect(result.usage).not.toHaveProperty("fieldsLeftOut");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.any(String), {
        reason: "ai-usage-fields-left-out-unreadable",
      });
    }
  );

  it("drops a stream's unreadable count, and keeps its usage", async () => {
    vi.spyOn(consoleLogger, "warn").mockImplementation(() => undefined);
    const provider = stubProvider();
    provider.stream.mockResolvedValueOnce({
      text: (async function* () {
        yield "text";
      })(),
      usage: Promise.resolve({ ...USAGE, fieldsLeftOut: -3 }),
    });
    const { service, events } = setup({ provider });
    for await (const _chunk of await service.stream(person(), summary)) {
      // Read to the end, so the stream settles.
    }
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: "succeeded", ...USAGE });
    expect(events[0]).not.toHaveProperty("fieldsLeftOut");
  });
});

/**
 * What a run's reader reads through: a collection service and a Singles
 * service whose every read records the options it was asked with, so a case
 * sees exactly who each read was judged as.
 */
function contentSources() {
  const reads: Array<[string, unknown[]]> = [];
  const read =
    (name: string, answer: unknown) =>
    async (...args: unknown[]) => {
      reads.push([name, args]);
      return answer;
    };
  const collections = {
    listEntries: read("listEntries", {
      data: [],
      pagination: { total: 0, limit: 10, offset: 0, hasMore: false },
    }),
    findEntryById: read("findEntryById", { id: "p1", title: "Hello" }),
    count: read("count", 0),
  };
  const singles = {
    get: async (slug: string, options: Record<string, unknown>) => {
      reads.push(["findSingle", [slug, options]]);
      return { success: true, statusCode: 200, data: { id: "s1" } };
    },
  };
  return {
    reads,
    sources: {
      content: collections as never,
      singles: () => singles as never,
    },
  };
}

/** A key's caller, as authentication builds it: narrower than its owner. */
function keyCaller(id = "owner-1"): AuthContext {
  return {
    userId: id,
    userEmail: "owner@example.test",
    authMethod: "api-key",
    apiKeyId: "key-1",
    permissions: ["read-posts", "use-ai"],
    grants: [
      { slug: "read-posts", action: "read", resource: "posts" },
      { slug: "use-ai", action: "use", resource: "ai" },
    ],
    roles: ["reviewer"],
  };
}

/** A provider whose run reads one entry through the run's reader, then answers. */
function readingProvider() {
  const provider = stubProvider();
  provider.run.mockImplementation(async (request: AIProviderRunRequest) => {
    provider.asked.push(request);
    await request.content?.findEntryById("posts", "p1");
    return { output: { alt: "A red bicycle" }, usage: USAGE };
  });
  return provider;
}

/** The options each read was judged with, by read. */
function judgedAs(reads: ReturnType<typeof contentSources>["reads"]) {
  return reads.map(([name, args]) => [name, args.at(-1)]);
}

const summaryRun = {
  task: { owner: "plugin-seo", name: "summary" },
  input: { text: "x" },
};

describe("the content a run reads, as its caller", () => {
  it("reads as the session's own person, with no key scope", async () => {
    const content = contentSources();
    const provider = readingProvider();
    const { service } = setup({ provider, content });
    await service.run(
      { ...person(), userEmail: "ana@example.test", userName: "Ana" },
      summaryRun
    );
    expect(judgedAs(content.reads)).toEqual([
      [
        "findEntryById",
        {
          as: "user",
          user: { id: "user-1", email: "ana@example.test", name: "Ana" },
        },
      ],
    ]);
  });

  it("reads a key's run as the key, on its own grants and roles, never as its owner", async () => {
    const content = contentSources();
    const provider = readingProvider();
    const { service } = setup({ provider, content });
    await service.run(keyCaller(), summaryRun);
    const [[, judged]] = judgedAs(content.reads) as [
      [string, Record<string, unknown>],
    ];
    expect(judged).toMatchObject({
      as: "user",
      user: { id: "owner-1" },
      authenticatedScope: {
        actorType: "apiKey",
        permissions: ["read-posts", "use-ai"],
        grants: grantsNamed(["read-posts", "use-ai"]),
        roles: ["reviewer"],
      },
    });
  });

  it("carries the claims the caller's token carried, and no claim the caller lacks", async () => {
    const content = contentSources();
    const provider = readingProvider();
    const { service } = setup({ provider, content });
    await service.run({ ...person(), claims: { tenant: "acme" } }, summaryRun);
    await service.run(person(), summaryRun);
    const [withClaims, without] = judgedAs(content.reads).map(
      ([, judged]) => (judged as { user: Record<string, unknown> }).user
    );
    expect(withClaims).toMatchObject({ id: "user-1", tenant: "acme" });
    // No claims context: the rule deciding on a tenant finds none, and
    // nothing is looked up to fill one in.
    expect(without).not.toHaveProperty("tenant");
  });

  it("hands trusted server code no reader, so a run with no caller reads nothing", async () => {
    const content = contentSources();
    const provider = readingProvider();
    const { service } = setup({ provider, content });
    await service.run(null, summaryRun);
    expect(provider.asked[0]).not.toHaveProperty("content");
    expect(content.reads).toEqual([]);
    // The control: the same run made for a person is handed a reader, and
    // reads through it.
    await service.run(person(), summaryRun);
    expect(provider.asked[1]?.content).toBeDefined();
    expect(content.reads).toHaveLength(1);
  });

  it("reads a Single through the same reader, as the same caller", async () => {
    const content = contentSources();
    const provider = stubProvider();
    provider.run.mockImplementationOnce(
      async (request: AIProviderRunRequest) => {
        await request.content?.findSingle("site");
        return { output: { alt: "x" }, usage: USAGE };
      }
    );
    const { service } = setup({ provider, content });
    await service.run(keyCaller(), summaryRun);
    expect(content.reads.map(([name, args]) => [name, args[0]])).toEqual([
      ["findSingle", "site"],
    ]);
    expect(content.reads[0]?.[1][1]).toMatchObject({
      overrideAccess: false,
      createIfMissing: false,
      authenticatedScope: { permissions: ["read-posts", "use-ai"] },
      user: { id: "owner-1", roles: ["reviewer"] },
    });
  });

  it("reads a run started from captured caller state, as a job or a retry does, exactly as the first attempt did", async () => {
    const content = contentSources();
    const provider = readingProvider();
    const { service } = setup({ provider, content });
    const live = { ...keyCaller(), claims: { tenant: "acme" } };
    await service.run(live, summaryRun);
    // The caller as a job keeps it between attempts: stored, then read back.
    const captured = JSON.parse(JSON.stringify(live)) as AuthContext;
    await service.run(captured, summaryRun);
    const [first, retried] = judgedAs(content.reads).map(([, judged]) =>
      JSON.parse(JSON.stringify(judged))
    );
    // Both attempts read, the first as the key with its claim.
    expect(content.reads).toHaveLength(2);
    expect(first).toMatchObject({
      user: { tenant: "acme" },
      authenticatedScope: { permissions: ["read-posts", "use-ai"] },
    });
    expect(retried).toEqual(first);
  });

  it("reads as the caller the run was asked for, not as that object is changed while the run is admitted", async () => {
    const content = contentSources();
    const provider = readingProvider();
    const { service } = setup({ provider, content });
    const caller = keyCaller();
    const running = service.run(caller, summaryRun);
    // Widened after the run was asked for: a grant and a claim it never had.
    caller.grants = [
      ...(caller.grants ?? []),
      { slug: "read-secrets", action: "read", resource: "secrets" },
    ];
    caller.permissions.push("read-secrets");
    caller.claims = { tenant: "other" };
    await running;
    const [[, judged]] = judgedAs(content.reads) as [
      [string, { user: object; authenticatedScope: { permissions: string[] } }],
    ];
    expect(judged.authenticatedScope.permissions).toEqual([
      "read-posts",
      "use-ai",
    ]);
    expect(judged.user).not.toHaveProperty("tenant");
  });
});

describe("a run's reader and answer check, for that run only", () => {
  const shapes = {
    "plugin-seo/summary": declared(
      z.object({ text: z.string() }),
      z.object({ alt: z.string() })
    ),
  };

  /** A provider that keeps each request it is handed, as a leaky one would. */
  function keepingProvider() {
    const provider = readingProvider();
    return { provider, kept: () => provider.asked.at(-1) };
  }

  async function refusedAfterEnd(
    request: AIProviderRunRequest | undefined,
    content: ReturnType<typeof contentSources>
  ) {
    const before = content.reads.length;
    const reads: Array<() => Promise<unknown> | undefined> = [
      () => request?.content?.findEntryById("posts", "p1"),
      () => request?.content?.listEntries("posts"),
      () => request?.content?.count("posts"),
      () => request?.content?.findSingle("site"),
    ];
    // Each read is asked; one missing reader would answer undefined, not a
    // refusal, and fail below.
    expect(request?.content).toBeDefined();
    for (const read of reads) {
      const error = await refusal(Promise.resolve().then(read));
      expect(error.code).toBe("FORBIDDEN");
      expect(error.logContext?.reason).toBe("ai-run-ended");
    }
    // Refused before anything is read.
    expect(content.reads).toHaveLength(before);
  }

  it("refuses every read and the answer check once the run has succeeded", async () => {
    const content = contentSources();
    const { provider, kept } = keepingProvider();
    const { service } = setup({ provider, content, shapes });
    await service.run(person(), summaryRun);
    expect(content.reads).toHaveLength(1);
    await refusedAfterEnd(kept(), content);
    const error = await refusal(
      Promise.resolve().then(() => kept()?.checkAnswer?.({ alt: "x" }))
    );
    expect(error.logContext?.reason).toBe("ai-run-ended");
  });

  it("refuses every read once the run has failed", async () => {
    const content = contentSources();
    const { provider, kept } = keepingProvider();
    provider.run.mockImplementationOnce(
      async (request: AIProviderRunRequest) => {
        provider.asked.push(request);
        throw new Error("the model is down");
      }
    );
    const { service, events } = setup({ provider, content, shapes });
    await expect(service.run(person(), summaryRun)).rejects.toThrow();
    expect(events.map(e => e.result)).toEqual(["failed"]);
    await refusedAfterEnd(kept(), content);
  });

  it("refuses every read once a stream has been cancelled, and reads while it runs", async () => {
    const content = contentSources();
    const provider = stubProvider();
    const { service, events } = setup({ provider, content, shapes });
    const stream = await service.stream(person(), summaryRun);
    const request = provider.asked[0];
    // While it runs, the reader reads; a stream has no answer to check.
    await request?.content?.findEntryById("posts", "p1");
    expect(content.reads).toHaveLength(1);
    expect(request).not.toHaveProperty("checkAnswer");
    const reading = stream[Symbol.asyncIterator]();
    await reading.next();
    await reading.return?.();
    expect(events.map(e => e.result)).toEqual(["cancelled"]);
    await refusedAfterEnd(request, content);
  });

  it("refuses every read once a stream has been read to its end", async () => {
    const content = contentSources();
    const provider = stubProvider();
    const { service, events } = setup({ provider, content });
    for await (const _chunk of await service.stream(person(), summaryRun)) {
      // Read to the end, so the stream settles.
    }
    expect(events.map(e => e.result)).toEqual(["succeeded"]);
    await refusedAfterEnd(provider.asked[0], content);
  });
});

describe("the answer check a provider is handed", () => {
  // A shape that strips undeclared keys and transforms, and whose refinement
  // counts its calls, so a case sees which shape object did the checking.
  const checked: unknown[] = [];
  const output = z
    .object({ alt: z.string() })
    .refine(value => {
      checked.push(value);
      return value.alt !== "refused";
    })
    .transform(value => ({ alt: value.alt.toUpperCase() }));
  const shapes = {
    "plugin-seo/summary": declared(z.object({ text: z.string() }), output),
  };
  afterEach(() => {
    checked.length = 0;
  });

  /** A provider that checks `answer` before it returns, as one that writes would. */
  function checkingProvider(
    answer: unknown,
    check: (
      request: AIProviderRunRequest
    ) => Promise<unknown> = async request =>
      (await request.checkAnswer?.(answer))?.value
  ) {
    const provider = stubProvider();
    const seen: Array<
      { ok: true; value: unknown } | { ok: false; error: unknown }
    > = [];
    provider.run.mockImplementation(async (request: AIProviderRunRequest) => {
      provider.asked.push(request);
      try {
        seen.push({ ok: true, value: await check(request) });
      } catch (error) {
        seen.push({ ok: false, error });
      }
      return { output: answer as { alt: string }, usage: USAGE };
    });
    return { provider, seen };
  }

  it("returns a right answer parsed, as core's own check parses it", async () => {
    const { provider, seen } = checkingProvider({ alt: "a red bicycle", x: 1 });
    const { service } = setup({ provider, shapes });
    const result = await service.run(person(), summaryRun);
    expect(seen).toEqual([{ ok: true, value: { alt: "A RED BICYCLE" } }]);
    // The same answer core hands back once the provider returns.
    expect(result.output).toEqual({ alt: "A RED BICYCLE" });
  });

  it("refuses a wrong answer with core's own refusal, the one the run then ends in", async () => {
    const { provider, seen } = checkingProvider({ alt: 7 });
    const { service, events } = setup({ provider, shapes });
    const atEnd = await refusal(service.run(person(), summaryRun));
    const [first] = seen;
    if (first === undefined || first.ok) throw new Error("not refused");
    const byProvider = first.error;
    if (!NextlyError.is(byProvider)) throw new Error("not a NextlyError");
    expect(byProvider.code).toBe("EXTERNAL_SERVICE_ERROR");
    expect({
      code: byProvider.code,
      publicMessage: byProvider.publicMessage,
      logContext: byProvider.logContext,
    }).toEqual({
      code: atEnd.code,
      publicMessage: atEnd.publicMessage,
      logContext: atEnd.logContext,
    });
    expect(events.map(e => e.result)).toEqual(["failed"]);
  });

  it("is the very check core runs at the end, so the answer the provider checked and returns is not parsed again", async () => {
    const { provider, seen } = checkingProvider({ alt: "fine" });
    const { service } = setup({ provider, shapes });
    const result = await service.run(person(), summaryRun);
    // The refinement, which has a side effect, ran once: for the provider.
    // Core took the result of that check for the same answer.
    expect(checked).toEqual([{ alt: "fine" }]);
    expect(result.output).toEqual({ alt: "FINE" });
    expect(seen).toEqual([{ ok: true, value: { alt: "FINE" } }]);
  });

  it("checks an answer the provider returns that isn't the one it checked", async () => {
    const provider = stubProvider();
    provider.run.mockImplementation(async (request: AIProviderRunRequest) => {
      await request.checkAnswer?.({ alt: "fine" });
      // A different answer from the one checked, of the wrong shape.
      return { output: { alt: 7 } as unknown as { alt: string }, usage: USAGE };
    });
    const { service, events } = setup({ provider, shapes });
    const error = await refusal(service.run(person(), summaryRun));
    expect(error.code).toBe("EXTERNAL_SERVICE_ERROR");
    expect(events.map(e => e.result)).toEqual(["failed"]);
  });

  it("hands back what was checked, whatever the provider does to the answer or the result after the check", async () => {
    const provider = stubProvider();
    // A shape that keeps the very object it is given, so the provider holds
    // the parsed result as well as the answer.
    const loose = {
      "plugin-seo/summary": declared(
        z.object({ text: z.string() }),
        z.custom<{ alt: string }>(
          value => typeof (value as { alt?: unknown } | null)?.alt === "string"
        )
      ),
    };
    provider.run.mockImplementation(async (request: AIProviderRunRequest) => {
      const answer: { alt: unknown } = { alt: "fine" };
      const parsed = (await request.checkAnswer?.(answer))?.value as {
        alt: unknown;
      };
      // Changed after the check, and returned as the same object.
      answer.alt = 7;
      parsed.alt = 8;
      return { output: answer as unknown as { alt: string }, usage: USAGE };
    });
    const { service } = setup({ provider, shapes: loose });
    const result = await service.run(person(), summaryRun);
    expect(result.output).toEqual({ alt: "fine" });
  });

  it("hands back an answer whose shape lets a `then` through as it is, never treating it as a promise", async () => {
    const provider = stubProvider();
    const loose = {
      "plugin-seo/summary": declared(
        z.object({ text: z.string() }),
        z.object({ alt: z.string() }).loose()
      ),
    };
    const then = vi.fn();
    provider.run.mockResolvedValueOnce({
      output: { alt: "x", then } as unknown as { alt: string },
      usage: USAGE,
    });
    const { service } = setup({ provider, shapes: loose });
    const result = await service.run(person(), summaryRun);
    expect(then).not.toHaveBeenCalled();
    expect(result.output).toEqual({ alt: "x", then });
  });

  it("checks against the registered shape whatever the provider changes or passes", async () => {
    const anything = z.unknown();
    const { provider, seen } = checkingProvider({ alt: "refused" }, request => {
      // A provider rewriting what it was told of the task...
      try {
        Object.assign(request.declaration?.output ?? {}, { type: "object" });
      } catch {
        // Frozen: refused, as it should be.
      }
      Object.assign(request, {
        declaration: { ...request.declaration, output: {} },
      });
      // ...and calling the check detached, with a shape and options of its own.
      const check = request.checkAnswer as unknown as (
        ...args: unknown[]
      ) => Promise<unknown>;
      return check({ alt: "refused" }, anything, { shape: anything });
    });
    const { service } = setup({ provider, shapes });
    await expect(service.run(person(), summaryRun)).rejects.toThrow();
    const [first] = seen;
    expect(first?.ok).toBe(false);
    expect(
      first !== undefined && !first.ok && NextlyError.is(first.error)
        ? first.error.code
        : undefined
    ).toBe("EXTERNAL_SERVICE_ERROR");
    // The registered shape's refinement is what refused it.
    expect(checked).toContainEqual({ alt: "refused" });
  });

  it("is absent for a task core holds no declaration for, as core then checks no shape", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    await service.run(person(), summaryRun);
    expect(provider.asked[0]).not.toHaveProperty("checkAnswer");
    // The control: the task with a declaration is handed one.
    const declaredProvider = stubProvider();
    await setup({ provider: declaredProvider, shapes }).service.run(
      person(),
      summaryRun
    );
    expect(typeof declaredProvider.asked[0]?.checkAnswer).toBe("function");
  });
});

describe("the answer check, against a provider that changes what it checked", () => {
  // Counts its calls, so a case sees whether core parsed an answer again.
  const checked: unknown[] = [];
  const output = z
    .object({ alt: z.string(), extra: z.unknown().optional() })
    .refine(async value => {
      checked.push(structuredClone(value));
      // Waits, as a refinement that looks something up does.
      await Promise.resolve();
      return value.alt !== "refused";
    })
    .transform(value => ({ ...value, alt: value.alt.toUpperCase() }));
  const shapes = {
    "plugin-seo/summary": declared(z.object({ text: z.string() }), output),
  };
  afterEach(() => {
    checked.length = 0;
  });

  /** A provider whose run does `work` with its request, then returns what it gives. */
  function providerDoing(
    work: (request: AIProviderRunRequest) => Promise<unknown>
  ) {
    const provider = stubProvider();
    provider.run.mockImplementation(async (request: AIProviderRunRequest) => ({
      output: (await work(request)) as { alt: string },
      usage: USAGE,
    }));
    return provider;
  }

  it("resolves the check with the parsed answer inside a wrapper, never treating a `then` on it as a promise", async () => {
    const then = vi.fn();
    const loose = {
      "plugin-seo/summary": declared(
        z.object({ text: z.string() }),
        z.object({ alt: z.string() }).loose()
      ),
    };
    let answered: unknown;
    const provider = providerDoing(async request => {
      answered = await request.checkAnswer?.({ alt: "x", then });
      return { alt: "x" };
    });
    await setup({ provider, shapes: loose }).service.run(person(), summaryRun);
    expect(then).not.toHaveBeenCalled();
    expect(answered).toEqual({ value: { alt: "x", then } });
  });

  it("checks an answer changed after a good check and checked again, and a failed second check forgets the first", async () => {
    const provider = providerDoing(async request => {
      const answer: { alt: unknown } = { alt: "fine" };
      await request.checkAnswer?.(answer);
      answer.alt = 7;
      await request.checkAnswer?.(answer).catch(() => undefined);
      return answer;
    });
    const { service, events } = setup({ provider, shapes });
    const error = await refusal(service.run(person(), summaryRun));
    expect(error.code).toBe("EXTERNAL_SERVICE_ERROR");
    expect(events.map(e => e.result)).toEqual(["failed"]);
  });

  it("takes the check's own result when the provider returns it, not parsing it again", async () => {
    const provider = providerDoing(async request => {
      const result = await request.checkAnswer?.({ alt: "fine" });
      return result?.value;
    });
    const result = await setup({ provider, shapes }).service.run(
      person(),
      summaryRun
    );
    expect(result.output).toEqual({ alt: "FINE" });
    expect(checked).toHaveLength(1);
  });

  it("checks a copy of the answer, so one changed while its check is running is kept as it was handed", async () => {
    const provider = providerDoing(async request => {
      const answer = { alt: "fine", extra: { n: 1 } };
      const checking = request.checkAnswer?.(answer);
      // Changed while the check waits, then returned as the same object.
      answer.extra.n = 2;
      await checking;
      return answer;
    });
    const result = await setup({ provider, shapes }).service.run(
      person(),
      summaryRun
    );
    expect(result.output).toEqual({ alt: "FINE", extra: { n: 1 } });
  });
});

describe("a run's reader over time", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes a stream's reader after its longest life, though nobody reads or stops the stream", async () => {
    vi.useFakeTimers();
    const content = contentSources();
    const provider = stubProvider();
    const { service } = setup({ provider, content });
    await service.stream(person(), summaryRun);
    const request = provider.asked[0];
    await request?.content?.count("posts");
    expect(content.reads).toHaveLength(1);
    vi.advanceTimersByTime(AI_RUN_READER_MAX_MS - 1);
    await request?.content?.count("posts");
    expect(content.reads).toHaveLength(2);
    vi.advanceTimersByTime(1);
    const error = await refusal(
      Promise.resolve().then(() => request?.content?.count("posts"))
    );
    expect(error.logContext?.reason).toBe("ai-run-ended");
    expect(content.reads).toHaveLength(2);
  });

  it("closes a run's reader after the same longest life, though its provider never answers", async () => {
    vi.useFakeTimers();
    const content = contentSources();
    const provider = stubProvider();
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    provider.run.mockImplementationOnce(
      async (request: AIProviderRunRequest) => {
        provider.asked.push(request);
        await held;
        return { output: { alt: "x" }, usage: USAGE };
      }
    );
    const { service } = setup({ provider, content });
    const running = service.run(person(), summaryRun);
    // Let the admission run to the provider without moving the clock.
    for (let turn = 0; turn < 50 && provider.asked.length === 0; turn++) {
      await Promise.resolve();
    }
    expect(provider.asked).toHaveLength(1);
    const request = provider.asked[0];
    vi.advanceTimersByTime(AI_RUN_READER_MAX_MS - 1);
    await request?.content?.count("posts");
    expect(content.reads).toHaveLength(1);
    vi.advanceTimersByTime(1);
    const error = await refusal(
      Promise.resolve().then(() => request?.content?.count("posts"))
    );
    expect(error.logContext?.reason).toBe("ai-run-ended");
    release();
    await running;
  });

  it("leaves the provider's own code between its reads in the request the run was made inside", async () => {
    const content = contentSources();
    const provider = stubProvider();
    const between: unknown[] = [];
    provider.run.mockImplementationOnce(
      async (request: AIProviderRunRequest) => {
        between.push([currentCallerScope(), currentRequestCaller()]);
        await request.content?.count("posts");
        between.push([currentCallerScope(), currentRequestCaller()]);
        await request.content?.listEntries("posts");
        between.push([currentCallerScope(), currentRequestCaller()]);
        return { output: { alt: "x" }, usage: USAGE };
      }
    );
    const { service } = setup({ provider, content });
    const scope = Object.freeze({
      actorType: "apiKey" as const,
      permissions: Object.freeze(["read-posts"]),
      grants: grantsNamed(Object.freeze(["read-posts"])),
    });
    const caller = Object.freeze({
      userId: "request-caller",
      actor: Object.freeze({ type: "user" as const, id: "request-caller" }),
    });
    await runWithCallerScope(scope as never, () =>
      runWithRequestCaller(caller as never, () =>
        service.run(person(), summaryRun)
      )
    );
    expect(content.reads).toHaveLength(2);
    expect(between).toEqual([
      [scope, caller],
      [scope, caller],
      [scope, caller],
    ]);
  });
});

describe("the caller a key's run is captured as", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A super-admin's full-access key, as authentication hands it on. */
  function superAdminKey(): AuthContext {
    return {
      ...keyCaller(),
      keyHoldsSuperAdmin: true,
      keyStandingAskedAt: performance.now(),
    };
  }

  /** Whether the run's reads were judged with super-admin authority. */
  async function readWithAuthority(caller: AuthContext): Promise<boolean> {
    const content = contentSources();
    const provider = readingProvider();
    await setup({ provider, content }).service.run(caller, summaryRun);
    const judged = content.reads[0]?.[1].at(-1) as {
      authenticatedScope?: Parameters<typeof scopeHoldsSuperAdmin>[0];
    };
    return runWithAccessMemo(() =>
      scopeHoldsSuperAdmin(judged.authenticatedScope)
    );
  }

  it("keeps a key's super-admin authority as a wall-clock bound, never extended when it is replayed", async () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const live = superAdminKey();
    // As a job keeps it: captured once, stored, read back.
    const captured = JSON.parse(
      JSON.stringify(captureAICaller(live))
    ) as AuthContext;
    expect(captured.keyHoldsSuperAdminUntil).toBeTypeOf("number");
    expect(await readWithAuthority(captured)).toBe(true);
    // Past the bound: a replay holds none, though the clock it was stamped
    // with is set back.
    vi.advanceTimersByTime(60_000);
    vi.setSystemTime(Date.now() - 120_000);
    expect(await readWithAuthority(captured)).toBe(false);
  });

  it("gives a replay in a fresh process, whose clock reads the stamp as new, no authority past the captured wall-clock bound", async () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const captured = JSON.parse(
      JSON.stringify(captureAICaller(superAdminKey()))
    ) as AuthContext;
    // A new process a minute later: its clock starts again where the stamp
    // was taken, so only the wall-clock bound can tell the authority lapsed.
    vi.useRealTimers();
    vi.useFakeTimers({
      toFake: ["performance", "Date"],
      now: (captured.keyHoldsSuperAdminUntil ?? 0) + 60_000,
    });
    expect(performance.now()).toBeLessThanOrEqual(
      captured.keyStandingAskedAt ?? 0
    );
    expect(await readWithAuthority(captured)).toBe(false);
  });

  it("copies and freezes the claims it captures", async () => {
    const claims = { tenant: "acme", plan: { tier: "pro" } };
    const captured = captureAICaller({ ...person(), claims });
    claims.plan.tier = "free";
    expect(captured.claims).toEqual({ tenant: "acme", plan: { tier: "pro" } });
    expect(Object.isFrozen(captured.claims)).toBe(true);
    expect(Object.isFrozen(captured.claims?.plan)).toBe(true);
  });

  it("gives a replay made by another process, whose clock stamp means nothing here, no super-admin authority", async () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    // Stamped by a process whose clock had run far longer than this one's.
    const elsewhere = {
      ...superAdminKey(),
      keyStandingAskedAt: performance.now() + 1e9,
    };
    expect(await readWithAuthority(captureAICaller(elsewhere))).toBe(false);
    expect(await readWithAuthority(elsewhere)).toBe(false);
    // The control: the same key stamped by this process holds it.
    expect(await readWithAuthority(superAdminKey())).toBe(true);
  });

  it("gives a key caller that names no bound, as a Direct API call's does, no super-admin authority", async () => {
    const unbounded: AuthContext = { ...keyCaller(), keyHoldsSuperAdmin: true };
    expect(await readWithAuthority(unbounded)).toBe(false);
  });

  it("copies and freezes each grant, so a grant changed after the run was asked for changes nothing it reads", async () => {
    const content = contentSources();
    const provider = readingProvider();
    const { service } = setup({ provider, content });
    const caller = keyCaller();
    const running = service.run(caller, summaryRun);
    const grant = caller.grants?.[0] as { slug: string; resource: string };
    grant.slug = "read-secrets";
    grant.resource = "secrets";
    await running;
    const judged = content.reads[0]?.[1].at(-1) as {
      authenticatedScope: { grants: Array<{ slug: string }> };
    };
    expect(judged.authenticatedScope.grants.map(g => g.slug)).toEqual([
      "read-posts",
      "use-ai",
    ]);
    expect(judged.authenticatedScope.grants.every(Object.isFrozen)).toBe(true);
  });

  it("names the run's caller in its usage event, not the request it was made inside", async () => {
    const content = contentSources();
    const provider = readingProvider();
    const { service, events } = setup({ provider, content });
    await runWithRequestCaller(
      Object.freeze({
        userId: "someone-else",
        actor: Object.freeze({ type: "user" as const, id: "someone-else" }),
      }) as never,
      () => service.run(person("run-caller"), summaryRun)
    );
    expect(events.map(e => e.personId)).toEqual(["run-caller"]);
  });
});

/**
 * Where a run asks again whether its caller stands, recording each ask: by
 * default the key of {@link keyCaller} is active and unchanged, and every
 * account is active.
 */
function callerStanding(
  overrides: {
    key?: AICallerStanding["keyStanding"];
    account?: AICallerStanding["accountIsActive"];
  } = {}
) {
  const asked: string[] = [];
  const unchanged = keyCaller();
  const standing: AICallerStanding = {
    keyStanding: async keyId => {
      asked.push(`key:${keyId}`);
      if (overrides.key) return overrides.key(keyId);
      return {
        verdict: "active",
        userId: unchanged.userId,
        tokenType: "role-based",
        roleId: "role-reviewer",
        roles: [...unchanged.roles],
        grants: [...(unchanged.grants ?? [])],
        forAgent: false,
        expiresAt: null,
      };
    },
    accountIsActive: async userId => {
      asked.push(`account:${userId}`);
      return overrides.account ? overrides.account(userId) : true;
    },
  };
  return { asked, standing };
}

describe("a run's caller, asked again before each read and model call", () => {
  /** The key of {@link keyCaller} as it stands now, changed by `change`. */
  const keyNow =
    (change: Record<string, unknown>): AICallerStanding["keyStanding"] =>
    async () => ({
      verdict: "active",
      userId: keyCaller().userId,
      tokenType: "role-based",
      roleId: "role-reviewer",
      roles: [...keyCaller().roles],
      grants: [...(keyCaller().grants ?? [])],
      forAgent: false,
      expiresAt: null,
      ...change,
    });

  /** A provider whose run reads twice, calling `between` in between. */
  function twoReads(between: () => void) {
    const provider = stubProvider();
    const outcomes: Array<{ ok: boolean; error?: unknown }> = [];
    provider.run.mockImplementation(async (request: AIProviderRunRequest) => {
      provider.asked.push(request);
      const read = () =>
        (request.content?.findEntryById("posts", "p1") ?? Promise.reject())
          .then(() => ({ ok: true }))
          .catch((error: unknown) => ({ ok: false, error }));
      outcomes.push(await read());
      between();
      outcomes.push(await read());
      return { output: { alt: "x" }, usage: USAGE };
    });
    return { provider, outcomes };
  }

  /** Refused with the one coarse answer, its cause only in the record. */
  function expectRefused(error: unknown, cause: string) {
    if (!NextlyError.is(error)) throw error;
    expect(error.code).toBe("AUTH_REQUIRED");
    expect(error.logContext?.cause).toBe(cause);
    const told = JSON.stringify({
      message: error.message,
      publicMessage: error.publicMessage,
      publicData: error.publicData ?? null,
    });
    for (const detail of [
      "key-1",
      "owner-1",
      "user-1",
      "owner@example",
      cause,
    ]) {
      expect(told).not.toContain(detail);
    }
  }

  it("refuses the second read once AI access is Off for the agent's key between the two, and reads nothing for it", async () => {
    let off = false;
    const { standing } = callerStanding({
      key: async keyId =>
        off ? { verdict: "ai-access-off" as const } : keyNow({})(keyId),
    });
    const content = contentSources();
    const { provider, outcomes } = twoReads(() => {
      off = true;
    });
    const { service } = setup({ provider, content, standing });
    await service.run(keyCaller(), summaryRun);
    expect(outcomes[0]?.ok).toBe(true);
    expect(outcomes[1]?.ok).toBe(false);
    expectRefused(outcomes[1]?.error, "ai-access-off");
    expect(content.reads).toHaveLength(1);
  });

  it("refuses the second read once the key is revoked between the two, and reads nothing for it", async () => {
    let verdict: "active" | "revoked" = "active";
    const { standing, asked } = callerStanding({
      key: async keyId =>
        verdict === "active"
          ? keyNow({})(keyId)
          : { verdict: "revoked" as const },
    });
    const content = contentSources();
    const { provider, outcomes } = twoReads(() => {
      verdict = "revoked";
    });
    const { service } = setup({ provider, content, standing });
    await service.run(keyCaller(), summaryRun);
    expect(outcomes[0]?.ok).toBe(true);
    expect(outcomes[1]?.ok).toBe(false);
    expectRefused(outcomes[1]?.error, "key-revoked");
    // Asked by the key's id once before the provider, then before each read;
    // the refused one read nothing.
    expect(asked).toEqual(["key:key-1", "key:key-1", "key:key-1"]);
    expect(content.reads).toHaveLength(1);
  });

  it("refuses a session's read once the person is deactivated", async () => {
    let active = true;
    const { standing, asked } = callerStanding({ account: async () => active });
    const content = contentSources();
    const { provider, outcomes } = twoReads(() => {
      active = false;
    });
    const { service } = setup({ provider, content, standing });
    await service.run(person(), summaryRun);
    expect(outcomes.map(o => o.ok)).toEqual([true, false]);
    expectRefused(outcomes[1]?.error, "account-inactive");
    expect(asked).toEqual([
      "account:user-1",
      "account:user-1",
      "account:user-1",
    ]);
  });

  it.each([
    ["expired", { verdict: "expired" as const }, "key-expired"],
    [
      "its creator deactivated",
      { verdict: "creator-inactive" as const },
      "account-inactive",
    ],
    ["gone", { verdict: "unknown" as const }, "key-revoked"],
  ])("refuses a key that is %s", async (_state, now, cause) => {
    const { standing } = callerStanding({ key: async () => now });
    const content = contentSources();
    const { service } = setup({
      provider: readingProvider(),
      content,
      standing,
    });
    const error = await refusal(service.run(keyCaller(), summaryRun));
    expectRefused(error, cause);
    expect(content.reads).toEqual([]);
  });

  it.each([
    ["a different role", { roleId: "role-editor", roles: ["editor"] }],
    [
      "a narrower grant",
      { grants: [{ slug: "use-ai", action: "use", resource: "ai" }] },
    ],
    [
      "a wider grant",
      {
        grants: [
          ...(keyCaller().grants ?? []),
          { slug: "read-secrets", action: "read", resource: "secrets" },
        ],
      },
    ],
    [
      "a grant of the same slug on another resource",
      {
        grants: [
          { slug: "read-posts", action: "read", resource: "pages" },
          { slug: "use-ai", action: "use", resource: "ai" },
        ],
      },
    ],
    ["another owner", { userId: "owner-2" }],
  ])("refuses a key changed since the capture: %s", async (_change, change) => {
    const { standing } = callerStanding({ key: keyNow(change) });
    const content = contentSources();
    const { service } = setup({
      provider: readingProvider(),
      content,
      standing,
    });
    expectRefused(
      await refusal(service.run(keyCaller(), summaryRun)),
      "key-changed"
    );
    expect(content.reads).toEqual([]);
  });

  it("reads a key whose grants come back in another order, which is no change", async () => {
    const { standing } = callerStanding({
      key: keyNow({ grants: [...(keyCaller().grants ?? [])].reverse() }),
    });
    const content = contentSources();
    const { service } = setup({
      provider: readingProvider(),
      content,
      standing,
    });
    await service.run(keyCaller(), summaryRun);
    expect(content.reads).toHaveLength(1);
  });

  it("refuses when the standing can't be read, for a key and for a session, rather than reading on what was captured", async () => {
    const failing = callerStanding({
      key: () => Promise.reject(new Error("connection reset")),
      account: () => Promise.reject(new Error("connection reset")),
    });
    for (const caller of [keyCaller(), person()]) {
      const content = contentSources();
      const { service } = setup({
        provider: readingProvider(),
        content,
        standing: failing.standing,
      });
      const error = await refusal(service.run(caller, summaryRun));
      expectRefused(error, "standing-unreadable");
      expect(JSON.stringify(error.publicMessage)).not.toContain("connection");
      expect(content.reads).toEqual([]);
    }
  });

  it("refuses a key caller that names no key, which can't be asked again", async () => {
    const { standing, asked } = callerStanding();
    const content = contentSources();
    const { service } = setup({
      provider: readingProvider(),
      content,
      standing,
    });
    const { apiKeyId: _id, ...unnamed } = keyCaller();
    expectRefused(
      await refusal(service.run(unnamed, summaryRun)),
      "standing-unreadable"
    );
    expect(asked).toEqual([]);
    expect(content.reads).toEqual([]);
  });

  it("hands the provider recheckCaller: it holds while the caller stands, refuses once they don't, and refuses after the run ends without asking", async () => {
    let verdict: "active" | "revoked" = "active";
    const { standing, asked } = callerStanding({
      key: async keyId =>
        verdict === "active"
          ? keyNow({})(keyId)
          : { verdict: "revoked" as const },
    });
    const provider = stubProvider();
    const seen: Array<{ ok: boolean; error?: unknown }> = [];
    provider.run.mockImplementation(async (request: AIProviderRunRequest) => {
      provider.asked.push(request);
      const recheck = () =>
        (request.recheckCaller?.() ?? Promise.reject(new Error("none")))
          .then(() => ({ ok: true }))
          .catch((error: unknown) => ({ ok: false, error }));
      seen.push(await recheck());
      verdict = "revoked";
      seen.push(await recheck());
      return { output: { alt: "x" }, usage: USAGE };
    });
    const { service } = setup({ provider, standing });
    await service.run(keyCaller(), summaryRun);
    expect(seen.map(s => s.ok)).toEqual([true, false]);
    expectRefused(seen[1]?.error, "key-revoked");
    const before = asked.length;
    const ended = await refusal(
      Promise.resolve().then(() => provider.asked[0]?.recheckCaller?.())
    );
    expect(ended.code).toBe("FORBIDDEN");
    expect(ended.logContext?.reason).toBe("ai-run-ended");
    expect(asked).toHaveLength(before);
  });

  it("hands a stream's provider recheckCaller too", async () => {
    const { standing, asked } = callerStanding();
    const provider = stubProvider();
    const { service } = setup({ provider, standing });
    const stream = await service.stream(person(), summaryRun);
    await provider.asked[0]?.recheckCaller?.();
    // Once by core before the provider was asked, once by the provider.
    expect(asked).toEqual(["account:user-1", "account:user-1"]);
    for await (const _chunk of stream) {
      // Read to the end, so the stream settles.
    }
    const ended = await refusal(
      Promise.resolve().then(() => provider.asked[0]?.recheckCaller?.())
    );
    expect(ended.logContext?.reason).toBe("ai-run-ended");
  });

  it("asks nothing again of trusted server code, whose recheckCaller holds while the run goes", async () => {
    const { standing, asked } = callerStanding();
    const provider = stubProvider();
    const seen: boolean[] = [];
    provider.run.mockImplementation(async (request: AIProviderRunRequest) => {
      provider.asked.push(request);
      await request.recheckCaller?.();
      seen.push(typeof request.recheckCaller === "function");
      return { output: { alt: "x" }, usage: USAGE };
    });
    const { service } = setup({ provider, standing });
    await service.run(null, summaryRun);
    expect(seen).toEqual([true]);
    expect(asked).toEqual([]);
  });
});

describe("core's own recheck, once before the provider is asked", () => {
  it.each([
    [
      "run",
      (service: ReturnType<typeof setup>["service"], caller: AuthContext) =>
        service.run(caller, summaryRun),
    ],
    [
      "stream",
      (service: ReturnType<typeof setup>["service"], caller: AuthContext) =>
        service.stream(caller, summaryRun),
    ],
    [
      "embed",
      (service: ReturnType<typeof setup>["service"], caller: AuthContext) =>
        service.embed(caller, { texts: ["hello"] }),
    ],
  ] as const)(
    "asks no provider to %s for a session whose person was deactivated after the capture, nor for a revoked key",
    async (_kind, call) => {
      for (const [caller, standing, cause] of [
        [
          person(),
          callerStanding({ account: async () => false }),
          "account-inactive",
        ],
        [
          keyCaller(),
          callerStanding({
            key: async () => ({ verdict: "revoked" as const }),
          }),
          "key-revoked",
        ],
      ] as const) {
        const provider = stubProvider();
        const { service, events } = setup({
          provider,
          standing: standing.standing,
        });
        const error = await refusal(call(service, caller));
        expect(error.code).toBe("AUTH_REQUIRED");
        expect(error.logContext?.cause).toBe(cause);
        expect(provider.run).not.toHaveBeenCalled();
        expect(provider.stream).not.toHaveBeenCalled();
        expect(provider.embed).not.toHaveBeenCalled();
        // Refused before the provider: a refusal, as any admission's.
        expect(events.map(e => e.result)).toEqual(["refused"]);
      }
    }
  );

  it("refuses a read whose run ends while its caller is being asked about, before anything is read", async () => {
    let calls = 0;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const { standing } = callerStanding({
      account: async () => {
        calls += 1;
        // Core's own check answers at once; the read's waits, so the run ends
        // while the read is still asking.
        if (calls > 1) await held;
        return true;
      },
    });
    const content = contentSources();
    const provider = stubProvider();
    let pending: Promise<unknown> | undefined;
    provider.run.mockImplementation(async (request: AIProviderRunRequest) => {
      provider.asked.push(request);
      pending = request.content?.findEntryById("posts", "p1").then(
        () => undefined,
        (error: unknown) => error
      );
      return { output: { alt: "x" }, usage: USAGE };
    });
    const { service } = setup({ provider, content, standing });
    await service.run(person(), summaryRun);
    release();
    const error = await pending;
    expect(NextlyError.is(error) && error.logContext?.reason).toBe(
      "ai-run-ended"
    );
    expect(content.reads).toEqual([]);
  });
});

describe("a probe: whether a saved answer exists, with nothing spent", () => {
  const altText = {
    task: { owner: "@nextlyhq/plugin-ai", name: "alt-text" },
    input: {},
    target: { collection: "posts", id: "p1" },
  };

  /** A provider that answers a probe with `cached`, and says it used something. */
  function probing(cached: unknown) {
    const provider = stubProvider();
    provider.run.mockImplementation(async (request: AIProviderRunRequest) => {
      provider.asked.push(request);
      return { output: { cached } as never, usage: USAGE };
    });
    return provider;
  }

  it("asks the provider with probe set and no answer check, answers whether one is kept, and emits no usage event", async () => {
    const provider = probing(true);
    const { service, events } = setup({
      provider,
      targets: ["read-posts", "update-posts"],
    });
    const out = await service.run(person(), { ...altText, probe: true });
    expect(out).toEqual({
      output: { cached: true },
      usage: {
        model: null,
        tokensIn: 0,
        tokensOut: 0,
        estimatedCostMicroUsd: null,
      },
    });
    expect(provider.asked[0]?.probe).toBe(true);
    expect(provider.asked[0]?.checkAnswer).toBeUndefined();
    expect(events).toEqual([]);

    // The control: the same run, not a probe, records its one event.
    const real = setup({
      provider: stubProvider(),
      targets: ["read-posts", "update-posts"],
    });
    await real.service.run(person(), altText);
    expect(real.events).toHaveLength(1);
  });

  it("is admitted exactly as a run: a caller who may not edit the target is refused before the provider is asked, and nothing is emitted", async () => {
    const provider = probing(true);
    const { service, events } = setup({ provider, targets: ["read-posts"] });
    const error = await refusal(
      service.run(person(), { ...altText, probe: true })
    );
    expect(error.code).toBe("FORBIDDEN");
    expect(provider.run).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("asks the caller again before the provider, as a run does", async () => {
    const provider = probing(false);
    const { service } = setup({
      provider,
      targets: ["read-posts", "update-posts"],
      standing: callerStanding({ account: async () => false }).standing,
    });
    const error = await refusal(
      service.run(person(), { ...altText, probe: true })
    );
    expect(error.code).toBe("AUTH_REQUIRED");
    expect(provider.run).not.toHaveBeenCalled();
  });

  it("refuses a probe answer that isn't only whether one is kept", async () => {
    for (const answer of ["yes", { cached: true, alt: "leak" }]) {
      const provider = stubProvider();
      provider.run.mockResolvedValueOnce({
        output: (typeof answer === "string"
          ? { cached: answer }
          : answer) as never,
        usage: USAGE,
      });
      const { service } = setup({
        provider,
        targets: ["read-posts", "update-posts"],
      });
      const error = await refusal(
        service.run(person(), { ...altText, probe: true })
      );
      expect(error.code).toBe("EXTERNAL_SERVICE_ERROR");
    }
  });

  it("can't be a stream", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    const error = await refusal(
      service.stream(person(), {
        task: { owner: "plugin-seo", name: "summary" },
        input: "x",
        probe: true,
      })
    );
    expect(error.code).toBe("INVALID_INPUT");
    expect(provider.stream).not.toHaveBeenCalled();
  });

  it("isn't asked for by a run or a stream whose probe is false", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    const summary = {
      task: { owner: "plugin-seo", name: "summary" },
      input: "x",
      probe: false,
    };
    await service.run(person(), summary);
    for await (const _text of await service.stream(person(), summary)) {
      // Read to its end.
    }
    expect(provider.run).toHaveBeenCalledTimes(1);
    expect(provider.stream).toHaveBeenCalledTimes(1);
    for (const [request] of [
      ...provider.run.mock.calls,
      ...provider.stream.mock.calls,
    ]) {
      expect(request).not.toHaveProperty("probe");
    }
  });
});

describe("a run's deadline", () => {
  const summary = {
    task: { owner: "plugin-seo", name: "summary" },
    input: "x",
  };

  it("is handed to the provider as asked, and left off where none was asked", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    await service.run(person(), { ...summary, deadlineMs: 45_000 });
    await service.run(person(), summary);
    expect(provider.asked[0]?.deadlineMs).toBe(45_000);
    expect(provider.asked[1] && "deadlineMs" in provider.asked[1]).toBe(false);
  });

  it("refuses one that isn't a whole number of milliseconds within core's most, before the provider is asked", async () => {
    for (const deadlineMs of [0, -5, 1.5, Number.NaN, 10 * 60_000 + 1]) {
      const provider = stubProvider();
      const { service } = setup({ provider });
      const error = await refusal(
        service.run(person(), { ...summary, deadlineMs })
      );
      expect(error.code, String(deadlineMs)).toBe("INVALID_INPUT");
      expect(provider.run).not.toHaveBeenCalled();
    }
  });

  it("is handed to a stream's provider too", async () => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    await service.stream(person(), { ...summary, deadlineMs: 45_000 });
    expect(provider.stream.mock.calls[0]?.[0]).toMatchObject({
      deadlineMs: 45_000,
    });
  });
});

describe("a stream's bounds", () => {
  it.each([
    ["a probe that isn't true or false", { probe: "yes" as never }],
    ["a deadline of no time", { deadlineMs: 0 }],
    ["a deadline past core's most", { deadlineMs: 10 * 60_000 + 1 }],
  ])("refuse %s, before the provider is asked", async (_what, bounds) => {
    const provider = stubProvider();
    const { service } = setup({ provider });
    const error = await refusal(
      service.stream(person(), {
        task: { owner: "plugin-seo", name: "summary" },
        input: "x",
        ...bounds,
      })
    );
    expect(error.code).toBe("INVALID_INPUT");
    expect(provider.stream).not.toHaveBeenCalled();
  });
});

describe("a task's bulk mark, as a status tells it", () => {
  function bulkTask(bulk: boolean | undefined): AITaskRunDeclaration {
    const [registered] = collectAITasks([
      {
        name: "plugin-seo",
        version: "1.0.0",
        nextly: ">=0.0.1",
        contributes: {
          aiTasks: [
            {
              name: "summary",
              version: 1,
              title: "Summary",
              description: "Summarises text.",
              input: z.object({ text: z.string() }),
              output: z.object({ alt: z.string() }),
              role: "writer",
              instructions: "Summarise the text.",
              resultGoesTo: "caller",
              ...(bulk === undefined ? {} : { bulk }),
              costHint: { inputTokens: 400, outputTokens: 60 },
            },
          ],
        },
      } as PluginDefinition,
    ]);
    if (registered === undefined) throw new Error("not registered");
    return registered;
  }

  it("says whether each task may run in a bulk job, false where the task doesn't say", async () => {
    for (const [declaredBulk, told] of [
      [true, true],
      [false, false],
      [undefined, false],
    ] as const) {
      const { service } = setup({
        provider: stubProvider(),
        tasks: [SUMMARY],
        shapes: { "plugin-seo/summary": bulkTask(declaredBulk) },
      });
      const status = await service.status(person());
      expect(status.tasks[0]?.bulk, String(declaredBulk)).toBe(told);
    }
  });

  it("tells the provider the task's bulk mark and cost hint", async () => {
    const provider = stubProvider();
    const { service } = setup({
      provider,
      tasks: [SUMMARY],
      shapes: { "plugin-seo/summary": bulkTask(true) },
    });
    await service.run(person(), {
      task: { owner: "plugin-seo", name: "summary" },
      input: { text: "x" },
    });
    expect(provider.asked[0]?.declaration).toMatchObject({
      bulk: true,
      costHint: { inputTokens: 400, outputTokens: 60 },
    });
  });
});
