/**
 * Core's part of a key test, over core's own AI service and a stub provider:
 * a caller who may not manage AI's settings is refused before the provider
 * is asked, AI that isn't configured is refused, trusted server code is let
 * through as every trusted AI call is, and the provider's report is read as
 * outside input.
 */
import { describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../../../auth/middleware";
import { NextlyError } from "../../../errors/nextly-error";
import type {
  AIKeyTestReport,
  AIKeyTestRequest,
  AIProvider,
} from "../ai-contract";
import { testAIKeys, type AIKeyTestDeps } from "../ai-key-test";
import { createAIService, type AIServiceDeps } from "../ai-service";

const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
};

const REPORT: AIKeyTestReport = {
  checks: [
    {
      kind: "provider",
      provider: "openai",
      role: null,
      fallback: false,
      model: null,
      result: "passed",
      message: "The key was accepted.",
      code: null,
      docs: null,
      ms: null,
      costMicroUsd: null,
    },
  ],
};

function person(
  id = "user-1",
  authMethod: AuthContext["authMethod"] = "session"
): AuthContext {
  return { userId: id, permissions: [], roles: [], authMethod };
}

/** A provider whose key test answers `report`, counting what it was asked. */
function stubProvider(report: unknown = REPORT) {
  const asked: AIKeyTestRequest[] = [];
  const provider = {
    permissions: { ...DECLARED },
    status: () => ({ roles: { fast: true } }),
    run: () => Promise.reject(new Error("not asked")),
    stream: () => Promise.reject(new Error("not asked")),
    embed: () => Promise.reject(new Error("not asked")),
    test: vi.fn(async (request: AIKeyTestRequest) => {
      asked.push(request);
      return report as AIKeyTestReport;
    }),
  } satisfies AIProvider;
  return { provider, asked };
}

/**
 * Core's own AI service over `provider`, the caller holding `held`: the key
 * test reads its status, so the permission is decided by the service's one
 * access decision, trusted code included.
 */
function deps(
  provider: AIProvider | undefined,
  held: readonly string[],
  off = false
): AIKeyTestDeps {
  const holds = (permission: { action: string; resource: string }) =>
    held.includes(`${permission.action}-${permission.resource}`);
  const serviceDeps: AIServiceDeps = {
    provider: () => provider,
    turnedOff: () => off,
    quietPlugins: () => [],
    tasks: () => [],
    holds: async (_caller, permission) => holds(permission),
    requirePermission: async () => undefined,
    authorizeTarget: async () => undefined,
    mayTarget: async () => true,
    emit: async () => undefined,
    now: () => new Date("2026-12-18T10:00:00Z"),
  };
  const service = createAIService(serviceDeps);
  return {
    status: caller => service.status(caller),
    provider: () => provider,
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

describe("a key test, as core admits it", () => {
  it("refuses a person who may not manage AI's settings, naming the permission, before the provider is asked", async () => {
    const { provider } = stubProvider();
    const error = await refusal(
      testAIKeys(
        person(),
        { startedBy: "cli" },
        deps(provider, ["use-ai", "run-bulk-ai-jobs"])
      )
    );
    expect(error.code).toBe("FORBIDDEN");
    expect(error.publicData).toEqual({
      reason: "no-permission",
      permission: "manage-ai-settings",
    });
    expect(provider.test).not.toHaveBeenCalled();
  });

  it("refuses an API key that may not manage AI's settings the same way", async () => {
    const { provider } = stubProvider();
    const error = await refusal(
      testAIKeys(person("user-2", "api-key"), {}, deps(provider, ["use-ai"]))
    );
    expect(error.code).toBe("FORBIDDEN");
    expect(provider.test).not.toHaveBeenCalled();
  });

  it("asks the provider for a person who may, with who they are and how it started", async () => {
    const { provider, asked } = stubProvider();
    const report = await testAIKeys(
      person("ana"),
      { startedBy: "cli" },
      deps(provider, ["manage-ai-settings"])
    );
    expect(report).toEqual(REPORT);
    expect(asked).toEqual([{ personId: "ana", startedBy: "cli" }]);
  });

  it("keeps only the start a caller can stand behind: an API key's `cli` claim is `api`", async () => {
    const { provider, asked } = stubProvider();
    await testAIKeys(
      person("ana", "api-key"),
      { startedBy: "cli" },
      deps(provider, ["manage-ai-settings"])
    );
    expect(asked).toEqual([{ personId: "ana", startedBy: "api" }]);
  });

  it("lets trusted server code test, as every trusted AI call is let through", async () => {
    // The rule: core's AI service answers that trusted code (a null caller)
    // holds every AI permission (`holds` in `ai-service.ts`: "trusted code
    // holds everything"), as it does for a trusted run. It holds no grant
    // here, so only that rule lets it through.
    const { provider, asked } = stubProvider();
    await testAIKeys(null, {}, deps(provider, []));
    expect(asked).toEqual([{ personId: null, startedBy: "api" }]);
  });

  it("refuses while no package provides AI, and while AI is turned off, asking nothing", async () => {
    const absent = await refusal(
      testAIKeys(person(), {}, deps(undefined, ["manage-ai-settings"]))
    );
    expect(absent.code).toBe("SERVICE_UNAVAILABLE");
    expect(absent.logContext?.["reason"]).toBe("ai-no-ai-package");

    const { provider } = stubProvider();
    const off = await refusal(
      testAIKeys(person(), {}, deps(provider, ["manage-ai-settings"], true))
    );
    expect(off.logContext?.["reason"]).toBe("ai-turned-off");
    expect(provider.test).not.toHaveBeenCalled();
  });

  it("says the test isn't available from a provider older than the key test", async () => {
    const { provider } = stubProvider();
    const { test: _test, ...older } = provider;
    const error = await refusal(
      testAIKeys(person(), {}, deps(older, ["manage-ai-settings"]))
    );
    expect(error.logContext?.["reason"]).toBe("ai-key-test-unavailable");
  });

  it("refuses a report that isn't one, keeping nothing of it", async () => {
    const key = "sk-live-echoed-back-2f9c";
    const { provider } = stubProvider({
      checks: [{ ...REPORT.checks[0], echoed: key }],
    });
    const error = await refusal(
      testAIKeys(person(), {}, deps(provider, ["manage-ai-settings"]))
    );
    expect(error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(error.logContext)).not.toContain(key);
    expect(error.publicMessage).not.toContain(key);
  });
});
