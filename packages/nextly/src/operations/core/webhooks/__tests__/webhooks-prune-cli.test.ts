/**
 * `nextly webhooks prune` and its old name `nextly webhooks:prune`, run through the real program
 * and its runner, with the database, the configuration and the pass itself stood in for.
 *
 * Held here:
 * - the old name runs the new command: the same document under `--json`, one line on standard
 *   error naming the new form and the release that may remove the old one, nothing else on
 *   standard output; and it is listed in `nextly commands --json` as an old name of the operation;
 * - the codes it ends with: 0 for a pass and for retention switched off (with no database named
 *   or opened); 1 for bad input, no database settings and a consent that does not cover the
 *   deletion; 2 for a person without `update-webhooks` and for a consent the gate refused;
 * - it runs wherever its database settings reach: a live database, in a deploy pipeline or not,
 *   as no one, where any other command on the site's data is refused (the control);
 * - it starts nothing of the site: no plugin start, no schema sync, where another command on the
 *   site's data starts it (the control);
 * - a database stamped production asks no leave of it, and its command offers none;
 * - `--accept-data-loss` alone, or naming tables, is the consent as it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { localOwnerMayNotDeleteData } from "../../../../cli/errors/areas/local-owner";
import type { CliError } from "../../../../cli/errors/cli-error";
import type { GateAnswer } from "../../../../cli/local-owner/setup-only";
import type { JsonDocument } from "../../../../cli/render/json-document";
import { _resetEnvCache } from "../../../../shared/lib/env";
import { runProgram } from "../../__tests__/run-program";

const state = vi.hoisted(() => ({
  policy: {
    eventsMaxAgeMs: 30 * 86_400_000,
    auditEventsMaxAgeMs: 90 * 86_400_000,
    deliveriesMaxAgeMs: 7 * 86_400_000,
    batchSize: 500,
    maxBatchesPerRun: 1,
    intervalMs: 3_600_000,
  } as unknown,
  opened: [] as string[],
  gate: { kind: "not-held" } as GateAnswer,
  holds: true,
  consentRefused: undefined as CliError | undefined,
  booted: 0,
  deploy: false,
  stamp: null as string | null,
  passes: [] as { dryRun?: boolean }[],
}));

/** The database a run opens: reads answer nothing, and it closes. */
const DATABASE = vi.hoisted(() => ({
  select: () => Promise.resolve([]),
  delete: () => Promise.resolve(0),
  getCapabilities: () => ({ dialect: "sqlite" }),
  disconnect: () => Promise.resolve(),
}));

vi.mock("../../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/utils/config-loader")
  >()),
  loadConfig: () =>
    Promise.resolve({
      config: { webhookRetention: state.policy },
      projectRoot: process.cwd(),
      dependencies: [],
    }),
}));

vi.mock("../../../../cli/utils/adapter", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../../cli/utils/adapter")>()),
  createCliAdapter: () => {
    state.opened.push("write");
    return Promise.resolve(DATABASE);
  },
  openDryRunAdapter: () => {
    state.opened.push("read-only");
    return Promise.resolve(DATABASE);
  },
}));

// The gate's answer: who the run acts as, or that it holds no one to this database.
vi.mock("../../../../cli/local-owner/setup-only", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/local-owner/setup-only")
  >()),
  runGateAnswer: () => state.gate,
  runConsentRefusal: () => state.consentRefused,
}));

vi.mock("../../../run/local-door", () => ({
  localCaller: () => ({
    kind: "person",
    person: { id: "ed", name: "Ed" },
    holds: (permission: string) =>
      Promise.resolve(state.holds && permission === "update-webhooks"),
    isSuperAdmin: () => Promise.resolve(false),
  }),
}));

vi.mock(
  "../../../../domains/environments/this-database",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../../../domains/environments/this-database")
    >()),
    readThisDatabaseEnvironment: () =>
      Promise.resolve({
        environment: state.stamp,
        held: false,
        stampUnreadable: false,
      }),
  })
);

vi.mock("../../../../cli/utils/registry-resolver", () => ({
  installRegistryResolver: () => {},
}));

vi.mock("../../../../domains/webhooks/prune", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../domains/webhooks/prune")
  >()),
  pruneWebhookData: (
    _deps: unknown,
    _policy: unknown,
    options: { dryRun?: boolean }
  ) => {
    state.passes.push(options);
    return Promise.resolve({
      events: { webhook: 2, audit: 1 },
      deliveries: 4,
      batches: 1,
      truncated: false,
    });
  },
}));

// The pass's system row is held in `webhooks-prune.test.ts`; here it goes unrecorded.
vi.mock("../../../../domains/audit/system-run", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../domains/audit/system-run")
  >()),
  systemRunTargetFor: () => undefined,
}));

// Starting the site: counted, and stopped there, so a run that starts it is seen.
vi.mock("../../../../cli/commands/plugin-hook-boot", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/commands/plugin-hook-boot")
  >()),
  withBootedPlugins: () => {
    state.booted += 1;
    return Promise.reject(new Error("the site was started"));
  },
}));

