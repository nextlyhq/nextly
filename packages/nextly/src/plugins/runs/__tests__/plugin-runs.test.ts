/**
 * `ctx.services.runs`'s ownership rule, over a fake record: a plugin starts,
 * reads and steers runs of its own kinds, and runs of anyone else's read as
 * not there.
 *
 * What separates a correct service from a plausible broken one: a run of
 * another plugin's or core's kind answered, steered, or driven (or refused
 * as forbidden, which tells the plugin it exists); a check made after the
 * steer rather than before it; and a pass driven for longer than the jobs
 * route's own budget.
 */
import { describe, expect, it, vi } from "vitest";

import { createTestDb } from "../../../__tests__/fixtures/db";
import { madeByAuthentication } from "../../../auth/authenticated-caller";
import { apiKeyScopeFrom } from "../../../auth/authenticated-scope";
import { buildUserContext } from "../../../auth/user-context";
import {
  DataRuns,
  type DataRunView,
} from "../../../domains/data/runs/data-runs";
import { NO_HELD_EFFECTS } from "../../../domains/data/runs/run-held-effects";
import {
  defineRunKind,
  RunKindRegistry,
} from "../../../domains/data/runs/run-kinds";
import { NextlyError } from "../../../errors/nextly-error";
import {
  PLUGIN_RUN_DRIVE_NOW_MAX_MS,
  pluginRunsService,
  type PluginRunsHost,
} from "../plugin-runs";

/** The installation's kinds: one of each plugin's, and one of core's. */
function kinds(): RunKindRegistry {
  const registry = new RunKindRegistry();
  const kind = (name: string) =>
    defineRunKind({
      kind: name,
      start: async () => ({ position: {}, stage: "s", counts: {} }),
      step: async () => ({ position: {}, stage: "s", counts: {} }),
    });
  registry.register(kind("approvals.run"));
  registry.register(kind("acme-billing.export"), { plugin: "@acme/billing" });
  registry.register(kind("acme-other.sync"), { plugin: "@acme/other" });
  registry.register(
    { ...kind("acme-billing.as-starter"), runAs: { permissions: ["use-it"] } },
    { plugin: "@acme/billing" }
  );
  return registry;
}

function view(id: string, kind: string, extra: Partial<DataRunView> = {}) {
  return {
    id,
    kind,
    state: "running",
    stage: "working",
    counts: null,
    position: null,
    input: { items: 2 },
    step: 1,
    planDigest: null,
    startedBy: "u1",
    startedWith: null,
    onBehalfOf: null,
    siteRole: null,
    backupId: null,
    runsIn: "jobs",
    runnerId: "job-7",
    heldUntil: null,
    cancelRequestedAt: null,
    error: null,
    result: null,
    queuedAt: new Date(0),
    startedAt: null,
    endedAt: null,
    updatedAt: new Date(0),
    noRunner: null,
    runnerStopped: false,
    cancelsAtOnce: true,
    ...extra,
  } satisfies DataRunView;
}

const RUNS: Record<string, DataRunView> = {
  mine: view("mine", "acme-billing.export"),
  theirs: view("theirs", "acme-other.sync"),
  core: view("core", "approvals.run"),
};

function host() {
  const record = {
    start: vi.fn(async (request: { kind: string }) =>
      view("new", request.kind)
    ),
    get: vi.fn(async (id: string) => RUNS[id] ?? null),
    list: vi.fn(async (_: { kinds?: readonly string[] }) => [RUNS.mine]),
    cancel: vi.fn(async (id: string) => RUNS[id]),
    resume: vi.fn(async (id: string) => RUNS[id]),
    kindOf: vi.fn(async (id: string) => RUNS[id]?.kind ?? null),
  };
  const runPass = vi.fn(async () => ({ claimed: 1 }));
  const registry = kinds();
  const h: PluginRunsHost = {
    record: () => record,
    kinds: () => registry,
    runPass,
  };
  return { host: h, record, runPass };
}

const codeOf = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => undefined,
    (e: unknown) => e
  );
  return NextlyError.is(error) ? error.code : error;
};

