/**
 * `nextly ai status`'s report and output, from core's own AI service over a stub provider:
 *
 * - configured, with each provider and where its key comes from, each role's model, the budgets
 *   and this month's spend, and the tasks the person may run, as text and as `--json`;
 * - not set up and turned off: said plainly, and still exit 0, since the state was read;
 * - a person who may not manage AI's settings sees no settings, told which permission they lack;
 * - nothing is asked of the provider but its status and its summary: no run, no test, no fetch;
 * - a refusal (a database not on this machine) ends 2, a failure to read 1.
 *
 * What separates a correct status from a plausible broken one: an exit code that means "not set
 * up", a summary shown to anyone, a key's characters in the output, and a status that runs Test
 * my key, which spends.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../../../auth/middleware";
import type {
  AIProvider,
  AISettingsSummary,
} from "../../../domains/ai/ai-contract";
import { createAIService } from "../../../domains/ai/ai-service";
import { withAISettings } from "../../../domains/ai/ai-settings-summary";
import { CliError } from "../../errors";
import { createLogger } from "../../utils/logger";
import { runAIStatusCommand, statusReport } from "../ai-status";

/** An obviously fake key: the stub's environment holds it, and no output may. */
const FAKE_KEY = "sk-FAKE-status-key-0000000000WxYz";

