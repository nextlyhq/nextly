/**
 * `nextly ai test`'s ending and output: 0 when no check failed, 2 when any
 * did or the run was refused, 1 when it couldn't run; `--json` gives the
 * same report as text does, in the command line's one document. A person
 * who may not manage AI's settings is refused through core's own key test,
 * with nothing asked of the provider; and nothing the run can't stand behind
 * (an error's internal context) reaches the text or the document.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../../../auth/middleware";
import type {
  AIKeyTestReport,
  AIKeyTestRequest,
  AIProvider,
} from "../../../domains/ai/ai-contract";
import { testAIKeys } from "../../../domains/ai/ai-key-test";
import { createAIService } from "../../../domains/ai/ai-service";
import { NextlyError } from "../../../errors/nextly-error";
import { createLogger } from "../../utils/logger";
import { runAITestCommand, testAsPerson } from "../ai-test";

const KEY = "sk-live-never-shown-5d2b8e";

const PROVIDER_LINE = {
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
} as const;

const FAST_LINE = {
  kind: "role",
  provider: "openai",
  role: "fast",
  fallback: false,
  model: "gpt-6-luna",
  result: "passed",
  message: "The model answered as the role needs.",
  code: null,
  docs: null,
  ms: 412,
  costMicroUsd: 18,
} as const;

const IMAGE_LINE = {
  ...FAST_LINE,
  role: "image",
  model: "gpt-image-9",
  result: "not-tested",
  message: "Not tested: the list doesn't name it.",
  ms: null,
  costMicroUsd: null,
} as const;

const PASSED: AIKeyTestReport = {
  checks: [PROVIDER_LINE, FAST_LINE, IMAGE_LINE],
};

const FAILED: AIKeyTestReport = {
  checks: [
    {
      ...PROVIDER_LINE,
      result: "failed",
      message: "The key was refused. Check OPENAI_API_KEY.",
      code: "AI_KEY_REFUSED",
      docs: "https://nextlyhq.com/docs/cli/errors/ai-key-refused",
    },
    {
      ...FAST_LINE,
      result: "failed",
      message: "The key was refused. Check OPENAI_API_KEY.",
      code: "AI_KEY_REFUSED",
      docs: "https://nextlyhq.com/docs/cli/errors/ai-key-refused",
    },
  ],
};

/** Everything the run wrote, to standard output and standard error alike. */
function captured() {
  const out: string[] = [];
  const err: string[] = [];
  const keep =
    (into: string[]) =>
    (chunk: unknown, ...rest: unknown[]) => {
      into.push(String(chunk));
      const done = rest.find(arg => typeof arg === "function") as
        | ((error?: Error | null) => void)
        | undefined;
      done?.();
      return true;
    };
  vi.spyOn(process.stdout, "write").mockImplementation(keep(out));
  vi.spyOn(process.stderr, "write").mockImplementation(keep(err));
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    out.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    err.push(args.map(String).join(" "));
  });
  return {
    out: () => out.join("\n"),
    all: () => [...out, ...err].join("\n"),
  };
}

async function run(
  mode: "text" | "json",
  test: () => Promise<AIKeyTestReport>
) {
  const io = captured();
  const exitCode = await runAITestCommand({
    mode,
    logger: createLogger({ noColor: true }),
    run: test,
  });
  return { exitCode, ...io };
}