vi.mock("@nextlyhq/telemetry/ci", () => ({
  detectIsCi: () => state.deploy,
}));

vi.mock("@nextlyhq/telemetry", () => ({
  init: async () => {},
  capture: () => {},
  shutdown: async () => {},
  classifyError: () => "other",
  detectAgent: () => ({ run_by: "person" }),
}));

const LOCAL_DATABASE = "file:./data/nextly.db";
const LIVE_DATABASE = "postgres://shop:hunter2@db.example.com:5432/shop";

const NOTICE =
  '"nextly webhooks:prune" is now "nextly webhooks prune". The old name may stop working from 0.0.2-beta.0.\n';

beforeEach(() => {
  state.opened = [];
  state.gate = { kind: "not-held" };
  state.holds = true;
  state.consentRefused = undefined;
  state.booted = 0;
  state.deploy = false;
  state.stamp = null;
  state.passes = [];
  state.policy = {
    eventsMaxAgeMs: 30 * 86_400_000,
    auditEventsMaxAgeMs: 90 * 86_400_000,
    deliveriesMaxAgeMs: 7 * 86_400_000,
    batchSize: 500,
    maxBatchesPerRun: 1,
    intervalMs: 3_600_000,
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
});

/** `nextly <args>` against `database`, or with no database setting where it is null. */
async function nextly(
  args: string[],
  database: string | null = LOCAL_DATABASE
) {
  vi.stubEnv("DATABASE_URL", database ?? undefined);
  vi.stubEnv(
    "DB_DIALECT",
    database === null
      ? undefined
      : database.startsWith("file:")
        ? "sqlite"
        : "postgresql"
  );
  vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", undefined);
  _resetEnvCache();
  const ran = await runProgram(args);
  return ran;
}

/** The one document a `--json` run wrote: all of standard output parses as it. */
function documentOf(stdout: string): JsonDocument<unknown> {
  return JSON.parse(stdout) as JsonDocument<unknown>;
}

const PERSON_ED: GateAnswer = {
  kind: "person",
  person: {
    kind: "person",
    userId: "ed",
    email: "ed@example.test",
    name: "Ed",
    role: "Editor",
    chosen: true,
  },
} as GateAnswer;

describe("the old name, webhooks:prune", () => {
  it("runs the new command: the same document, one notice on standard error, nothing more on standard output", async () => {
    const renamed = await nextly([
      "webhooks:prune",
      "--accept-data-loss",
      "--json",
    ]);
    const current = await nextly([
      "webhooks",
      "prune",
      "--accept-data-loss",
      "--json",
    ]);

    expect(renamed.code, renamed.stderr).toBe(0);
    const document = documentOf(renamed.stdout);
    expect(document).toMatchObject({
      schema: "nextly.webhooks.prune/1",
      command: "webhooks prune",
      operation: "webhooks.prune",
      ok: true,
      exitCode: 0,
      result: {
        retention: "on",
        removed: { events: { webhook: 2, audit: 1 }, deliveries: 4 },
      },
    });
    // The same pass: its counts match, its cut-offs only by the moment each run began.
    const removed = (doc: JsonDocument<unknown>) =>
      (doc.result as { removed: unknown }).removed;
    expect(removed(document)).toEqual(removed(documentOf(current.stdout)));
    expect(renamed.stderr.split(NOTICE)).toHaveLength(2);
    expect(current.stderr).not.toContain("is now");
  });

  it("is listed in `nextly commands --json` as an old name of webhooks.prune, with the release that may remove it", async () => {
    const { code, stdout } = await nextly(["commands", "--json"], null);
    expect(code).toBe(0);
    const listed = documentOf(stdout).result as {
      commands: { id?: string; aliases?: unknown }[];
    };
    expect(
      listed.commands.find(entry => entry.id === "webhooks.prune")?.aliases
    ).toEqual([
      {
        command: ["webhooks:prune"],
        addedIn: "0.0.2-alpha.106",
        removableFrom: "0.0.2-beta.0",
      },
    ]);
  });
});

describe("the codes webhooks prune ends with", () => {
  it("0: a pass, removing what retention allows", async () => {
    const { code, stdout } = await nextly([
      "webhooks",
      "prune",
      "--accept-data-loss",
    ]);
    expect(code).toBe(0);
    expect(stdout).toContain(
      "Removed 2 webhook event(s), 1 audit event(s), and 4 terminal delivery row(s) across 1 batch(es)."
    );
    expect(state.passes.map(pass => pass.dryRun)).toEqual([true, false]);
  });

  it("0: retention switched off, with no database setting, naming and opening none", async () => {
    state.policy = null;
    const { code, stdout } = await nextly(["webhooks", "prune"], null);
    expect(code).toBe(0);
    expect(stdout).toContain(
      "Webhook retention is disabled (webhooks.retention = false)."
    );
    expect(state.opened).toEqual([]);
  });

  it("1: no database setting while retention is on, removing nothing", async () => {
    const { code } = await nextly(["webhooks", "prune", "--json"], null);
    expect(code).toBe(1);
    expect(state.passes).toEqual([]);
  });

  it("1: input it does not take, before anything is read", async () => {
    const { code, stdout } = await nextly([
      "webhooks",
      "prune",
      "--data",
      '{"olderThan":"1d"}',
      "--json",
    ]);
    expect(code).toBe(1);
    expect(documentOf(stdout).ok).toBe(false);
    expect(state.opened).toEqual([]);
  });

  it("1: a consent naming one of its two tables, removing nothing", async () => {
    const { code, stdout } = await nextly([
      "webhooks",
      "prune",
      "--accept-data-loss=nextly_events",
      "--json",
    ]);
    expect(code).toBe(1);
    expect(documentOf(stdout).errors[0]?.code).toBe(
      "DATA_LOSS_CONSENT_NOT_COVERED"
    );
    expect(state.passes.map(pass => pass.dryRun)).toEqual([true]);
  });

  it("2: a person on this machine without update-webhooks, removing nothing", async () => {
    state.gate = PERSON_ED;
    state.holds = false;
    const { code, stdout } = await nextly(["webhooks", "prune", "--json"]);
    expect(code).toBe(2);
    expect(documentOf(stdout).errors[0]?.code).toBe(
      "ACTING_PERSON_NOT_PERMITTED"
    );
    expect(state.passes).toEqual([]);
  });

  it("0: the same person once they hold it, acting as them (control)", async () => {
    state.gate = PERSON_ED;
    const { code, stdout } = await nextly([
      "webhooks",
      "prune",
      "--accept-data-loss",
      "--json",
    ]);
    expect(code).toBe(0);
    expect(documentOf(stdout).actor).toEqual({ person: "Ed" });
  });

  it("2: a consent the gate refused this person", async () => {
    state.gate = PERSON_ED;
    state.consentRefused = localOwnerMayNotDeleteData("Ed", "webhooks prune");
    const { code, stdout } = await nextly([
      "webhooks",
      "prune",
      "--accept-data-loss",
      "--json",
    ]);
    expect(code).toBe(2);
    expect(documentOf(stdout).errors[0]?.code).toBe(state.consentRefused.code);
  });
});

describe("where webhooks prune runs", () => {
  it.each([
    ["outside a deploy pipeline", false],
    ["in a deploy pipeline", true],
  ])(
    "runs on a live database %s, as no one, its database named and never its password",
    async (_case, deploy) => {
      state.deploy = deploy;
      const { code, stdout } = await nextly(
        ["webhooks", "prune", "--accept-data-loss", "--json"],
        LIVE_DATABASE
      );
      expect(code).toBe(0);
      const document = documentOf(stdout);
      expect(document).toMatchObject({
        ok: true,
        target: { door: "local" },
        actor: { person: null },
      });
      expect(stdout).not.toContain("hunter2");
      expect(state.passes.map(pass => pass.dryRun)).toEqual([true, false]);
    }
  );

  it("while another command on the site's data is refused there (control)", async () => {
    const { code, stdout } = await nextly(
      ["jobs", "list", "--json"],
      LIVE_DATABASE
    );
    expect(code).toBe(2);
    expect(documentOf(stdout).errors[0]?.code).toBe(
      "OPERATION_LIVE_DATABASE_REFUSED"
    );
  });

  it("starts nothing of the site: no plugin start, no schema sync", async () => {
    const { code } = await nextly(["webhooks", "prune", "--accept-data-loss"]);
    expect(code).toBe(0);
    expect(state.booted).toBe(0);
  });

  it("where another command on the site's data starts it (control)", async () => {
    state.gate = PERSON_ED;
    await nextly(["jobs", "list", "--json"]);
    expect(state.booted).toBe(1);
  });

  it("opens the database read-only for a dry run, which removes nothing and asks no consent", async () => {
    const { code, stdout } = await nextly([
      "webhooks",
      "prune",
      "--dry-run",
      "--json",
    ]);
    expect(code).toBe(0);
    expect(state.opened).toEqual(["read-only"]);
    expect(state.passes.map(pass => pass.dryRun)).toEqual([true]);
    expect(documentOf(stdout).plan?.steps[0]).toBe(
      "Would remove 2 webhook event(s), 1 audit event(s), and 4 terminal delivery row(s) across 1 batch(es)."
    );
  });

  it("runs on a database stamped production without the leave, and offers none", async () => {
    state.stamp = "production";
    const ran = await nextly(["webhooks", "prune", "--accept-data-loss"]);
    expect(ran.code, ran.stderr).toBe(0);
    const offered = await nextly([
      "webhooks",
      "prune",
      "--production-database",
    ]);
    expect(offered.code).toBe(1);
    expect(offered.stderr).toContain("unknown option");
  });
});