const SUMMARY: AISettingsSummary = {
  providers: [
    {
      id: "openai",
      kind: "openai",
      key: "environment",
      variable: "OPENAI_API_KEY",
      proposed: { fast: "gpt-fast" },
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
      model: "gpt-fast",
      setIn: "settings",
      fallback: null,
    },
    writer: {
      provider: "openai",
      model: "gpt-writer",
      setIn: "config",
      fallback: null,
    },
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

/** A provider that answers its status and summary, and fails anything that would send. */
function provider(): AIProvider {
  const sends = () => Promise.reject(new Error(`sent with ${FAKE_KEY}`));
  return {
    permissions: {
      use: { action: "use", resource: "ai" },
      bulk: { action: "run", resource: "bulk-ai-jobs" },
      manage: { action: "manage", resource: "ai-settings" },
    },
    status: () => ({ roles: { fast: true, writer: true } }),
    run: vi.fn(sends),
    stream: vi.fn(sends),
    embed: vi.fn(sends),
    test: vi.fn(sends),
    settings: vi.fn(async () => SUMMARY),
  };
}

const PERSON: AuthContext = {
  userId: "u1",
  permissions: [],
  roles: [],
  authMethod: "session",
};

/** Core's status for the person, holding `held`, with the summary where they may see it. */
async function statusFor(
  stub: AIProvider | undefined,
  held: readonly string[],
  off = false
) {
  const service = createAIService({
    provider: () => stub,
    turnedOff: () => off,
    quietPlugins: () => (off ? ["@nextlyhq/plugin-ai"] : []),
    tasks: () => [
      {
        owner: "@nextlyhq/plugin-ai",
        name: "alt-text",
        role: "fast",
        writesToTarget: false,
      },
    ],
    holds: async (_c, p) => held.includes(`${p.action}-${p.resource}`),
    requirePermission: async () => undefined,
    authorizeTarget: async () => undefined,
    mayTarget: async () => true,
    emit: async () => undefined,
    now: () => new Date("2026-12-22T10:00:00Z"),
  });
  return statusReport(
    await withAISettings(await service.status(PERSON), { provider: () => stub })
  );
}

/** Everything written while `work` runs, and its exit code. */
async function written(work: () => Promise<number>) {
  const lines: string[] = [];
  const keep = (chunk: unknown, ...rest: unknown[]) => {
    lines.push(String(chunk));
    const done = rest.find(arg => typeof arg === "function") as
      | (() => void)
      | undefined;
    done?.();
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(keep);
  vi.spyOn(process.stderr, "write").mockImplementation(keep);
  vi.spyOn(console, "log").mockImplementation((...args) =>
    lines.push(args.join(" "))
  );
  vi.spyOn(console, "error").mockImplementation((...args) =>
    lines.push(args.join(" "))
  );
  const exitCode = await work();
  vi.restoreAllMocks();
  return { exitCode, text: lines.join("\n") };
}

const show = (
  mode: "text" | "json",
  run: () => Promise<ReturnType<typeof statusReport>>
) =>
  written(() =>
    runAIStatusCommand({ mode, logger: createLogger({ noColor: true }), run })
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe("nextly ai status", () => {
  it("shows providers, key sources, roles, budgets, spend and tasks, asking the provider nothing that sends", async () => {
    const stub = provider();
    const fetch = vi.spyOn(globalThis, "fetch");
    const report = await statusFor(stub, ["use-ai", "manage-ai-settings"]);
    const { exitCode, text } = await show("text", async () => report);
    expect(exitCode).toBe(0);
    expect(text).toContain("AI: configured");
    expect(text).toContain(
      "openai     key from the environment (OPENAI_API_KEY)"
    );
    expect(text).toContain("fast       openai · gpt-fast  (AI settings)");
    expect(text).toContain("writer     openai · gpt-writer  (set in config)");
    expect(text).toContain("vision     —  not mapped");
    expect(text).toContain("site         $3.12 of $20.00");
    expect(text).toContain("Spend this month: $3.12 (estimated)");
    expect(text).toContain("@nextlyhq/plugin-ai/alt-text");
    expect(text).not.toContain(FAKE_KEY.slice(-8));
    expect(stub.run).not.toHaveBeenCalled();
    expect(stub.test).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gives the same report as one --json document", async () => {
    const report = await statusFor(provider(), [
      "use-ai",
      "manage-ai-settings",
    ]);
    const { exitCode, text } = await show("json", async () => report);
    const document = JSON.parse(text.trim()) as {
      operation: string;
      result: unknown;
    };
    expect(exitCode).toBe(0);
    expect(document.operation).toBe("ai.status");
    expect(document.result).toEqual(JSON.parse(JSON.stringify(report)));
    expect(report.settings).toEqual(SUMMARY);
  });

  it("says AI isn't set up, and ends 0, where no package provides it", async () => {
    const report = await statusFor(undefined, []);
    const { exitCode, text } = await show("text", async () => report);
    expect(exitCode).toBe(0);
    expect(report).toMatchObject({
      configured: false,
      reason: "no-ai-package",
      settings: null,
    });
    expect(text).toContain("AI: not set up. Run `nextly ai setup`.");
  });

  it("says AI is turned off, and ends 0", async () => {
    const report = await statusFor(provider(), ["manage-ai-settings"], true);
    const { exitCode, text } = await show("text", async () => report);
    expect(exitCode).toBe(0);
    expect(text).toContain("AI: turned off");
    expect(report.settings).toBeNull();
  });

  it("leaves the settings out for a person who may not manage them, naming the permission", async () => {
    const stub = provider();
    const report = await statusFor(stub, ["use-ai"]);
    const { text } = await show("text", async () => report);
    expect(report.settings).toBeNull();
    expect(report.settingsLeftOut).toBe("needs-permission");
    expect(report.settingsPermission).toBe("manage-ai-settings");
    expect(text).toContain('need "manage-ai-settings"');
    expect(stub.settings).not.toHaveBeenCalled();
  });

  it("ends 2 for a refusal to fix first, and 1 when it couldn't read the state", async () => {
    const refused = await show("text", () =>
      Promise.reject(
        new CliError("OPERATION_LIVE_DATABASE_REFUSED", {
          what: "w",
          why: "y",
          next: "n",
        })
      )
    );
    expect(refused.exitCode).toBe(2);
    const failed = await show("text", () =>
      Promise.reject(new Error("no database"))
    );
    expect(failed.exitCode).toBe(1);
  });
});
