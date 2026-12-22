/**
 * `nextly ai setup`, over a scripted person and a stand-in site in a temporary project folder:
 *
 * - the questions, in order, with the budget offer among them (a snapshot);
 * - each flag answering its question, and with no one to ask a missing answer stopping before
 *   anything is changed, naming its flag; `--yes` never supplying a key or a budget;
 * - the key: from the environment untouched, from standard input or the hidden prompt written
 *   into `.env.local` where there is one, else `.env`; an empty `NAME=` line filled in place, a
 *   line holding another value refused, a file git keeps refused; `--key` and `--api-key` refused
 *   without echoing;
 * - `--dry-run` writing no file, installing nothing, saving no setting and running no test;
 * - no output, text or `--json`, success or refusal, carrying the key or any 8 characters of it.
 *
 * What separates a correct setup from a plausible broken one: one that overwrites an existing
 * value, writes `.env` beside an `.env.local`, writes on a dry run, asks with no terminal, takes
 * the proposals without `--yes`, sets a budget by default, or prints the key in a refusal.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AIKeyTestReport,
  AISettingsSummary,
  AIStatus,
} from "../../../domains/ai/ai-contract";
import type { OperationRunOutcome } from "../../../operations/run/request";
import { CliError } from "../../errors";
import { createLogger } from "../../utils/logger";
import {
  projectHasPackage,
  runAISetupCommand,
  runSetup,
  type AISetupOptions,
  type AISetupReport,
  type SetupAsker,
  type SetupDeps,
} from "../ai-setup";

/**
 * An obviously fake key, never a real provider's: random letters after its
 * prefix, so no run of 8 of its characters is also a word the output says.
 */
const FAKE_KEY = "sk-FAKE-q7Zr2xW9mN4pL8vT3bY6cA1d";

const NO_ROLES: AISettingsSummary["roles"] = {
  fast: null,
  writer: null,
  vision: null,
  embedding: null,
  image: null,
};

/** A site with the AI package and OpenAI named in the config, no key yet. */
function summary(over: Partial<AISettingsSummary> = {}): AISettingsSummary {
  return {
    providers: [
      {
        id: "openai",
        kind: "openai",
        key: "none",
        variable: "OPENAI_API_KEY",
        proposed: { fast: "gpt-fast", writer: "gpt-writer" },
      },
    ],
    roles: NO_ROLES,
    storedKeys: true,
    budgets: [],
    month: "2026-12",
    spentMicroUsd: 0,
    ...over,
  };
}

function status(
  settings: AISettingsSummary | undefined,
  manage = true
): AIStatus {
  return {
    configured: true,
    roles: {
      fast: false,
      writer: false,
      vision: false,
      embedding: false,
      image: false,
    },
    permissions: { use: true, bulk: true, manage },
    tasks: [],
    ...(settings === undefined ? {} : { settings }),
  };
}

