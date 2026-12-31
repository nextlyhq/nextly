/**
 * A long operation's background run held to the credential that started it, on every configured
 * dialect: real credentials of each kind on the site's own database, the site's own judge
 * (`liveRunAsReads`), and the data run job's own passes, one step each.
 *
 * - For each kind (an admin session, a command-line sign-in, an agent pass, an AI app's pass, an
 *   API key), and each way it ends: a pass before takes its step, and the first pass after takes
 *   none. The run fails saying so, on every door, and the Activity log keeps why. Resumed, it
 *   still takes none.
 * - The person deactivated, or without the one permission the operation needs, stops it the same.
 * - What the run keeps names the credential, and holds nothing of its token.
 * - A check that can't be made ends nothing and lets nothing through: no step is taken, and the
 *   run goes on a minute later, once it can.
 * - A run a person started that keeps no credential, as an earlier version recorded one, stops and
 *   says to start it again; one nobody started goes on.
 * - An AI app's pass starts none, since an app only looks and reads. A run recorded as started
 *   with one is held to it all the same.
 * - A database without the column is named as behind, and reading or starting a run says to run
 *   `nextly migrate`. A run it holds waits for that, however long it takes, and then goes on.
 *
 * What separates a correct binding from a plausible broken one: a credential looked at when the
 * run starts and never again, a check of the person alone (every kind but the session's goes on),
 * a pass judged by its own row and not its sign-in's, a check that fails taken for "still
 * stands" or for "ended", and a run without a credential run as its person's.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  askedBy,
  CLIENT,
  EXCHANGE,
  PLUGIN,
} from "../../auth/cli-credentials/__tests__/ai-app-client";
import { createCliCredentialService } from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import {
  account,
  adapterOf,
  deactivate,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import {
  createDataRunJob,
  passJobOf,
  passRunner,
} from "../../domains/data/runs/data-run-job";
import { DataRuns } from "../../domains/data/runs/data-runs";
import {
  liveRunAsReads,
  runAsResolver,
  type RunAsReads,
} from "../../domains/data/runs/run-as";
import type {
  RunCredential,
  RunStartedWith,
} from "../../domains/data/runs/run-credential";
import { NO_HELD_EFFECTS } from "../../domains/data/runs/run-held-effects";
import {
  STARTED_WITH_UNKNOWN_ERROR,
  STARTER_FELL_ERROR,
} from "../../domains/data/runs/starter-fell";
import {
  DEFAULT_MAX_ATTEMPTS,
  JobRegistry,
} from "../../domains/jobs/job-registry";
import { JOBS_TABLE } from "../../domains/jobs/jobs-table";
import { readMissingCore } from "../../domains/schema/migrate/core-in-development";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import { NextlyError } from "../../errors/nextly-error";
import { coreElementNames } from "../../init/core-schema-drift";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { CLI_CREDENTIALS_TABLE } from "../../schemas/cli-credentials/table-name";
import { DATA_RUNS_TABLE } from "../../schemas/data-runs/table-name";
import { JOBS_OPERATIONS } from "../core/jobs";
import { assembleOperationList } from "../list";
import { passesRunHere } from "../long/drive";
import type { OperationJob } from "../long/job";
import { OPERATION_RUN_ACTIVITY_COLLECTION } from "../run/activity";
import { localCaller } from "../run/local-door";
import { LOCAL_SITE } from "../run/local-site";

import { FIXTURE_COLLECTIONS, FIXTURE_POSTS } from "./local-door-fixtures";
import {
  STUB_EXPORT,
  stubExportOperation,
  stubKinds,
} from "./long-run-fixtures";
import { NO_ROWS } from "./run-fixtures";

const AUDIENCE = "https://site.example/admin/api/mcp";
const MINUTE_MS = 60_000;

/** The type `nextly migrate` gives the column on each database. */
const JSON_COLUMN: Record<TestDialect, string> = {
  sqlite: "TEXT",
  postgresql: "JSONB",
  mysql: "JSON",
};

let t: TestNextly | undefined;

beforeEach(() => {
  recordAILock({ environment: {} });
});

afterEach(async () => {
  forgetAILock();
  await t?.destroy();
  t = undefined;
});

