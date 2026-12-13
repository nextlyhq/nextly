/**
 * `nextly webhooks prune` through the real program and the run path, and its old name
 * `nextly webhooks:prune`: the counts a person reads, the one document under `--json`, each exit
 * code it ends with, the consent flag taken alone or with the tables it covers, and the old name
 * running the new command with one notice on standard error, hidden from help.
 *
 * What the run reaches beyond the run path is stood in for: the configuration, the database, the
 * site's start, the person the command line acts as, and the pass itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createProgram } from "../../../../cli/program";
import { runProgram } from "../../__tests__/run-program";

const held = vi.hoisted(() => ({ permissions: new Set<string>() }));
const stand = vi.hoisted(() => ({ disconnect: async () => {} }));

vi.mock("../../../../cli/utils/config-loader", () => ({
  loadConfig: async () => ({
    config: {},
    appConfig: {},
    pluginConsent: {},
    projectRoot: process.cwd(),
  }),
}));
vi.mock("../../../../cli/utils/adapter", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../../cli/utils/adapter")>()),
  createCliAdapter: async () => stand,
  openDryRunAdapter: async () => stand,
}));
vi.mock("../../../../cli/commands/plugin-hook-boot", () => ({
  withBootedPlugins: async (
    _inputs: unknown,
    _cause: unknown,
    work: (contextOf: () => undefined) => Promise<unknown>
  ) => ({ value: await work(() => undefined), handlersFinished: true }),
}));
vi.mock("../../../run/local-door", () => ({
  localCaller: () => ({
    kind: "person",
    person: { id: "u-1", name: "Sara" },
    holds: async (permission: string) => held.permissions.has(permission),
    isSuperAdmin: async () => false,
  }),
}));
vi.mock("../../../run/local-site", () => ({
  LOCAL_SITE: { forAccess: () => ({ nextly: {} }) },
}));
vi.mock("../../../run/activity", () => ({
  SITE_ACTIVITY_LOG: { record: async () => {} },
}));
vi.mock("../../site-database", () => ({
  siteDatabase: () => stand,
  siteConfig: () => ({ webhookRetention: { maxBatchesPerRun: 1 } }),
}));
// Every run here is a person's at a terminal: no agent hint on standard error.
vi.mock("@nextlyhq/telemetry", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/telemetry")>()),
  detectAgent: () => ({ run_by: "person" }),
}));

const prunePass = vi.hoisted(() =>
  vi.fn(async () => ({
    events: { webhook: 2, audit: 1 },
    deliveries: 3,
    batches: 1,
    truncated: false,
  }))
);
vi.mock("../../../../domains/webhooks/prune", () => ({
  pruneWebhookData: prunePass,
}));

beforeEach(() => {
  held.permissions = new Set(["update-webhooks"]);
  prunePass.mockClear();
  vi.stubEnv("DATABASE_URL", "file:./webhooks-cli.db");
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** The lines of `text`, blank ones left out. */
const lines = (text: string) => text.split("\n").filter(line => line !== "");

/** The options each pass was given: whether it was a dry one. */
const passes = () =>
  prunePass.mock.calls.map(
    call => (call as unknown as [unknown, unknown, { dryRun: boolean }])[2]
  );

describe("nextly webhooks prune", () => {
  it("prunes with the consent flag given alone, saying what it removed: exit 0", async () => {
    const run = await runProgram(["webhooks", "prune", "--accept-data-loss"]);
    expect(run.code, run.stderr).toBe(0);
    // Its plan's dry pass, then the pass that deletes.
    expect(passes()).toEqual([{ dryRun: true }, { dryRun: false }]);
    // What the consent covers, as before, then what the pass removed.
    expect(lines(run.stdout)).toEqual([
      "ℹ Deleting 2 items, with consent:",
      "ℹ   - rows of nextly_events",
      "ℹ   - rows of nextly_webhook_deliveries",
      "Removed 2 webhook event(s), 1 audit event(s), and 3 terminal delivery row(s) across 1 batch(es).",
    ]);
  });

  it("writes one parseable document under --json", async () => {
    const run = await runProgram([
      "webhooks",
      "prune",
      "--accept-data-loss",
      "--json",
    ]);
    expect(run.code).toBe(0);
    expect(lines(run.stdout)).toHaveLength(1);
    expect(JSON.parse(run.stdout)).toMatchObject({
      schema: "nextly.webhooks.prune/1",
      ok: true,
      result: { retention: "on", deliveries: 3 },
    });
  });

  it("a dry run deletes nothing", async () => {
    const run = await runProgram(["webhooks", "prune", "--dry-run"]);
    expect(run.code).toBe(0);
    expect(passes()).toEqual([{ dryRun: true }]);
    expect(run.stdout).toContain("Dry run: nothing was changed.");
  });

  it("refuses a consent naming one table of the two, deleting nothing, as could not run: exit 1", async () => {
    const run = await runProgram([
      "webhooks",
      "prune",
      "--accept-data-loss",
      "nextly_events",
      "--json",
    ]);
    expect(run.code).toBe(1);
    expect(passes()).toEqual([{ dryRun: true }]);
    expect(JSON.parse(run.stdout)).toMatchObject({
      errors: [{ code: "DATA_LOSS_CONSENT_NOT_COVERED" }],
    });
  });

  it("refuses a person without update-webhooks, naming it: exit 2", async () => {
    held.permissions = new Set();
    const run = await runProgram(["webhooks", "prune", "--json"]);
    expect(run.code).toBe(2);
    expect(prunePass).not.toHaveBeenCalled();
    expect(run.stdout).toContain("update-webhooks");
  });
});

describe("nextly webhooks:prune, the old name", () => {
  it("runs webhooks prune with the same flags, with one notice on standard error", async () => {
    const run = await runProgram([
      "webhooks:prune",
      "--accept-data-loss",
      "--json",
    ]);
    expect(run.code).toBe(0);
    expect(lines(run.stdout)).toHaveLength(1);
    expect(JSON.parse(run.stdout)).toMatchObject({
      command: "webhooks prune",
      operation: "webhooks.prune",
    });
    expect(lines(run.stderr).filter(line => line.includes("is now"))).toEqual([
      '"nextly webhooks:prune" is now "nextly webhooks prune". The old name may stop working from 0.0.2-beta.0.',
    ]);
  });

  it("is hidden from help", () => {
    const help = createProgram().helpInformation();
    expect(help).toContain("webhooks");
    expect(help).not.toContain("webhooks:prune");
  });
});