const PASSED: AIKeyTestReport = {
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

/** The questions asked, in order, and a script of answers. */
function scripted(answers: Record<string, string | boolean>, canAsk = true) {
  const asked: string[] = [];
  const said: string[] = [];
  const answer = (kind: string, question: string) => {
    asked.push(`${kind}: ${question}`);
    const key = Object.keys(answers).find(prefix =>
      question.startsWith(prefix)
    );
    if (key === undefined) throw new Error(`unscripted question: ${question}`);
    return answers[key];
  };
  const asker: SetupAsker = {
    canAsk,
    select: async (q, choices) =>
      String(answer(`select [${choices.join(", ")}]`, q)),
    confirm: async q => Boolean(answer("confirm", q)),
    secret: async q => String(answer("secret", q)),
    text: async (q, initial) =>
      String(answer(`text${initial === undefined ? "" : ` (${initial})`}`, q)),
    say: line => said.push(line),
  };
  return { asker, asked, said };
}

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nextly-ai-setup-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A stand-in site and project around `asker`, recording every write. */
function harness(
  asker: SetupAsker,
  over: {
    settings?: AISettingsSummary;
    hasPackage?: boolean;
    /** Whether the AI package takes the provider as its install option; it does unless said. */
    takesProviderOption?: boolean;
    env?: Record<string, string | undefined>;
    stdin?: string;
    gitKeeps?: SetupDeps["gitKeeps"];
    manage?: boolean;
  } = {}
) {
  const runs: { operation: string; input: unknown; dryRun: boolean }[] = [];
  const adds: string[] = [];
  let tests = 0;
  const env = over.env ?? {};
  /** One run of the add, recorded with its option, refused as the add refuses an option it doesn't take. */
  const addRun = (what: string, withOption: boolean, result: unknown) => {
    adds.push(withOption ? `${what} --option provider` : what);
    if (withOption && over.takesProviderOption === false) {
      return {
        exitCode: 1,
        result: null,
        problem: {
          code: "PLUGIN_OPTION_INVALID",
          message: 'An option given for "@nextlyhq/plugin-ai" cannot be used.',
          cause: "It asks for no options, and was given provider.",
          next: null,
        },
      };
    }
    return { exitCode: 0, result, problem: undefined };
  };
  const deps: SetupDeps = {
    asker,
    env,
    readStdin: () => {
      if (over.stdin === undefined) throw new Error("standard input was read");
      return over.stdin;
    },
    root,
    hasPackage: () => over.hasPackage ?? true,
    planAdd: async (provider, withOption) =>
      addRun(`plan ${provider}`, withOption, { planned: true }),
    applyAdd: async (provider, withOption) =>
      addRun(`apply ${provider}`, withOption, {}),
    continueAfterAdd: async provider => {
      adds.push(`continue ${provider}`);
      return { exitCode: 0, report: null, problem: undefined };
    },
    onSite: async (_dryRun, work) =>
      work({
        person: "Uma",
        status: async () =>
          status(over.settings ?? summary(), over.manage ?? true),
        run: async (operation, input, dryRun): Promise<OperationRunOutcome> => {
          runs.push({ operation, input, dryRun });
          return {
            status: dryRun ? "planned" : "done",
            exitCode: 0,
            result: {},
          } as OperationRunOutcome;
        },
        test: async () => {
          tests += 1;
          return PASSED;
        },
      }),
    gitKeeps: over.gitKeeps ?? (() => null),
  };
  return { deps, runs, adds, tests: () => tests, env };
}

/** The project's files and what each holds. */
function files(): Record<string, string> {
  return Object.fromEntries(
    readdirSync(root).map(name => [
      name,
      readFileSync(join(root, name), "utf8"),
    ])
  );
}

/** The error a run ended with. */
async function refusalOf(promise: Promise<unknown>): Promise<CliError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!(error instanceof CliError))
    throw new Error(`expected a CliError, got ${String(error)}`);
  return error;
}