const byId = (id: string) => ({
  and: [{ column: "id", op: "=" as const, value: id }],
});

/** A site with Ed, who may read and update the posts, whose runs take one step a pass. */
async function install(dialect: TestDialect) {
  t = await createTestNextly({ dialect, collections: FIXTURE_COLLECTIONS });
  const n = t;
  const adapter = adapterOf(n);
  await account(n, "ed", "Ed", minute(1));
  const editor = await role(n, "editor", [
    ["read", FIXTURE_POSTS],
    ["update", FIXTURE_POSTS],
  ]);
  await giveRole(n, "ed", editor);
  // Agents run only while AI access is on.
  const storeLevel = (level: "off" | "full") =>
    n.getService("metaService").upsert(AI_ACCESS_META_KEY, {
      changeId: `level-${level}-${Math.random()}`,
      level,
      changedAt: new Date().toISOString(),
      changedBy: null,
      via: "settings",
    });
  await storeLevel("full");

  let at = Date.parse("2026-12-14T10:00:00.000Z");
  const now = () => new Date(at);
  const steps: number[] = [];
  const kinds = stubKinds(({ position }) => {
    steps.push(position.at);
    at += 1_000;
  });
  const record = new DataRuns({
    adapter,
    kinds,
    heldEffects: NO_HELD_EFFECTS,
    now,
  });
  /** Set while the person can't be read, as on a database too busy to answer. */
  const broken: { by?: Error } = {};
  const live = liveRunAsReads(adapter);
  const reads: RunAsReads = {
    ...live,
    person: id =>
      broken.by === undefined ? live.person(id) : Promise.reject(broken.by),
  };
  const jobs = new JobRegistry();
  jobs.register(
    createDataRunJob({
      db: () => adapter,
      kinds,
      now,
      marginMs: 0,
      runAs: runAsResolver(reads),
    })
  );
  const runPass = passesRunHere(adapter, jobs, { now, maxDurationMs: 1_500 });
  const list = await assembleOperationList({
    core: [...JOBS_OPERATIONS, stubExportOperation],
  });
  const ed = localCaller(
    adapter,
    {
      kind: "person",
      person: {
        kind: "person",
        userId: "ed",
        email: "ed@example.test",
        name: "Ed",
        role: "",
        chosen: false,
      },
    },
    { collections: FIXTURE_COLLECTIONS }
  );
  const ask = (
    operation: string,
    input: unknown,
    startedWith: RunCredential = { kind: "session", sessionEpoch: 0 }
  ) =>
    list.run(
      { operation, input, door: "site", caller: ed },
      {
        activity: NO_ROWS,
        approval: { decide: () => Promise.resolve({ kind: "run" }) },
        site: LOCAL_SITE,
        runs: { record, operations: list.operations },
        startedWith,
      }
    );
  const nextPass = async (id: string): Promise<string> => {
    const pass = passJobOf((await record.get(id))?.runnerId ?? null);
    if (pass === null) throw new Error(`run ${id} waits on no pass`);
    return pass;
  };
  return {
    n,
    adapter,
    editor,
    storeLevel,
    broken,
    record,
    steps,
    runPass,
    nextPass,
    ask,
    wait: (ms: number) => {
      at += ms;
    },
    credentials: createCliCredentialService({
      store: cliCredentialStore(adapter),
      secret: process.env.NEXTLY_SECRET ?? "",
    }),
    /** A run of the stub export, started by Ed with `credential`. */
    start: async (credential: RunCredential, items = 5): Promise<string> => {
      // An AI app's pass starts none, so a run of one is recorded as another's is.
      const recorded = credential.kind === "ai-app-pass";
      const outcome = await ask(
        STUB_EXPORT,
        { items },
        recorded ? { kind: "local-owner" } : credential
      );
      expect(outcome).toMatchObject({ status: "started" });
      const id = outcome.job?.id ?? "";
      if (recorded) {
        const kept = (await record.get(id))?.startedWith as RunStartedWith;
        await adapter.updateCount(
          DATA_RUNS_TABLE,
          { started_with: { ...kept, credential } },
          byId(id)
        );
      }
      return id;
    },
    passOf: async (id: string) => {
      expect(await runPass(await nextPass(id))).toBe(true);
    },
    /** What the Activity log keeps of runs the site stopped. */
    stops: async () => {
      const rows = await n.adapter.select<{
        collection: string;
        actorType: string;
        entryId: string | null;
        metadata: unknown;
      }>("activity_log");
      return rows
        .filter(row => row.collection === OPERATION_RUN_ACTIVITY_COLLECTION)
        .map(row => ({
          run: row.entryId,
          by: row.actorType,
          facts:
            typeof row.metadata === "string"
              ? (JSON.parse(row.metadata) as Record<string, unknown>)
              : row.metadata,
        }));
    },
  };
}

