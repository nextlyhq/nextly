/**
 * Core's part of the AI settings summary, over core's own AI service and a
 * stub provider: only a caller who may manage AI's settings gets one, and
 * the provider isn't asked for anyone else; AI that isn't configured gets
 * none; and the provider's answer is read as outside input, so one carrying
 * any part of a key is refused rather than passed on.
 */
import { describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../../../auth/middleware";
import { NextlyError } from "../../../errors/nextly-error";
import type { AIProvider, AISettingsSummary } from "../ai-contract";
import { createAIService, type AIServiceDeps } from "../ai-service";
import { withAISettings } from "../ai-settings-summary";

const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
};

const SUMMARY: AISettingsSummary = {
  providers: [
    {
      id: "openai",
      kind: "openai",
      key: "environment",
      variable: "OPENAI_API_KEY",
      proposed: { fast: "gpt-small" },
    },
  ],
  kinds: [
    {
      kind: "openai",
      keyOnly: true,
      configLines: ['ai({ providers: [{ kind: "openai" }] }),'],
    },
  ],
  roles: {
    fast: {
      provider: "openai",
      model: "gpt-small",
      setIn: "settings",
      fallback: null,
    },
    writer: null,
    vision: null,
    embedding: null,
    image: null,
  },
  storedKeys: true,
  budgets: [
    {
      scope: "site",
      task: null,
      limitMicroUsd: 20_000_000,
      usedMicroUsd: 3_120_000,
    },
  ],
  month: "2026-12",
  spentMicroUsd: 3_120_000,
};

function person(id = "user-1"): AuthContext {
  return { userId: id, permissions: [], roles: [], authMethod: "session" };
}

function stubProvider(summary: unknown = SUMMARY) {
  return {
    permissions: { ...DECLARED },
    status: () => ({ roles: { fast: true } }),
    run: () => Promise.reject(new Error("not asked")),
    stream: () => Promise.reject(new Error("not asked")),
    embed: () => Promise.reject(new Error("not asked")),
    settings: vi.fn(async () => summary as AISettingsSummary),
  } satisfies AIProvider;
}

/** Core's own status for `caller`, over `provider`, holding `held`. */
async function statusOf(
  provider: AIProvider,
  held: readonly string[],
  caller: AuthContext | null = person(),
  off = false
) {
  const deps: AIServiceDeps = {
    provider: () => provider,
    turnedOff: () => off,
    quietPlugins: () => [],
    tasks: () => [],
    holds: async (_caller, p) => held.includes(`${p.action}-${p.resource}`),
    requirePermission: async () => undefined,
    authorizeTarget: async () => undefined,
    mayTarget: async () => true,
    emit: async () => undefined,
    now: () => new Date("2026-12-22T10:00:00Z"),
  };
  return createAIService(deps).status(caller);
}

describe("the AI settings summary on a status", () => {
  it("is given to a caller who may manage AI's settings", async () => {
    const provider = stubProvider();
    const status = await statusOf(provider, ["manage-ai-settings"]);
    const withSummary = await withAISettings(status, {
      provider: () => provider,
    });
    expect(withSummary.settings).toEqual(SUMMARY);
  });

  it("is left out for a caller who may not, and the provider isn't asked", async () => {
    const provider = stubProvider();
    const status = await statusOf(provider, ["use-ai"]);
    const answered = await withAISettings(status, { provider: () => provider });
    expect(answered).not.toHaveProperty("settings");
    expect(provider.settings).not.toHaveBeenCalled();
    // The permission they lack, as the provider names it.
    expect(answered.settingsPermission).toBe("manage-ai-settings");
  });

  it("is left out while AI is turned off, and the provider isn't asked", async () => {
    const provider = stubProvider();
    const status = await statusOf(
      provider,
      ["manage-ai-settings"],
      person(),
      true
    );
    const answered = await withAISettings(status, { provider: () => provider });
    expect(answered.configured).toBe(false);
    expect(answered).not.toHaveProperty("settings");
    expect(provider.settings).not.toHaveBeenCalled();
  });

  it("is left out for a provider that gives none, an older one", async () => {
    const { settings: _none, ...older } = stubProvider();
    const status = await statusOf(older, ["manage-ai-settings"]);
    const answered = await withAISettings(status, { provider: () => older });
    expect(answered).not.toHaveProperty("settings");
  });

  it("reads every variable name the provider's config takes: a leading underscore, a long name", async () => {
    for (const variable of ["_OPENAI_KEY", `OPENAI_${"K".repeat(121)}`]) {
      const named = {
        ...SUMMARY,
        providers: [{ ...SUMMARY.providers[0], variable }],
      };
      const provider = stubProvider(named);
      const status = await statusOf(provider, ["manage-ai-settings"]);
      const answered = await withAISettings(status, {
        provider: () => provider,
      });
      expect(answered.settings?.providers[0]?.variable).toBe(variable);
    }
  });

  it("reads a variable name longer than 128 characters, which the config has always taken", async () => {
    const variable = `OPENAI_${"K".repeat(150)}`;
    const named = {
      ...SUMMARY,
      providers: [{ ...SUMMARY.providers[0], variable }],
    };
    const provider = stubProvider(named);
    const status = await statusOf(provider, ["manage-ai-settings"]);
    const answered = await withAISettings(status, {
      provider: () => provider,
    });
    expect(answered.settings?.providers[0]?.variable).toBe(variable);
  });

  it("reads a task budget whose owner has the longest name the budgets take, 214 characters", async () => {
    const owner = `@acme/${"p".repeat(208)}`;
    const named = {
      ...SUMMARY,
      budgets: [
        {
          scope: "task" as const,
          task: { owner, name: "alt-text" },
          limitMicroUsd: 1_000_000,
          usedMicroUsd: 0,
        },
      ],
    };
    const provider = stubProvider(named);
    const status = await statusOf(provider, ["manage-ai-settings"]);
    const answered = await withAISettings(status, {
      provider: () => provider,
    });
    expect(answered.settings?.budgets[0]?.task?.owner).toBe(owner);
  });

  it("reads as many providers as the config names, past fifty", async () => {
    const providers = Array.from({ length: 51 }, (_, index) => ({
      ...SUMMARY.providers[0],
      id: `p${index}`,
    }));
    const provider = stubProvider({ ...SUMMARY, providers });
    const status = await statusOf(provider, ["manage-ai-settings"]);
    const answered = await withAISettings(status, {
      provider: () => provider,
    });
    expect(answered.settings?.providers).toHaveLength(51);
  });

  it("refuses a summary that carries part of a key, naming where, never what", async () => {
    const leaky = {
      ...SUMMARY,
      providers: [
        { ...SUMMARY.providers[0], lastFour: "FAKE-key-1234".slice(-4) },
      ],
    };
    const provider = stubProvider(leaky);
    const status = await statusOf(provider, ["manage-ai-settings"]);
    const error = await withAISettings(status, {
      provider: () => provider,
    }).then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    expect(NextlyError.is(error)).toBe(true);
    if (!NextlyError.is(error)) return;
    expect(error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(error.logContext)).not.toContain("1234");
  });
});