describe("nextly ai setup at a terminal", () => {
  it("asks, in order: the key (hidden), the proposed models, the monthly site budget", async () => {
    const { asker, asked } = scripted({
      "Paste your openai key": FAKE_KEY,
      "Use these models?": true,
      "Monthly site budget": "20",
    });
    const h = harness(asker);
    const outcome = await runSetup({}, h.deps);
    expect(asked).toMatchInlineSnapshot(`
      [
        "secret: Paste your openai key for OPENAI_API_KEY (hidden; Enter to skip)",
        "confirm: Use these models?",
        "text: Monthly site budget in US dollars of estimated cost (Enter for none; none is set by default)",
      ]
    `);
    expect(outcome.exitCode).toBe(0);
    expect(h.runs).toEqual([
      {
        operation: "ai.roles.set",
        input: { role: "fast", provider: "openai", model: "gpt-fast" },
        dryRun: false,
      },
      {
        operation: "ai.roles.set",
        input: { role: "writer", provider: "openai", model: "gpt-writer" },
        dryRun: false,
      },
      { operation: "ai.budgets.set", input: { siteUsd: "20" }, dryRun: false },
    ]);
    expect(h.tests()).toBe(1);
    expect(files()[".env"]).toBe(
      `# Added by nextly ai setup\nOPENAI_API_KEY=${FAKE_KEY}\n`
    );
  });

  it("adds the package first when it is missing: the provider asked, the add's plan approved, then the rest in its own process", async () => {
    const { asker, asked } = scripted({
      "Which AI provider?": "anthropic",
      "Add @nextlyhq/plugin-ai as planned?": true,
    });
    const h = harness(asker, { hasPackage: false });
    await runSetup({}, h.deps);
    expect(asked).toEqual([
      "select [openai, anthropic, google, mistral, gateway, other]: Which AI provider?",
      "confirm: Add @nextlyhq/plugin-ai as planned?",
    ]);
    expect(h.adds).toEqual([
      "plan anthropic --option provider",
      "apply anthropic --option provider",
      "continue anthropic",
    ]);
  });

  it("adds a package that takes no provider option without it, prints the config line, and stops with 2", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { hasPackage: false, takesProviderOption: false });
    const outcome = await runSetup({ provider: "openai", yes: true }, h.deps);
    expect(h.adds).toEqual([
      "plan openai --option provider",
      "plan openai",
      "apply openai",
    ]);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.result?.package.added).toBe(true);
    expect(outcome.result?.addToConfig).toEqual([
      'ai({ providers: [{ kind: "openai" }] }),',
    ]);
    expect(outcome.result?.nextSteps.join("\n")).toContain("nextly.config.ts");
    expect(h.runs).toEqual([]);
  });

  it("names the config line on a dry run where the package takes no provider option", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { hasPackage: false, takesProviderOption: false });
    const outcome = await runSetup(
      { provider: "mistral", dryRun: true },
      h.deps
    );
    expect(h.adds).toEqual(["plan mistral --option provider", "plan mistral"]);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.result?.addToConfig).toEqual([
      'ai({ providers: [{ kind: "mistral" }] }),',
    ]);
  });

  it("stops at a declined plan, changing nothing", async () => {
    const { asker } = scripted({
      "Which AI provider?": "openai",
      "Add @nextlyhq/plugin-ai as planned?": false,
    });
    const h = harness(asker, { hasPackage: false });
    const outcome = await runSetup({}, h.deps);
    expect(outcome.exitCode).toBe(0);
    expect(h.adds).toEqual(["plan openai --option provider"]);
    expect(files()).toEqual({});
  });

  it("names the config lines for a provider that needs more than a key, and changes nothing", async () => {
    const { asker } = scripted({ "Which AI provider?": "other" });
    const h = harness(asker, { hasPackage: false });
    const error = await refusalOf(runSetup({}, h.deps));
    expect(error.code).toBe("AI_SETUP_PROVIDER_NEEDS_CONFIG");
    expect(error.next).toContain('kind: "openai-compatible"');
    expect(h.adds).toEqual([]);
  });

  it("sets no budget by default: Enter at the offer is none", async () => {
    const { asker } = scripted({
      "Paste your openai key": "",
      "Use these models?": true,
      "Monthly site budget": "",
    });
    const h = harness(asker);
    const outcome = await runSetup({}, h.deps);
    expect(h.runs.map(run => run.operation)).not.toContain("ai.budgets.set");
    expect(outcome.result?.budget).toEqual({
      offered: true,
      siteUsd: null,
      change: "none",
    });
  });
});