/** The one document `--json` wrote. */
function documentOf(out: string) {
  return JSON.parse(out.trim()) as {
    schema: string;
    operation: string;
    ok: boolean;
    exitCode: number;
    result: AIKeyTestReport | null;
    errors: { code: string; message: string; next: string | null }[];
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("nextly ai test ends", () => {
  it("with 0 when no check failed, a check not tested included", async () => {
    const ran = await run("text", () => Promise.resolve(PASSED));
    expect(ran.exitCode).toBe(0);
    expect(ran.all()).toContain(
      "fast · openai · gpt-6-luna (412 ms, $0.000018): The model answered as the role needs."
    );
    expect(ran.all()).toContain("Every check passed.");
  });

  it("with 2 when any check failed, each with its code and docs page", async () => {
    const ran = await run("text", () => Promise.resolve(FAILED));
    expect(ran.exitCode).toBe(2);
    expect(ran.all()).toContain(
      "openai key: The key was refused. Check OPENAI_API_KEY."
    );
    expect(ran.all()).toContain(
      "AI_KEY_REFUSED · https://nextlyhq.com/docs/cli/errors/ai-key-refused"
    );
    expect(ran.all()).toContain("2 of 2 checks failed.");
  });

  it("with 1 when it couldn't run: AI not set up, and the command that adds it", async () => {
    const ran = await run("text", () =>
      Promise.reject(
        NextlyError.serviceUnavailable({
          publicMessage:
            "AI isn't set up on this site, so there are no keys to test.",
          logContext: { reason: "ai-no-ai-package" },
        })
      )
    );
    expect(ran.exitCode).toBe(1);
    expect(ran.all()).toContain("AI_NOT_CONFIGURED");
    expect(ran.all()).toContain("nextly plugins add @nextlyhq/plugin-ai");
  });
});

describe("nextly ai test --json", () => {
  it("gives the same report as text, in the one document, ok only at 0", async () => {
    for (const [report, exitCode] of [
      [PASSED, 0],
      [FAILED, 2],
    ] as const) {
      const ran = await run("json", () => Promise.resolve(report));
      expect(ran.exitCode).toBe(exitCode);
      const document = documentOf(ran.out());
      expect(document).toMatchObject({
        schema: "nextly.ai.test/1",
        operation: "ai.test",
        ok: exitCode === 0,
        exitCode,
        errors: [],
      });
      expect(document.result).toEqual(report);
    }
  });

  it("carries a run that couldn't run as its error, with exit 1", async () => {
    const ran = await run("json", () =>
      Promise.reject(
        NextlyError.serviceUnavailable({
          publicMessage:
            "AI isn't set up on this site, so there are no keys to test.",
          logContext: { reason: "ai-no-ai-package" },
        })
      )
    );
    expect(ran.exitCode).toBe(1);
    const document = documentOf(ran.out());
    expect(document).toMatchObject({ ok: false, exitCode: 1, result: null });
    expect(document.errors[0]?.code).toBe("AI_NOT_CONFIGURED");
    expect(document.errors[0]?.next).toContain(
      "nextly plugins add @nextlyhq/plugin-ai"
    );
  });

  it("writes nothing of an error's internal context, a key among it, as text or JSON", async () => {
    const leaky = () =>
      Promise.reject(
        NextlyError.internal({
          logMessage: `the provider echoed ${KEY}`,
          logContext: { reason: "ai-key-test-report-unreadable", key: KEY },
        })
      );
    for (const mode of ["text", "json"] as const) {
      const ran = await run(mode, leaky);
      expect(ran.exitCode).toBe(1);
      expect(ran.all()).not.toContain(KEY);
    }
  });
});

describe("a person who may not manage AI's settings", () => {
  /**
   * Core's own key test, over core's AI service with a provider whose key
   * test is watched, the person holding "Use AI" alone.
   */
  function coreTest(held: readonly string[]) {
    const asked: AIKeyTestRequest[] = [];
    const provider: AIProvider = {
      permissions: {
        use: { action: "use", resource: "ai" },
        bulk: { action: "run", resource: "bulk-ai-jobs" },
        manage: { action: "manage", resource: "ai-settings" },
      },
      status: () => ({ roles: { fast: true } }),
      run: () => Promise.reject(new Error("not asked")),
      stream: () => Promise.reject(new Error("not asked")),
      embed: () => Promise.reject(new Error("not asked")),
      test: request => {
        asked.push(request);
        return Promise.resolve(PASSED);
      },
    };
    const service = createAIService({
      provider: () => provider,
      turnedOff: () => false,
      quietPlugins: () => [],
      tasks: () => [],
      holds: async (_caller, permission) =>
        held.includes(`${permission.action}-${permission.resource}`),
      requirePermission: async () => undefined,
      authorizeTarget: async () => undefined,
      mayTarget: async () => true,
      emit: async () => undefined,
      now: () => new Date("2026-12-18T10:00:00Z"),
    });
    const test = (args: { user?: { id: string | number } }) => {
      const caller: AuthContext = {
        userId: String(args.user?.id),
        permissions: [],
        roles: [],
        authMethod: "session",
      };
      return testAIKeys(
        caller,
        { startedBy: "cli" },
        {
          status: c => service.status(c),
          provider: () => provider,
        }
      );
    };
    return { asked, test };
  }

  it("is refused, naming the permission, with exit 2 and nothing asked of the provider", async () => {
    const { asked, test } = coreTest(["use-ai"]);
    for (const mode of ["text", "json"] as const) {
      const ran = await run(mode, () =>
        testAsPerson({ userId: "ana", name: "Ana" }, test)
      );
      expect(ran.exitCode).toBe(2);
      expect(ran.all()).toContain("ACTING_PERSON_NOT_PERMITTED");
      expect(ran.all()).toContain("manage-ai-settings");
    }
    expect(asked).toEqual([]);
  });

  it("and one who may is tested, as the command line", async () => {
    const { asked, test } = coreTest(["manage-ai-settings"]);
    const ran = await run("text", () =>
      testAsPerson({ userId: "ana", name: "Ana" }, test)
    );
    expect(ran.exitCode).toBe(0);
    expect(asked).toEqual([{ personId: "ana", startedBy: "cli" }]);
  });
});