type Site = Awaited<ReturnType<typeof install>>;

/** A credential Ed holds, its token where it has one, and what ends it. */
interface Held {
  credential: RunCredential;
  token?: string;
  end: () => Promise<unknown>;
}

async function signIn(site: Site) {
  const made = await site.credentials.signIn({ userId: "ed", machine: null });
  if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
  return {
    made,
    signOut: () =>
      site.credentials.revoke(
        { credentialId: made.credentialId, userId: "ed" },
        "revoked"
      ),
  };
}

async function agentPass(site: Site) {
  const { made, signOut } = await signIn(site);
  const verified = await site.credentials.verify(made.accessToken, "command");
  if (!verified.ok) throw new Error(`token refused: ${verified.reason}`);
  const pass = await site.credentials.issueAgentPass({
    from: verified.credential,
    agentName: "Build agent",
    machine: null,
  });
  if (!pass.ok) throw new Error(`pass refused: ${pass.reason}`);
  return { pass, signOut };
}

async function aiAppPass(site: Site) {
  const consent = await site.credentials.beginAiAppConsent({
    userId: "ed",
    connectionId: "connection-1",
    appName: "An AI app",
    audience: AUDIENCE,
    ...CLIENT,
    issuedBy: PLUGIN,
    sessionEpoch: 0,
  });
  if (!consent.ok) throw new Error(`consent refused: ${consent.reason}`);
  const issued = await site.credentials.issueAiAppPass(
    consent.grantCode,
    EXCHANGE,
    askedBy(AUDIENCE)
  );
  if (!issued.ok) throw new Error(`exchange refused: ${issued.reason}`);
  return issued;
}

/** Each kind of credential, each way it ends, and the cause the Activity log keeps. */
const ENDS: ReadonlyArray<
  readonly [what: string, cause: string, hold: (site: Site) => Promise<Held>]