describe("nextly ai setup with no one to ask", () => {
  const nobody = () => scripted({}, false).asker;

  it("takes each answer from its flag", async () => {
    const h = harness(nobody(), { stdin: `${FAKE_KEY}\n` });
    const outcome = await runSetup(
      {
        keyStdin: true,
        role: ["fast=gpt-mine"],
        budget: "12.50",
        yes: true,
        test: false,
      },
      h.deps
    );
    expect(h.runs.map(run => run.input)).toEqual([
      { role: "fast", provider: "openai", model: "gpt-mine" },
      { role: "writer", provider: "openai", model: "gpt-writer" },
      { siteUsd: "12.50" },
    ]);
    expect(h.tests()).toBe(0);
    expect(outcome.result?.key).toMatchObject({
      source: "env-file",
      file: ".env",
      change: "added",
    });
  });

  it("stops before anything changes without a provider, naming --provider", async () => {
    const h = harness(nobody(), { hasPackage: false });
    const error = await refusalOf(runSetup({ yes: true }, h.deps));
    expect(error.code).toBe("AI_SETUP_ANSWER_NEEDED");
    expect(error.next).toContain("--provider");
    expect(h.adds).toEqual([]);
  });

  it("stops before anything changes without --yes for the add's plan", async () => {
    const h = harness(nobody(), { hasPackage: false });
    const error = await refusalOf(runSetup({ provider: "openai" }, h.deps));
    expect(error.code).toBe("AI_SETUP_ANSWER_NEEDED");
    expect(error.next).toContain("--yes");
    expect(h.adds).toEqual([]);
  });

  it("stops before anything changes without --yes or --role for the proposed models", async () => {
    const h = harness(nobody(), { env: { OPENAI_API_KEY: FAKE_KEY } });
    const error = await refusalOf(runSetup({}, h.deps));
    expect(error.code).toBe("AI_SETUP_ANSWER_NEEDED");
    expect(error.next).toContain("--role");
    expect(h.runs).toEqual([]);
  });

  it("writes no key when an answer is missing: --key-stdin without --yes, roles unmapped", async () => {
    writeFileSync(join(root, ".env"), "A=1\n");
    const h = harness(nobody(), { stdin: FAKE_KEY });
    const error = await refusalOf(runSetup({ keyStdin: true }, h.deps));
    expect(error.code).toBe("AI_SETUP_ANSWER_NEEDED");
    expect(files()).toEqual({ ".env": "A=1\n" });
    expect(h.env["OPENAI_API_KEY"]).toBeUndefined();
    expect(h.runs).toEqual([]);
  });

  it("never supplies a key or a budget with --yes", async () => {
    const h = harness(nobody());
    const outcome = await runSetup({ yes: true }, h.deps);
    expect(outcome.result?.key.source).toBe("none");
    expect(outcome.result?.budget.siteUsd).toBeNull();
    expect(h.runs.map(run => run.operation)).not.toContain("ai.budgets.set");
    expect(h.tests()).toBe(0);
    expect(files()).toEqual({});
  });

  it("refuses a bad --role or --budget before anything is read", async () => {
    const h = harness(nobody(), { hasPackage: false });
    await expect(
      runSetup({ role: ["sideways=x"] }, h.deps)
    ).rejects.toMatchObject({
      code: "AI_SETUP_FLAG_INVALID",
    });
    await expect(runSetup({ budget: "lots" }, h.deps)).rejects.toMatchObject({
      code: "AI_SETUP_FLAG_INVALID",
    });
    expect(h.adds).toEqual([]);
  });
});

