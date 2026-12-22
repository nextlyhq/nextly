/**
 * `nextly ai setup --site` and `nextly ai status --site`, over a stand-in saved site whose door
 * records every run:
 *
 * - only the site's stored AI settings change, each through the AI package's own operation:
 *   the roles' models, the site budget, and a saved key where the config allows one; no
 *   package and no env file, which it says are done in code and in the host;
 * - a key goes to the site only through the write-only key operation, read from standard input,
 *   never echoed, and never on a dry run;
 * - a site with no AI settings is refused naming what to do; a change held for approval ends 5;
 * - status reads the settings summary, or says the person may not see it.
 *
 * What separates a correct live setup from a plausible broken one: one that writes the local env
 * file or runs plugins add for a live site, saves a key where the config forbids it, sends a key
 * on a dry run, or runs Test my key there.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AISettingsSummary } from "../../../domains/ai/ai-contract";
import type { CommandContext } from "../../context";
import type { SiteRunAnswer } from "../../door-client/site-run";
import { CliError } from "../../errors";
import { setUpOnLiveSite, type SetupAsker } from "../ai-setup";
import { statusOnSite, type AILiveSite } from "../ai-status";

/** An obviously fake key, never a real provider's. */
const FAKE_KEY = "sk-FAKE-live-key-0000000000000QrSt";