> = [
  [
    "an admin session, its person's sessions ended",
    "session-ended",
    async site => ({
      credential: { kind: "session", sessionEpoch: 0 },
      // As a new password set by an administrator leaves the row.
      end: () =>
        site.adapter.updateCount("users", { session_epoch: 1 }, byId("ed")),
    }),
  ],
  [
    "a command-line sign-in, signed out",
    "credential-revoked",
    async site => {
      const { made, signOut } = await signIn(site);
      return {
        credential: { kind: "cli-sign-in", id: made.credentialId },
        token: made.accessToken,
        end: signOut,
      };
    },
  ],
  [
    "an agent pass, revoked",
    "credential-revoked",
    async site => {
      const { pass } = await agentPass(site);
      return {
        credential: { kind: "agent-pass", id: pass.credentialId },
        token: pass.accessToken,
        end: () =>
          site.credentials.revoke(
            { credentialId: pass.credentialId, userId: "ed" },
            "revoked"
          ),
      };
    },
  ],
  [
    "an agent pass, the sign-in it came from signed out",
    "credential-revoked",
    async site => {
      const { pass, signOut } = await agentPass(site);
      return {
        credential: { kind: "agent-pass", id: pass.credentialId },
        token: pass.accessToken,
        end: signOut,
      };
    },
  ],
  [
    "an agent pass, past its end",
    "credential-ended",
    async site => {
      const { pass } = await agentPass(site);
      return {
        credential: { kind: "agent-pass", id: pass.credentialId },
        end: () =>
          site.adapter.updateCount(
            CLI_CREDENTIALS_TABLE,
            { ends_at: Date.now() - 1 },
            byId(pass.credentialId)
          ),
      };
    },
  ],
  [
    "an agent pass, AI access turned off",
    "ai-access-off",
    async site => {
      const { pass } = await agentPass(site);
      return {
        credential: { kind: "agent-pass", id: pass.credentialId },
        end: () => site.storeLevel("off"),
      };
    },
  ],
  [
    "an AI app's pass, its connection ended",
    "credential-revoked",
    async site => {
      const pass = await aiAppPass(site);
      return {
        credential: { kind: "ai-app-pass", id: pass.credentialId },
        token: pass.accessToken,
        end: () =>
          site.credentials.endAiAppConnection(
            pass.connectionId,
            "connection-revoked",
            askedBy(AUDIENCE)
          ),
      };
    },
  ],
  [
    "an AI app's pass, a role its person consented with lost",
    "session-ended",
    async site => {
      const pass = await aiAppPass(site);
      // The same permission by another role, so only the lost role can stop it.
      await giveRole(
        site.n,
        "ed",
        await role(site.n, "also-updates", [["update", FIXTURE_POSTS]])
      );
      return {
        credential: { kind: "ai-app-pass", id: pass.credentialId },
        end: () =>
          site.n.adapter.delete("user_roles", {
            and: [{ column: "roleId", op: "=", value: site.editor }],
          }),
      };
    },
  ],
  [
    "an API key, revoked",
    "key-revoked",
    async site => {
      const keys = site.n.getService("apiKeyService");
      const made = await keys.createApiKey("ed", {
        name: "ed's key",
        tokenType: "role-based",
        roleId: site.editor,
        expiresIn: "30d",
      });
      return {
        credential: { kind: "api-key", id: String(made.meta.id) },
        token: made.key,
        end: () => keys.revokeApiKey(String(made.meta.id), "ed"),
      };
    },
  ],
];

interface RolesApi {
  roles: {
    setPermissions(a: {
      roleId: string;
      permissionIds: string[];
    }): Promise<unknown>;
  };
}

/** What stops a run whose credential still stands: its person's own standing. */
const PERSON_FALLS: ReadonlyArray<
  readonly [what: string, cause: string, fall: (site: Site) => Promise<unknown>]
> = [
  ["is deactivated", "account-inactive", site => deactivate(site.n, "ed")],
  [
    "loses the one permission the operation needs",
    "missing-permission",
    site =>
      (site.n.nextly as unknown as RolesApi).roles.setPermissions({
        roleId: site.editor,
        permissionIds: [],
      }),
  ],
];