describe("a plugin's own runs", () => {
  it("reads its own run, and reads another plugin's or core's as not there", async () => {
    const { host: h } = host();
    const runs = pluginRunsService("@acme/billing", h);
    expect((await runs.get("mine"))?.id).toBe("mine");
    expect(await runs.get("theirs")).toBeNull();
    expect(await runs.get("core")).toBeNull();
    expect(await runs.get("missing")).toBeNull();
  });

  it("steers and drives only its own runs, refusing another's as not found before touching it", async () => {
    const { host: h, record, runPass } = host();
    const runs = pluginRunsService("@acme/billing", h);
    for (const id of ["theirs", "core", "missing"]) {
      expect(await codeOf(runs.cancel(id)), id).toBe("NOT_FOUND");
      expect(await codeOf(runs.resume(id)), id).toBe("NOT_FOUND");
      expect(await codeOf(runs.driveNow(id)), id).toBe("NOT_FOUND");
    }
    expect(record.cancel).not.toHaveBeenCalled();
    expect(record.resume).not.toHaveBeenCalled();
    expect(runPass).not.toHaveBeenCalled();

    // The control: its own run is steered and driven.
    expect((await runs.cancel("mine")).id).toBe("mine");
    expect((await runs.resume("mine")).id).toBe("mine");
    expect(await runs.driveNow("mine")).toEqual({ ran: true });
    expect(record.cancel).toHaveBeenCalledWith("mine");
    expect(runPass).toHaveBeenCalledWith("job-7", PLUGIN_RUN_DRIVE_NOW_MAX_MS);
  });

  it("starts only its own kinds, refusing another's as forbidden before recording anything", async () => {
    const { host: h, record } = host();
    const runs = pluginRunsService("@acme/billing", h);
    for (const kind of [
      "acme-other.sync",
      "approvals.run",
      "acme-billing.nope",
    ]) {
      expect(await codeOf(runs.start({ kind, input: {} })), kind).toBe(
        "FORBIDDEN"
      );
    }
    expect(record.start).not.toHaveBeenCalled();
    const started = await runs.start({
      kind: "acme-billing.export",
      input: { items: 1 },
    });
    expect(started.kind).toBe("acme-billing.export");
    expect(record.start).toHaveBeenCalledWith({
      kind: "acme-billing.export",
      input: { items: 1 },
      runsIn: "jobs",
    });
  });

  it("hands on what a start is known by, and refuses one that says nothing or too much", async () => {
    const { host: h, record } = host();
    const runs = pluginRunsService("@acme/billing", h);
    const start = (once: unknown) =>
      runs.start({
        kind: "acme-billing.export",
        input: {},
        once: once as string,
      });
    for (const once of ["", "x".repeat(201), 7]) {
      expect(await codeOf(start(once))).toBe("INVALID_INPUT");
    }
    expect(record.start).not.toHaveBeenCalled();
    await start("form-1");
    expect(record.start).toHaveBeenCalledWith(
      expect.objectContaining({ once: "form-1" })
    );
  });

  it("lists only its own kinds, and nothing for another's kind asked by name", async () => {
    const { host: h, record } = host();
    const runs = pluginRunsService("@acme/billing", h);
    await runs.list();
    expect(record.list).toHaveBeenLastCalledWith({
      limit: 20,
      kinds: ["acme-billing.export", "acme-billing.as-starter"],
    });
    await runs.list({ kind: "acme-other.sync", limit: 500 });
    expect(record.list).toHaveBeenLastCalledWith({ limit: 100, kinds: [] });
  });

  it("drives a pass for at most the jobs route's budget, and none for a run with no pass due", async () => {
    const { host: h, runPass } = host();
    const runs = pluginRunsService("@acme/billing", h);
    await runs.driveNow("mine", { maxDurationMs: 120_000 });
    expect(runPass).toHaveBeenLastCalledWith("job-7", 20_000);
    await expect(
      runs.driveNow("mine", { maxDurationMs: Number.NaN })
    ).rejects.toThrow(/maxDurationMs/);

    RUNS.paused = view("paused", "acme-billing.export", {
      state: "paused",
      runnerId: null,
    });
    runPass.mockClear();
    expect(await runs.driveNow("paused")).toEqual({ ran: false });
    expect(runPass).not.toHaveBeenCalled();
    delete RUNS.paused;
  });

  it("starts a run for somebody only as the caller authentication made, as it was made, whatever its kind", async () => {
    const { host: h, record } = host();
    const runs = pluginRunsService("@acme/billing", h);
    const start = (
      as: Parameters<typeof runs.start>[0]["as"],
      kind = "acme-billing.as-starter"
    ) => runs.start({ kind, input: {}, as });
    const scope = apiKeyScopeFrom({ grants: [], roles: [], apiKeyId: "k1" });
    const person = () => madeByAuthentication({ user: { id: "u1" } });
    const onKey = () =>
      madeByAuthentication({ user: { id: "u1" }, authenticatedScope: scope });

    const renamed = person();
    renamed.user = { id: "u2" };
    const freed = onKey();
    delete freed.authenticatedScope;
    for (const [what, as] of [
      ["a person's id by hand", { user: { id: "u1" } }],
      ["a copy", { ...person() }],
      ["another person since", renamed],
      ["its key taken off since", freed],
    ] as const) {
      for (const kind of ["acme-billing.as-starter", "acme-billing.export"]) {
        expect(await codeOf(start(as, kind)), `${what}, ${kind}`).toBe(
          "INVALID_INPUT"
        );
      }
    }
    expect(record.start).not.toHaveBeenCalled();

    // The control: as they were made.
    expect((await start(person())).kind).toBe("acme-billing.as-starter");
    expect((await start(onKey())).kind).toBe("acme-billing.as-starter");
    await start(person(), "acme-billing.export");
    expect(record.start).toHaveBeenCalledTimes(3);
  });

  it("refuses a sign-in that carried claims, also once they are taken off the caller, for a kind that needs them", async () => {
    const db = await createTestDb();
    try {
      const registry = kinds();
      registry.register(
        defineRunKind({
          kind: "acme-billing.without-claims",
          runAs: { permissions: ["use-it"], withoutClaims: true },
          start: async () => ({ position: {}, stage: "s", counts: {} }),
          step: async () => ({ position: {}, stage: "s", counts: {} }),
        }),
        { plugin: "@acme/billing" }
      );
      const record = new DataRuns({
        adapter: db.adapter,
        kinds: registry,
        heldEffects: NO_HELD_EFFECTS,
        // Everybody stands: only the claims decide here.
        runAs: {
          resolve: async ({ startedBy: id }) => ({
            stands: true,
            caller: { user: { id } },
            actor: { type: "user", id },
          }),
        },
      });
      const runs = pluginRunsService("@acme/billing", {
        ...host().host,
        record: () => record,
        kinds: () => registry,
      });
      const start = (
        as: Parameters<typeof runs.start>[0]["as"],
        kind = "acme-billing.as-starter"
      ) => runs.start({ kind, input: {}, as });
      const signedIn = (claims?: Record<string, unknown>) =>
        madeByAuthentication(
          { user: buildUserContext({ id: "u1", claims }) },
          { kind: "session", sessionEpoch: 0 }
        );

      const replaced = signedIn({ tenant: "acme" });
      replaced.user = { id: replaced.user.id };
      const deleted = signedIn({ tenant: "acme" });
      delete deleted.user.tenant;
      const added = signedIn();
      added.user.tenant = "acme";
      for (const [what, as] of [
        ["as it was made", signedIn({ tenant: "acme" })],
        ["its user replaced", replaced],
        ["its claims deleted in place", deleted],
        ["claims put on it since", added],
      ] as const) {
        expect(await codeOf(start(as)), what).toBe("INVALID_INPUT");
      }
      expect(await runs.list()).toEqual([]);

      // The controls: no claims, and a kind that takes them without.
      expect((await start(signedIn())).state).toBe("queued");
      expect(
        (
          await start(
            signedIn({ tenant: "acme" }),
            "acme-billing.without-claims"
          )
        ).state
      ).toBe("queued");
    } finally {
      await db.close();
    }
  });

  it("gives the run without what it was started with", async () => {
    RUNS.keyed = view("keyed", "acme-billing.export", {
      startedWith: {
        credential: { kind: "api-key", id: "key-1" },
        needs: [],
        actsAs: false,
      },
    });
    const { host: h } = host();
    const runs = pluginRunsService("@acme/billing", h);
    const seen = await runs.get("keyed");
    expect(seen).toMatchObject({ id: "keyed", input: { items: 2 } });
    expect(JSON.stringify(seen)).not.toContain("key-1");
    delete RUNS.keyed;
  });
});