describe("nextly ai setup and the key", () => {
  const nobody = () => scripted({}, false).asker;

  it("uses a key already in the environment and writes no file", async () => {
    const h = harness(nobody(), { env: { OPENAI_API_KEY: FAKE_KEY } });
    const outcome = await runSetup({ yes: true }, h.deps);
    expect(outcome.result?.key).toEqual({
      variable: "OPENAI_API_KEY",
      source: "environment",
      file: null,
      change: null,
    });
    expect(files()).toEqual({});
  });

  it("writes into .env.local where there is one, leaving every other line as it was", async () => {
    writeFileSync(
      join(root, ".env.local"),
      "DATABASE_URL=file:./dev.db\n# a note\n"
    );
    writeFileSync(join(root, ".env"), "OTHER=1\n");
    const h = harness(nobody(), { stdin: FAKE_KEY });
    await runSetup({ keyStdin: true, yes: true, test: false }, h.deps);
    expect(files()).toEqual({
      ".env.local": `DATABASE_URL=file:./dev.db\n# a note\n# Added by nextly ai setup\nOPENAI_API_KEY=${FAKE_KEY}\n`,
      ".env": "OTHER=1\n",
    });
  });

  it("fills an empty line, as plugins add writes it, in place", async () => {
    writeFileSync(join(root, ".env"), "A=1\nOPENAI_API_KEY=\nB=2\n");
    const h = harness(nobody(), { stdin: FAKE_KEY });
    const outcome = await runSetup(
      { keyStdin: true, yes: true, test: false },
      h.deps
    );
    expect(files()[".env"]).toBe(`A=1\nOPENAI_API_KEY=${FAKE_KEY}\nB=2\n`);
    expect(outcome.result?.key.change).toBe("filled");
  });

  it("refuses a line holding another value, naming the file and variable, never either value", async () => {
    const other = "sk-FAKE-someone-else-999999999999";
    writeFileSync(join(root, ".env"), `OPENAI_API_KEY=${other}\n`);
    const h = harness(nobody(), { stdin: FAKE_KEY });
    const error = await refusalOf(
      runSetup({ keyStdin: true, yes: true }, h.deps)
    );
    expect(error.code).toBe("AI_SETUP_ENV_VALUE_DIFFERS");
    const said = JSON.stringify([error.what, error.why, error.next]);
    expect(said).toContain(".env");
    expect(said).toContain("OPENAI_API_KEY");
    expect(said).not.toContain(other.slice(-8));
    expect(said).not.toContain(FAKE_KEY.slice(-8));
    expect(files()[".env"]).toBe(`OPENAI_API_KEY=${other}\n`);
    expect(h.runs).toEqual([]);
  });

  it("refuses a file git tracks or doesn't ignore, writing nothing", async () => {
    for (const kept of ["tracked", "not-ignored"] as const) {
      const h = harness(nobody(), { stdin: FAKE_KEY, gitKeeps: () => kept });
      const error = await refusalOf(
        runSetup({ keyStdin: true, yes: true }, h.deps)
      );
      expect(error.code).toBe("AI_SETUP_ENV_FILE_UNSAFE");
      expect(files()).toEqual({});
    }
  });

  it("refuses a key an env file can't hold safely, naming the variable alone", async () => {
    const h = harness(nobody(), { stdin: "sk-FAKE with $space" });
    const error = await refusalOf(
      runSetup({ keyStdin: true, yes: true }, h.deps)
    );
    expect(error.code).toBe("AI_SETUP_KEY_SHAPE");
    expect(error.what).not.toContain("$space");
    expect(files()).toEqual({});
  });

  it.each([
    [{ key: FAKE_KEY }, "--key"],
    [{ apiKey: FAKE_KEY }, "--api-key"],
  ] as const)(
    "refuses a key given as an argument (%s), naming the flag, never the key",
    async (options, flag) => {
      const h = harness(nobody(), { hasPackage: false });
      const error = await refusalOf(
        runSetup(options as AISetupOptions, h.deps)
      );
      expect(error.code).toBe("AI_SETUP_KEY_AS_ARGUMENT");
      expect(error.what).toContain(flag);
      expect(JSON.stringify(error)).not.toContain(FAKE_KEY.slice(-8));
      expect(h.adds).toEqual([]);
    }
  );
});

describe("nextly ai setup --dry-run", () => {
  it("plans the add and stops, installing nothing", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { hasPackage: false });
    const outcome = await runSetup(
      { provider: "openai", dryRun: true },
      h.deps
    );
    expect(outcome.exitCode).toBe(0);
    expect(h.adds).toEqual(["plan openai --option provider"]);
    expect(files()).toEqual({});
  });

  it("with the package, reads no key, writes no file, plans each setting and runs no test", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker);
    const outcome = await runSetup(
      { dryRun: true, yes: true, keyStdin: true, budget: "5" },
      h.deps
    );
    expect(files()).toEqual({});
    expect(h.runs.every(run => run.dryRun)).toBe(true);
    expect(h.runs.map(run => run.operation)).toEqual([
      "ai.roles.set",
      "ai.roles.set",
      "ai.budgets.set",
    ]);
    expect(h.tests()).toBe(0);
    expect(outcome.result?.dryRun).toBe(true);
  });
});