describe.each(getConfiguredTestDialects())(
  "a background run held to what started it (%s)",
  dialect => {
    it.each(ENDS)("stops at its next pass: %s", async (_what, cause, hold) => {
      const site = await install(dialect);
      const { credential, token, end } = await hold(site);
      const id = await site.start(credential);
      expect((await site.record.get(id))?.startedWith).toEqual({
        credential,
        needs: [`update-${FIXTURE_POSTS}`],
        actsAs: false,
      });
      if (token !== undefined) {
        const rows = await site.n.adapter.select(DATA_RUNS_TABLE);
        expect(JSON.stringify(rows)).not.toContain(token);
      }

      // While it stands the run goes on, pass after pass (the control).
      await site.passOf(id);
      await site.passOf(id);
      expect(site.steps).toEqual([0, 1]);
      expect(await site.stops()).toEqual([]);

      await end();
      await site.passOf(id);
      expect(site.steps).toEqual([0, 1]);
      expect(await site.record.get(id)).toMatchObject({
        state: "failed",
        step: 2,
        error: STARTER_FELL_ERROR,
        counts: { items: { done: 2, total: 5 } },
      });
      expect(await site.stops()).toEqual([
        {
          run: id,
          by: "system",
          facts: {
            operation: STUB_EXPORT,
            outcome: "failed",
            reason: cause,
            credential: credential.kind,
          },
        },
      ]);

      // Resuming it is no way round.
      await site.record.resume(id);
      await site.passOf(id);
      expect(site.steps).toEqual([0, 1]);
      expect((await site.record.get(id))?.state).toBe("failed");
    });

    it.each(PERSON_FALLS)(
      "stops at its next pass once its person %s",
      async (_what, cause, fall) => {
        const site = await install(dialect);
        // The command line on Ed's own machine: held to him alone.
        const id = await site.start({ kind: "local-owner" });
        await site.passOf(id);
        await fall(site);
        await site.passOf(id);
        expect(site.steps).toEqual([0]);
        expect((await site.record.get(id))?.error).toBe(STARTER_FELL_ERROR);
        expect((await site.stops())[0]?.facts).toMatchObject({ reason: cause });
      }
    );

    it("tells whoever follows it why it stopped, on a site's door too", async () => {
      const site = await install(dialect);
      const { made, signOut } = await signIn(site);
      const id = await site.start({
        kind: "cli-sign-in",
        id: made.credentialId,
      });
      await signOut();
      await site.passOf(id);
      const read = await site.ask("jobs.get", { id });
      expect((read.result as OperationJob).failure?.message).toBe(
        STARTER_FELL_ERROR
      );
    });

    it("is stopped once where two servers take its pass together", async () => {
      const site = await install(dialect);
      const { made, signOut } = await signIn(site);
      const id = await site.start({
        kind: "cli-sign-in",
        id: made.credentialId,
      });
      await signOut();
      const pass = await site.nextPass(id);
      const took = await Promise.all([site.runPass(pass), site.runPass(pass)]);
      expect(took.filter(Boolean)).toHaveLength(1);
      expect(site.steps).toEqual([]);
      expect((await site.record.get(id))?.state).toBe("failed");
      expect(await site.stops()).toHaveLength(1);
    });

    it("takes no step while the check can't be made, ends nothing, and goes on a minute later", async () => {
      const site = await install(dialect);
      const id = await site.start({ kind: "local-owner" });
      await site.passOf(id);

      site.broken.by = new Error("the database is busy");
      await site.passOf(id);
      expect(site.steps).toEqual([0]);
      expect(await site.record.get(id)).toMatchObject({
        state: "running",
        step: 1,
        error: null,
        runnerStopped: false,
      });
      expect(await site.stops()).toEqual([]);

      // Its next pass is queued, and not due before the minute is over.
      site.broken.by = undefined;
      const waiting = await site.nextPass(id);
      expect(await site.runPass(waiting)).toBe(false);
      site.wait(MINUTE_MS);
      await site.passOf(id);
      expect(site.steps).toEqual([0, 1]);
    });

    it("stops a run a person started that keeps no credential, saying to start it again, and lets one nobody started go on", async () => {
      const site = await install(dialect);
      const old = await site.start({ kind: "local-owner" });
      // As an earlier version recorded it.
      await site.adapter.updateCount(
        DATA_RUNS_TABLE,
        { started_with: null },
        byId(old)
      );
      await site.passOf(old);
      expect(site.steps).toEqual([]);
      expect(await site.record.get(old)).toMatchObject({
        state: "failed",
        startedBy: "ed",
        error: STARTED_WITH_UNKNOWN_ERROR,
      });
      expect((await site.stops())[0]?.facts).toMatchObject({
        reason: "started-with-unknown",
      });

      const nobodys = await site.record.start({
        kind: STUB_EXPORT,
        input: { items: 1 },
      });
      expect(nobodys.startedWith).toBeNull();
      await site.passOf(nobodys.id);
      expect((await site.record.get(nobodys.id))?.state).toBe("done");
    });

    it("isn't started on an AI app's pass, which stands and whose person holds the permission", async () => {
      const site = await install(dialect);
      const { credentialId } = await aiAppPass(site);
      const refused = await site.ask(
        STUB_EXPORT,
        { items: 1 },
        { kind: "ai-app-pass", id: credentialId }
      );
      expect(refused).toMatchObject({
        status: "failed",
        error: { code: "FORBIDDEN" },
      });
      expect(await site.record.list({ limit: 10 })).toEqual([]);
    });

    it("isn't started for somebody who asked earlier and no longer stands, saying to ask again only where that helps", async () => {
      const site = await install(dialect);
      const keys = site.n.getService("apiKeyService");
      const made = await keys.createApiKey("ed", {
        name: "ed's key",
        tokenType: "role-based",
        roleId: site.editor,
        expiresIn: "30d",
      });
      const id = String(made.meta.id);
      const start = (startedWith: RunCredential, askedEarlier = true) =>
        site.record.start({
          kind: STUB_EXPORT,
          input: { items: 1 },
          startedBy: "ed",
          startedWith,
          needs: [`update-${FIXTURE_POSTS}`],
          askedEarlier,
        });
      const onKey: RunCredential = { kind: "api-key", id };
      await start(onKey);
      await keys.revokeApiKey(id, "ed");
      await expect(start(onKey)).rejects.toMatchObject({
        code: "CONFLICT",
        publicMessage:
          "The API key this was asked with has ended, so a long run can't be started with it. Ask again with a new one.",
      });
      await PERSON_FALLS[1][2](site);
      await expect(start({ kind: "local-owner" })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await site.record.list({ limit: 10 })).toHaveLength(1);
    });

    it("isn't recorded for a person without what they started it with", async () => {
      const site = await install(dialect);
      await expect(
        site.record.start({
          kind: STUB_EXPORT,
          input: { items: 1 },
          startedBy: "ed",
        })
      ).rejects.toThrow(/startedWith/);
      expect(await site.record.list({ limit: 10 })).toEqual([]);
    });

    it("names a database without the column as behind, and says to migrate where a run is read or started", async () => {
      const site = await install(dialect);
      const behind = async () =>
        coreElementNames(await readMissingCore(site.adapter));
      const column = `${DATA_RUNS_TABLE}.started_with`;
      expect(await behind()).not.toContain(column);
      const id = await site.start({ kind: "local-owner" });
      await site.n.adapter.executeQuery(
        `ALTER TABLE ${DATA_RUNS_TABLE} DROP COLUMN started_with`
      );
      expect(await behind()).toContain(column);
      for (const work of [
        () => site.record.get(id),
        () => site.record.list({ limit: 10 }),
        () => site.record.start({ kind: STUB_EXPORT, input: { items: 1 } }),
      ]) {
        const error = await work().then(
          () => undefined,
          (thrown: unknown) => thrown
        );
        expect(NextlyError.is(error) && error.code).toBe(
          "NEXTLY_DATABASE_NOT_MIGRATED"
        );
        expect(NextlyError.is(error) && error.publicMessage).toContain(
          "nextly migrate"
        );
      }
    });

    it.each([
      ["handed to its next pass", false],
      ["held by an attempt that stopped part-way", true],
    ])(
      "waits on a database without the column, %s, for longer than a job has attempts, and goes on once it is migrated",
      async (_how, partWay) => {
        const site = await install(dialect);
        const { id } = await site.record.start({
          kind: STUB_EXPORT,
          input: { items: 2 },
        });
        await site.passOf(id);
        if (partWay) {
          // As a process killed in a step leaves both rows, its lease lapsed.
          const job = await site.nextPass(id);
          await site.adapter.updateCount(
            JOBS_TABLE,
            { attempt_count: 1 },
            byId(job)
          );
          await site.adapter.updateCount(
            DATA_RUNS_TABLE,
            { runner_id: passRunner(job, { generation: 0, attempt: 1 }).id },
            byId(id)
          );
        }
        await site.n.adapter.executeQuery(
          `ALTER TABLE ${DATA_RUNS_TABLE} DROP COLUMN started_with`
        );
        for (let pass = 0; pass <= DEFAULT_MAX_ATTEMPTS; pass += 1) {
          const [run] = await site.adapter.select<{ runnerId: string | null }>(
            DATA_RUNS_TABLE,
            { columns: ["runnerId"], where: byId(id) }
          );
          const waiting = passJobOf(run?.runnerId ?? null);
          expect(await site.runPass(waiting ?? "")).toBe(true);
          site.wait(MINUTE_MS);
        }
        expect(site.steps).toEqual([0]);

        await site.n.adapter.executeQuery(
          `ALTER TABLE ${DATA_RUNS_TABLE} ADD COLUMN started_with ${JSON_COLUMN[dialect]}`
        );
        await site.passOf(id);
        expect(site.steps).toEqual([0, 1]);
        expect(await site.record.get(id)).toMatchObject({
          state: "done",
          error: null,
        });
      }
    );
  }
);