function summary(over: Partial<AISettingsSummary> = {}): AISettingsSummary {
  return {
    providers: [
      {
        id: "openai",
        kind: "openai",
        key: "none",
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
      fast: null,
      writer: null,
      vision: null,
      embedding: null,
      image: null,
    },
    storedKeys: true,
    budgets: [],
    month: "2026-12",
    spentMicroUsd: 0,
    ...over,
  };
}

/** A saved site that offers `offered`, answering the summary and recording each run. */
function liveSite(
  settings: AISettingsSummary | Error,
  over: { offered?: string[]; held?: boolean } = {}
) {
  const runs: { operation: string; input: unknown; dryRun: boolean }[] = [];
  const site: AILiveSite = {
    name: "staging",
    host: "staging.example.com",
    line: "● STAGING staging.example.com · as Uma",
    offers: id =>
      (
        over.offered ?? [
          "ai.settings",
          "ai.roles.set",
          "ai.budgets.set",
          "ai.keys.save",
        ]
      ).includes(id),
    run: async (operation, input, dryRun): Promise<SiteRunAnswer> => {
      runs.push({ operation, input, dryRun });
      if (operation === "ai.settings") {
        if (settings instanceof Error) throw settings;
        return {
          operation,
          status: "done",
          exitCode: 0,
          result: settings,
        } as SiteRunAnswer;
      }
      if (over.held === true) {
        return {
          operation,
          status: "held",
          exitCode: 5,
          approval: {
            id: "r1",
            link: "https://staging.example.com/admin/approvals/r1",
            expiresAt: "2026-12-23T00:00:00Z",
            state: "waiting",
          },
        } as SiteRunAnswer;
      }
      return {
        operation,
        status: dryRun ? "planned" : "done",
        exitCode: 0,
        result: {},
      } as SiteRunAnswer;
    },
  };
  return { site, runs };
}

const nobody: SetupAsker = {
  canAsk: false,
  select: () => Promise.reject(new Error("asked")),
  confirm: () => Promise.reject(new Error("asked")),
  secret: () => Promise.reject(new Error("asked")),
  text: () => Promise.reject(new Error("asked")),
  say: () => {},
};

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nextly-ai-live-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("nextly ai setup --site", () => {
  it("changes only the site's stored AI settings, through its operations, and says the rest is code and host work", async () => {
    const { site, runs } = liveSite(summary());
    const outcome = await setUpOnLiveSite(
      { yes: true, budget: "20" },
      { asker: nobody, env: {}, readStdin: () => "", site }
    );
    expect(outcome.exitCode).toBe(0);
    expect(runs.filter(run => !run.dryRun)).toEqual([
      { operation: "ai.settings", input: {}, dryRun: false },
      {
        operation: "ai.roles.set",
        input: { role: "fast", provider: "openai", model: "gpt-fast" },
        dryRun: false,
      },
      { operation: "ai.budgets.set", input: { siteUsd: "20" }, dryRun: false },
    ]);
    expect(readdirSync(root)).toEqual([]);
    expect(outcome.result?.target).toBe("site");
    expect(outcome.result?.test).toBeNull();
    expect(outcome.result?.nextSteps.join("\n")).toContain(
      "Adding the AI plugin and setting provider keys are done in code and in your host"
    );
  });

  it("saves a key from standard input through the write-only key operation, never echoing it", async () => {
    const { site, runs } = liveSite(summary());
    const outcome = await setUpOnLiveSite(
      { yes: true, keyStdin: true },
      { asker: nobody, env: {}, readStdin: () => `${FAKE_KEY}\n`, site }
    );
    expect(runs.find(run => run.operation === "ai.keys.save")).toEqual({
      operation: "ai.keys.save",
      input: { provider: "openai", key: FAKE_KEY },
      dryRun: false,
    });
    expect(outcome.result?.key).toEqual({
      variable: "OPENAI_API_KEY",
      source: "stored",
      file: null,
      change: "saved",
    });
    expect(JSON.stringify(outcome)).not.toContain(FAKE_KEY.slice(-8));
  });

  it("sends no key when an answer is missing: --key-stdin without --yes, roles unmapped", async () => {
    const { site, runs } = liveSite(summary());
    const error = await setUpOnLiveSite(
      { keyStdin: true },
      { asker: nobody, env: {}, readStdin: () => FAKE_KEY, site }
    ).then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    expect((error as CliError).code).toBe("AI_SETUP_ANSWER_NEEDED");
    expect(runs.map(run => run.operation)).toEqual(["ai.settings"]);
  });

  it("saves no key where the site's config turns saved keys off", async () => {
    const { site, runs } = liveSite(summary({ storedKeys: false }));
    const outcome = await setUpOnLiveSite(
      { yes: true, keyStdin: true },
      { asker: nobody, env: {}, readStdin: () => FAKE_KEY, site }
    );
    expect(runs.map(run => run.operation)).not.toContain("ai.keys.save");
    expect(outcome.result?.key.source).toBe("none");
  });

  it("sends no key on a dry run, and plans each setting", async () => {
    const { site, runs } = liveSite(summary());
    await setUpOnLiveSite(
      { yes: true, dryRun: true, keyStdin: true, budget: "5" },
      {
        asker: nobody,
        env: {},
        readStdin: () => {
          throw new Error("standard input was read on a dry run");
        },
        site,
      }
    );
    expect(runs.map(run => run.operation)).toEqual([
      "ai.settings",
      "ai.roles.set",
      "ai.budgets.set",
    ]);
    expect(runs.slice(1).every(run => run.dryRun)).toBe(true);
  });

  it("sends no key on a dry run, even with one in NEXTLY_AI_KEY", async () => {
    const { site, runs } = liveSite(summary());
    const outcome = await setUpOnLiveSite(
      { yes: true, dryRun: true },
      {
        asker: nobody,
        env: { NEXTLY_AI_KEY: FAKE_KEY },
        readStdin: () => "",
        site,
      }
    );
    expect(runs.map(run => run.operation)).not.toContain("ai.keys.save");
    expect(JSON.stringify(outcome)).not.toContain(FAKE_KEY.slice(-8));
  });

  it("names the provider where the site's config names none, and stops with 2", async () => {
    const { site, runs } = liveSite(summary({ providers: [] }));
    const outcome = await setUpOnLiveSite(
      { yes: true, provider: "openai" },
      { asker: nobody, env: {}, readStdin: () => "", site }
    );
    expect(outcome.exitCode).toBe(2);
    expect(outcome.result?.target).toBe("site");
    expect(outcome.result?.addToConfig).toEqual([
      'ai({ providers: [{ kind: "openai" }] }),',
    ]);
    expect(runs.map(run => run.operation)).toEqual(["ai.settings"]);
  });

  it("refuses a site with no AI settings, naming what to do, and runs nothing", async () => {
    const { site, runs } = liveSite(summary(), { offered: [] });
    const error = await setUpOnLiveSite(
      { yes: true },
      { asker: nobody, env: {}, readStdin: () => "", site }
    ).then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe("AI_SETUP_SITE_HAS_NO_AI");
    expect(runs).toEqual([]);
  });

  it("ends 5 with the approval page's link where a change waits for a person's approval", async () => {
    const { site } = liveSite(summary(), { held: true });
    const outcome = await setUpOnLiveSite(
      { yes: true },
      { asker: nobody, env: {}, readStdin: () => "", site }
    );
    expect(outcome.exitCode).toBe(5);
    // Held for approval, so not set: reported as waiting.
    expect(
      outcome.result?.roles.find(role => role.role === "fast")?.change
    ).toBe("pending");
    expect(outcome.result?.nextSteps[0]).toContain(
      "https://staging.example.com/admin/approvals/r1"
    );
  });

  it("refuses a key given as an argument before the site is reached", async () => {
    const { site, runs } = liveSite(summary());
    await expect(
      setUpOnLiveSite(
        { key: FAKE_KEY },
        { asker: nobody, env: {}, readStdin: () => "", site }
      )
    ).rejects.toMatchObject({ code: "AI_SETUP_KEY_AS_ARGUMENT" });
    expect(runs).toEqual([]);
  });
});

describe("nextly ai status --site", () => {
  const context = { options: { cwd: "/home/you/app" } } as CommandContext;

  it("reads the site's settings summary through its door", async () => {
    const { site, runs } = liveSite(summary());
    const report = await statusOnSite("staging", context, async () => site);
    expect(runs).toEqual([
      { operation: "ai.settings", input: {}, dryRun: false },
    ]);
    expect(report).toMatchObject({
      target: "site",
      site: "staging.example.com",
      configured: true,
      settings: summary(),
    });
  });

  it("says the person may not see the settings, where the site refuses them", async () => {
    const refused = new CliError("ACTING_PERSON_NOT_PERMITTED", {
      what: "w",
      why: "y",
      next: "n",
    });
    const { site } = liveSite(refused);
    const report = await statusOnSite("staging", context, async () => site);
    expect(report).toMatchObject({
      settings: null,
      settingsLeftOut: "needs-permission",
    });
  });
});
