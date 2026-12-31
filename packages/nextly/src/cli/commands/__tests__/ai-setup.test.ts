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
import { NextlyError } from "../../../errors/nextly-error";
import { CliError } from "../../errors";
import type { RunOutcome } from "../../render/json-document";
import { createLogger } from "../../utils/logger";
import {
  afterAddEnvironment,
  installedProviderOf,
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

/** The kinds the stand-in AI plugin offers, in its own words. */
const KINDS: AISettingsSummary["kinds"] = [
  {
    kind: "openai",
    keyOnly: true,
    configLines: [
      'import { ai } from "@nextlyhq/plugin-ai";',
      'ai({ providers: [{ kind: "openai" }] }),',
    ],
  },
  {
    kind: "mistral",
    keyOnly: true,
    configLines: [
      'import { ai } from "@nextlyhq/plugin-ai";',
      'ai({ providers: [{ kind: "mistral" }] }),',
    ],
  },
  {
    kind: "azure",
    keyOnly: false,
    configLines: [
      'import { ai } from "@nextlyhq/plugin-ai";',
      'ai({ providers: [{ kind: "azure", resourceName: "<your-resource>" }] }),',
    ],
  },
];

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
    kinds: KINDS,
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
    // As core's status names it for one who lacks it: the plugin's own permission.
    ...(manage ? {} : { settingsPermission: "manage-ai-settings" }),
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
    /** Whether a plugin provides AI, as the site's capability registry says; one does unless said. */
    hasPackage?: boolean;
    /** Whether the project's change has no migration file yet. */
    migrationOwed?: boolean;
    /** Whether the AI package takes the provider as its install option; it does unless said. */
    takesProviderOption?: boolean;
    env?: Record<string, string | undefined>;
    stdin?: string;
    gitKeeps?: SetupDeps["gitKeeps"];
    manage?: boolean;
    /** A project with no database yet: starting the site fails. */
    noDatabase?: boolean;
    /** The run after the add is setup itself, as the real one is. */
    childRuns?: boolean;
    /** What the add's plan answers. */
    plan?: Record<string, unknown>;
  } = {}
) {
  const runs: { operation: string; input: unknown; dryRun: boolean }[] = [];
  const adds: string[] = [];
  let tests = 0;
  let sites = 0;
  const starts: string[] = [];
  let depth = 0;
  const childOptions: AISetupOptions = { yes: true };
  const env = over.env ?? {};
  /** One run of the add, recorded with its option, refused as the add refuses an option it doesn't take. */
  const addRun = (
    what: string,
    provider: string | undefined,
    result: unknown
  ) => {
    adds.push(
      provider === undefined ? what : `${what} ${provider} --option provider`
    );
    if (provider !== undefined && over.takesProviderOption === false) {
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
    aiPluginInstalled: async () => over.hasPackage !== false,
    planAdd: async provider =>
      addRun("plan", provider, over.plan ?? { planned: true }),
    applyAdd: async provider => addRun("apply", provider, {}),
    continueAfterAdd: async provider => {
      adds.push(provider === undefined ? "continue" : `continue ${provider}`);
      if (over.childRuns !== true) {
        return { exitCode: 0, report: null, problem: undefined };
      }
      // The run after the add, as the real one runs: setup again, marked,
      // over the same project. A run that adds again recurses.
      depth += 1;
      if (depth > 3) throw new Error("setup started copies of itself");
      const child = await runSetup(
        { ...childOptions, ...(provider === undefined ? {} : { provider }) },
        { ...deps, env: { ...env, NEXTLY_AI_SETUP_AFTER_ADD: "1" } }
      ).then(
        outcome => ({
          exitCode: outcome.exitCode,
          report: outcome.result,
          problem: undefined,
        }),
        (error: CliError) => ({
          exitCode: 2,
          report: null,
          problem: {
            code: error.code,
            message: error.what,
            cause: error.why,
            next: error.next,
          },
        })
      );
      return child;
    },
    onSite: async (planOnly, work) => {
      sites += 1;
      starts.push(planOnly ? "plan-only" : "full");
      if (over.noDatabase === true) {
        throw new Error("the site was started, and it has no database");
      }
      return work({
        person: "Uma",
        status: async () =>
          over.hasPackage === false
            ? {
                ...status(undefined, over.manage ?? true),
                configured: false,
                reason: "no-ai-package",
              }
            : status(over.settings ?? summary(), over.manage ?? true),
        run: async (operation, input, dryRun): Promise<OperationRunOutcome> => {
          runs.push({ operation, input, dryRun });
          // As the AI plugin's budget operation reads an amount: under a
          // hundred million dollars, to the micro-dollar.
          // As its role operation's plan refuses a model the role can't use.
          if ((input as { model?: string }).model === "not-for-this-role") {
            return {
              status: "invalid",
              exitCode: 1,
              result: null,
              error: NextlyError.invalidInput({
                message: "This model can't serve the role.",
              }),
            } as OperationRunOutcome;
          }
          const usd = (input as { siteUsd?: string }).siteUsd;
          if (usd !== undefined && !/^\d{1,8}(\.\d{1,6})?$/.test(usd)) {
            return {
              status: "invalid",
              exitCode: 1,
              result: null,
              error: NextlyError.invalidInput({
                message: "siteUsd: a dollar amount, 0 or more",
              }),
            } as OperationRunOutcome;
          }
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
      });
    },
    gitKeeps: over.gitKeeps ?? (() => null),
    envFiles: () => [],
    envMode: () => undefined,
    migrationOwed: async () => over.migrationOwed === true,
  };
  return {
    deps,
    runs,
    adds,
    tests: () => tests,
    sites: () => sites,
    starts,
    env,
  };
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
    expect(h.runs.filter(run => !run.dryRun)).toEqual([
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

  it("adds the AI plugin first where the site's capability registry says none provides AI: the add's plan approved, then the rest in its own process", async () => {
    const { asker, asked } = scripted({
      "Add the AI plugin as planned?": true,
    });
    const h = harness(asker, { hasPackage: false });
    await runSetup({}, h.deps);
    expect(asked).toEqual(["confirm: Add the AI plugin as planned?"]);
    expect(h.adds).toEqual(["plan", "apply", "continue"]);
  });

  it("adds the AI plugin on a project with no database, starting no site, and says what comes next", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { hasPackage: false, noDatabase: true });
    const outcome = await runSetup({ yes: true, dryRun: true }, h.deps);
    expect(h.sites()).toBe(0);
    expect(h.adds).toEqual(["plan"]);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.result?.nextSteps.join("\n")).toContain(
      "names the provider"
    );
  });

  it("never adds again from the run after the add: a plugin it still can't find stops it, plainly", async () => {
    const { asker } = scripted({}, false);
    // An AI plugin whose manifest declares no `provides`: never found.
    const h = harness(asker, { hasPackage: false, childRuns: true });
    const outcome = await runSetup({ provider: "openai", yes: true }, h.deps);
    expect(h.adds).toEqual([
      "plan openai --option provider",
      "apply openai --option provider",
      "continue openai",
    ]);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.errors?.[0]).toMatchObject({
      code: "AI_SETUP_SITE_HAS_NO_AI",
    });
  });

  it("stops before applying where the plugin is already in the config, since the add would change nothing", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, {
      hasPackage: false,
      plan: { alreadyAdded: { version: "1.0.0" } },
    });
    const error = await refusalOf(
      runSetup({ provider: "openai", yes: true }, h.deps)
    );
    expect(error.code).toBe("AI_SETUP_SITE_HAS_NO_AI");
    expect(error.what).toContain("stopped rather than add it again");
    expect(h.adds).toEqual(["plan openai --option provider"]);
  });

  it("stops before anything changes without --provider where nothing can be asked after the add", async () => {
    const h = harness(scripted({}, false).asker, { hasPackage: false });
    const error = await refusalOf(runSetup({ yes: true }, h.deps));
    expect(error.code).toBe("AI_SETUP_ANSWER_NEEDED");
    expect(error.next).toContain("--provider");
    expect(h.adds).toEqual([]);
  });

  it("gives --provider to the add as its install option where the plugin takes it", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { hasPackage: false });
    await runSetup({ provider: "openai", yes: true }, h.deps);
    expect(h.adds).toEqual([
      "plan openai --option provider",
      "apply openai --option provider",
      "continue openai",
    ]);
  });

  it("adds a plugin that takes no provider option without it, and goes on in its own process", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { hasPackage: false, takesProviderOption: false });
    await runSetup({ provider: "openai", yes: true }, h.deps);
    expect(h.adds).toEqual([
      "plan openai --option provider",
      "plan",
      "apply",
      "continue openai",
    ]);
  });

  it("plans without the option on a dry run where the plugin takes none, and stops", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { hasPackage: false, takesProviderOption: false });
    const outcome = await runSetup(
      { provider: "mistral", dryRun: true },
      h.deps
    );
    expect(h.adds).toEqual(["plan mistral --option provider", "plan"]);
    expect(outcome.exitCode).toBe(0);
  });

  it("names the migration to create before a build where one is owed, and only then", async () => {
    const steps = async (migrationOwed: boolean, dryRun = false) => {
      const h = harness(scripted({}, false).asker, { migrationOwed });
      const { result } = await runSetup({ yes: true, dryRun }, h.deps);
      return (result?.nextSteps ?? []).filter(step =>
        step.includes("`nextly migrate:create`")
      ).length;
    };
    expect(await steps(true)).toBe(1);
    expect(await steps(false)).toBe(0);
    // A dry run changed nothing, so nothing is owed for it.
    expect(await steps(true, true)).toBe(0);
  });

  it("names the provider where the config names none, in the plugin's own lines, and stops with 2", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { settings: summary({ providers: [] }) });
    const outcome = await runSetup({ provider: "openai", yes: true }, h.deps);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.result?.addToConfig).toEqual(KINDS[0]?.configLines);
    expect(outcome.result?.nextSteps.join("\n")).toContain("nextly.config.ts");
    expect(h.runs).toEqual([]);
  });

  it("asks which provider to name, among the kinds the plugin offers", async () => {
    const { asker, asked } = scripted({ "Which AI provider?": "azure" });
    const h = harness(asker, { settings: summary({ providers: [] }) });
    const outcome = await runSetup({}, h.deps);
    expect(asked).toEqual([
      "select [openai, mistral, azure]: Which AI provider?",
    ]);
    expect(outcome.result?.addToConfig).toEqual(KINDS[2]?.configLines);
    expect(outcome.result?.nextSteps.join("\n")).toContain(
      "Fill in its address or account"
    );
  });

  it("stops at a declined plan, changing nothing", async () => {
    const { asker } = scripted({
      "Add the AI plugin as planned?": false,
    });
    const h = harness(asker, { hasPackage: false });
    const outcome = await runSetup({}, h.deps);
    expect(outcome.exitCode).toBe(0);
    expect(h.adds).toEqual(["plan"]);
    expect(files()).toEqual({});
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
    expect(h.runs.filter(run => !run.dryRun).map(run => run.input)).toEqual([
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

  it("stops without a provider to name, naming --provider and the kinds the plugin offers", async () => {
    const h = harness(nobody(), { settings: summary({ providers: [] }) });
    const error = await refusalOf(runSetup({ yes: true }, h.deps));
    expect(error.code).toBe("AI_SETUP_ANSWER_NEEDED");
    expect(error.next).toContain("--provider <openai|mistral|azure>");
    expect(h.runs).toEqual([]);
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

  it.each(["100000000", "000000020"])(
    "refuses --budget %s as the AI plugin's budget does, before any key is written or setting saved",
    async budget => {
      writeFileSync(join(root, ".env"), "A=1\n");
      const h = harness(nobody(), { stdin: FAKE_KEY });
      await expect(
        runSetup({ keyStdin: true, yes: true, budget }, h.deps)
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      expect(files()).toEqual({ ".env": "A=1\n" });
      expect(h.runs.filter(run => !run.dryRun)).toEqual([]);
    }
  );

  it("refuses a --role model the role can't use, as the AI plugin's plan does, before any key is written or role saved", async () => {
    writeFileSync(join(root, ".env"), "A=1\n");
    const h = harness(nobody(), { stdin: FAKE_KEY });
    await expect(
      runSetup(
        { keyStdin: true, yes: true, role: ["embedding=not-for-this-role"] },
        h.deps
      )
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(files()).toEqual({ ".env": "A=1\n" });
    expect(h.runs.filter(run => !run.dryRun)).toEqual([]);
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
    expect(h.runs.filter(run => !run.dryRun)).toEqual([]);
  });

  it("tells how to stop git tracking a tracked env file, which ignoring alone doesn't", async () => {
    const h = harness(nobody(), { stdin: FAKE_KEY, gitKeeps: () => "tracked" });
    const error = await refusalOf(
      runSetup({ keyStdin: true, yes: true }, h.deps)
    );
    expect(error.code).toBe("AI_SETUP_ENV_FILE_UNSAFE");
    expect(error.next).toContain("git rm --cached .env");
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

  it("checks the person on a start that changes nothing, and never starts the site in full for one refused", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { manage: false });
    await refusalOf(runSetup({ yes: true }, h.deps));
    // A full start syncs code-first changes and follows workflows up: a
    // refused run must not reach one.
    expect(h.starts).toEqual(["plan-only"]);
  });

  it("starts the site in full only for the writes, once every check and plan passed", async () => {
    const h = harness(scripted({}, false).asker, {
      env: { OPENAI_API_KEY: FAKE_KEY },
    });
    await runSetup({ yes: true, test: false }, h.deps);
    expect(h.starts).toEqual(["plan-only", "full"]);
    expect(
      h.runs.map(run => `${run.dryRun ? "plan" : "run"} ${run.operation}`)
    ).toEqual([
      "plan ai.roles.set",
      "plan ai.roles.set",
      "run ai.roles.set",
      "run ai.roles.set",
    ]);
  });

  it("refuses a person who may not manage AI's settings, naming it", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { manage: false });
    const error = await refusalOf(runSetup({ yes: true }, h.deps));
    expect(error.code).toBe("ACTING_PERSON_NOT_PERMITTED");
    expect(error.what).toContain("manage-ai-settings");
  });

  it("takes --provider as a provider's own ID before a kind", async () => {
    const { asker } = scripted({}, false);
    const openai = (id: string, variable: string) => ({
      id,
      kind: "openai",
      key: "environment" as const,
      variable,
      proposed: { fast: "gpt-fast" },
    });
    const h = harness(asker, {
      settings: summary({
        providers: [
          openai("primary", "PRIMARY_OPENAI_KEY"),
          openai("openai", "SECONDARY_OPENAI_KEY"),
        ],
      }),
    });
    const outcome = await runSetup(
      { yes: true, provider: "openai", test: false },
      h.deps
    );
    expect(outcome.result?.provider).toEqual({ id: "openai", kind: "openai" });
    expect(h.runs[0]?.input).toMatchObject({ provider: "openai" });
  });

  it("refuses a kind more than one provider is of, naming their IDs", async () => {
    const { asker } = scripted({}, false);
    const openai = (id: string) => ({
      id,
      kind: "openai",
      key: "environment" as const,
      variable: "OPENAI_API_KEY",
      proposed: {},
    });
    const h = harness(asker, {
      settings: summary({ providers: [openai("primary"), openai("backup")] }),
    });
    const error = await refusalOf(
      runSetup({ yes: true, provider: "openai" }, h.deps)
    );
    expect(error.code).toBe("AI_SETUP_ANSWER_NEEDED");
    expect(error.next).toContain("primary, backup");
    expect(h.runs).toEqual([]);
  });

  it("refuses a provider the config doesn't name, in the plugin's own lines for it", async () => {
    const { asker } = scripted({}, false);
    const h = harness(asker, { env: { OPENAI_API_KEY: FAKE_KEY } });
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
      const runs: (() => Promise<RunOutcome<AISetupReport>>)[] = [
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

describe("finding the installed plugin that provides AI, from the packages alone", () => {
  /** A project depending on `name`, installed with `declaration` under `nextly`. */
  function installed(name: string, declaration: Record<string, unknown>) {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ dependencies: { [name]: "1.0.0" } })
    );
    const dir = join(root, "node_modules", ...name.split("/"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name, version: "1.0.0", nextly: declaration })
    );
  }

  const DECLARED = {
    format: 1,
    core: ">=0.0.1",
    databases: ["sqlite"],
    plugin: { export: "ai", call: true },
  };

  it("finds a dependency whose manifest says it provides ai, whatever it is called", async () => {
    installed("@acme/any-ai", { ...DECLARED, provides: ["ai"] });
    expect(await installedProviderOf(root, "ai")).toBe(true);
  });

  it("finds none where no installed manifest says so", async () => {
    installed("@acme/plugin-ai", DECLARED);
    expect(await installedProviderOf(root, "ai")).toBe(false);
  });
});

describe("the run after an add", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("stays on this machine though the project's env file named a saved site", async () => {
    const { Command } = await import("commander");
    const { runTargetOf } = await import("../../door-client/target");
    // This run read NEXTLY_SITE=live from the project's .env; the run after
    // the add is started with this process's environment and its own.
    vi.stubEnv("NEXTLY_SITE", "live");
    const child = { ...process.env, ...afterAddEnvironment() };
    vi.stubEnv("NEXTLY_SITE", child.NEXTLY_SITE ?? "");
    expect(runTargetOf(new Command("setup"))).toEqual({ kind: "local" });
  });
});