describe("nextly ai setup on a site", () => {
  it("leaves a role the config sets, and one already saved, as they are", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, {
      env: { OPENAI_API_KEY: FAKE_KEY },
      settings: summary({
        roles: {
          ...NO_ROLES,
          fast: {
            provider: "openai",
            model: "cfg",
            setIn: "config",
            fallback: null,
          },
          writer: {
            provider: "openai",
            model: "saved",
            setIn: "settings",
            fallback: null,
          },
        },
      }),
    });
    const outcome = await runSetup({ yes: true }, h.deps);
    expect(h.runs).toEqual([]);
    expect(outcome.result?.roles.slice(0, 2)).toEqual([
      { role: "fast", provider: "openai", model: "cfg", change: "config" },
      { role: "writer", provider: "openai", model: "saved", change: "kept" },
    ]);
  });

  it("refuses a person who may not manage AI's settings, naming it", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { manage: false });
    const error = await refusalOf(runSetup({ yes: true }, h.deps));
    expect(error.code).toBe("ACTING_PERSON_NOT_PERMITTED");
    expect(error.what).toContain("manage-ai-settings");
  });

  it("names the config line for a package with no provider named", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { settings: summary({ providers: [] }) });
    const error = await refusalOf(
      runSetup({ yes: true, provider: "mistral" }, h.deps)
    );
    expect(error.code).toBe("AI_SETUP_PROVIDER_NEEDS_CONFIG");
    expect(error.next).toContain('ai({ providers: [{ kind: "mistral" }] })');
  });

  it("refuses while NEXTLY_AI=off, before anything is read", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { hasPackage: false, env: { NEXTLY_AI: "off" } });
    const error = await refusalOf(
      runSetup({ provider: "openai", yes: true }, h.deps)
    );
    expect(error.code).toBe("AI_SETUP_TURNED_OFF");
    expect(h.adds).toEqual([]);
  });
});

describe("nextly ai setup's output", () => {
  /** Everything written to standard output and error while `work` runs. */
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

  /** Whether `text` holds the key or any 8 characters in a row of it. */
  function holdsKey(text: string): boolean {
    for (let at = 0; at + 8 <= FAKE_KEY.length; at += 1) {
      if (text.includes(FAKE_KEY.slice(at, at + 8))) return true;
    }
    return false;
  }

  it.each(["text", "json"] as const)(
    "carries no part of the key, in %s, through stdin, the prompt, and a refusal",
    async mode => {
      const runs: (() => Promise<{
        exitCode: number;
        result: AISetupReport | null;
        errors?: unknown[];
      }>)[] = [
        () =>
          runSetup(
            { keyStdin: true, yes: true },
            harness(scripted({}, false).asker, { stdin: FAKE_KEY }).deps
          ),
        () =>
          runSetup(
            {},
            harness(
              scripted({
                "Paste your openai key": FAKE_KEY,
                "Use these models?": true,
                "Monthly site budget": "",
              }).asker
            ).deps
          ),
        () =>
          runSetup({ key: FAKE_KEY }, harness(scripted({}, false).asker).deps),
      ];
      for (const [index, run] of runs.entries()) {
        rmSync(join(root, ".env"), { force: true });
        const { exitCode, text } = await written(() =>
          runAISetupCommand({
            mode,
            logger: createLogger({ noColor: true }),
            run,
          })
        );
        expect(holdsKey(text), `run ${index} in ${mode}`).toBe(false);
        expect(exitCode).toBe(index === 2 ? 2 : 0);
      }
    }
  );
});

describe("whether the project has the AI package", () => {
  /** A project listing the package, with its config at `path` naming it. */
  function project(path: string) {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ dependencies: { "@nextlyhq/plugin-ai": "0.0.1" } })
    );
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(
      join(root, path),
      'import { ai } from "@nextlyhq/plugin-ai";\nexport default { plugins: [ai({ providers: [{ kind: "openai" }] })] };\n'
    );
  }

  it.each([
    "nextly.config.ts",
    "src/nextly.config.ts",
    "config/nextly.config.ts",
  ])("finds the config where the loader looks: %s", path => {
    project(path);
    expect(projectHasPackage(root, undefined)).toBe(true);
  });

  it("reads the config given by --config, from the project's folder", () => {
    project("settings/site.config.ts");
    expect(projectHasPackage(root, "settings/site.config.ts")).toBe(true);
    expect(projectHasPackage(root, undefined)).toBe(false);
  });
});
