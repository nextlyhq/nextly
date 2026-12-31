/**
 * The run path through the `local` door, on every configured dialect, with
 * operations on a real collection reaching it only through the handle the
 * door gives:
 * - an editor lacking an operation's permission is refused, the permission
 *   named, with the operation's own code never called and nothing changed;
 *   the editor's own permission still runs (the control);
 * - a dry run of every writing operation this door runs sends the database no statement
 *   that writes, checked by recording every statement the driver is handed;
 *   an operation whose plan writes is caught by the same check (the control);
 * - a run bound to a plan whose entry was edited since changes nothing, an
 *   unedited one runs, and an edit made after the run path's comparison is
 *   caught by the collection service inside its own transaction;
 * - a stub `site` door, with its own caller and only the list's `run`, gets
 *   the same results and the same permission checks as the local door.
 *
 * What separates a correct path from a plausible broken one: a permission
 * checked after the plan (the plan's read is then made as someone who may not
 * read), a dry run made by writing and rolling back (the recorder sees the
 * write), a comparison of the input alone (the edit passes), and a door that
 * runs an operation its own way (its checks differ from the local door's).
 */
import { AsyncResource } from "node:async_hooks";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  makeSuperAdmin,
  account,
  adapterOf,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { dryRunLines } from "../../cli/dry-run";
import { defineCollection, text } from "../../config";
import type { ResolvedPerson } from "../../cli/local-owner/person";
import type { GateAnswer } from "../../cli/local-owner/setup-only";
import { CliError } from "../../cli/errors/cli-error";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { recordStatements } from "../../__tests__/helpers/record-statements";
import { pdfDocument } from "../../services/upload-validation/__tests__/format-fixtures";
import {
  FIXTURE_KIND,
  fixtureRunKind,
} from "../../domains/data/runs/__tests__/helpers/fixture-run-kind";
import { CORE_OPERATIONS } from "../core";
import { provideUpgradeCommandLine } from "../core/upgrade";
import { levelRank } from "../levels";
import { assembleOperationList, type OperationList } from "../list";
import type { ApprovalDecider } from "../run/approval";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../run/approval";
import { localCaller } from "../run/local-door";
import { LOCAL_SITE } from "../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../run/request";

import {
  FIXTURE_COLLECTIONS,
  FIXTURE_LOCKED,
  FIXTURE_POSTS,
  FIXTURE_SECRETS,
  localFixtures,
  type LocalFixtures,
  type LocalWorld,
} from "./local-door-fixtures";
import { NO_ROWS, spiesOf } from "./run-fixtures";

/** Keeps drafts, so the operations that save content have an entry to plan against. */
const DRAFTS = defineCollection({
  slug: "fixture-drafts",
  dbName: "opld_fixture_drafts",
  status: true,
  versions: { drafts: true },
  fields: [text({ name: "title" })],
});

const CONFIG = { collections: [...FIXTURE_COLLECTIONS, DRAFTS] };

/** A statement that changes something, as its caller wrote it. */
const WRITES =
  /^\s*(insert|update|delete|replace|merge|create|drop|alter|truncate|upsert)\b/i;

let t: TestNextly | undefined;

/** Folders a test made on this machine, removed after it. */
const scratch: string[] = [];

/** A new empty folder, removed once the test ends. */
function scratchFolder(prefix: string): string {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(folder);
  return folder;
}

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  for (const folder of scratch.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A person as the gate resolves one: the account, by its id and name. */
function personOf(id: string, name: string): ResolvedPerson {
  return {
    kind: "person",
    userId: id,
    email: `${id}@example.test`,
    name,
    role: "",
    chosen: false,
  };
}

/** The gate's answer for a person it settled. */
function gateOf(id: string, name: string): GateAnswer {
  return { kind: "person", person: personOf(id, name) };
}

/** The code of the CLI error an outcome ended with. */
function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

/**
 * A site with Ada, a super-admin, and Ed, an editor who may read and update
 * the posts and nothing more; one post, "Spring menu"; and the operations.
 */
async function install(dialect: TestDialect, world: LocalWorld = {}) {
  t = await createTestNextly({ dialect, collections: CONFIG.collections });
  const n = t;
  await account(n, "ada", "Ada", minute(1));
  await makeSuperAdmin(n, "ada");
  await account(n, "ed", "Ed", minute(2));
  await giveRole(
    n,
    "ed",
    await role(n, "editor", [
      ["read", FIXTURE_POSTS],
      ["update", FIXTURE_POSTS],
      // Held, and still refused by the locked collection's own code rule.
      ["create", FIXTURE_LOCKED],
    ])
  );
  await n.nextly.create({
    collection: FIXTURE_SECRETS,
    data: { title: "Only Ada reads this" },
  });
  const post = await n.nextly.create({
    collection: FIXTURE_POSTS,
    data: { title: "Spring menu", state: "draft" },
  });
  const postId = String((post.item as { id: unknown }).id);
  const fixtures = localFixtures(world);
  // Core's own operations beside the fixtures, so a sweep over the list
  // covers whatever core declares as well.
  const list = await assembleOperationList({
    core: [...CORE_OPERATIONS, ...Object.values(fixtures)],
  });
  const adapter = adapterOf(n);
  return {
    n,
    adapter,
    postId,
    fixtures,
    list,
    ada: localCaller(adapter, gateOf("ada", "Ada"), CONFIG),
    ed: localCaller(adapter, gateOf("ed", "Ed"), CONFIG),
  };
}

/** A run of `operation` through the local door, as the command line will make it. */
function local(
  list: OperationList,
  operation: string,
  input: unknown,
  caller: RunCaller,
  extra: {
    dryRun?: boolean;
    boundTo?: { planId: string; fingerprint: string };
  } = {}
) {
  if (t === undefined) throw new Error("install() runs first");
  return list.run(
    { operation, input, door: "local", caller, ...extra },
    {
      activity: NO_ROWS,
      approval: LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
      // The site's one run record, as the command line hands it: a long
      // operation, and one judged on a background run, runs only where runs
      // are kept.
      runs: { record: t.getService("dataRuns"), operations: list.operations },
    }
  );
}

/**
 * A background run recorded on the site, queued for the command line so no
 * jobs pass is queued with it: the fixture kind's, registered for this site.
 */
async function backgroundRun(n: TestNextly): Promise<string> {
  n.getService("dataRunKinds").register(fixtureRunKind());
  const started = await n.getService("dataRuns").start({
    kind: FIXTURE_KIND,
    runsIn: "local",
    input: {
      table: "unused",
      dir: scratchFolder("nextly-local-door-run-"),
      entries: 1,
      files: 0,
      fileBytes: 0,
      entriesPerStep: 1,
      filesPerStep: 1,
      seed: "local-door",
    },
  });
  return started.id;
}

/** A project folder whose saved-sites file saves one site, as `name`. */
function projectSaving(name: string): string {
  const project = scratchFolder("nextly-local-door-sites-");
  writeFileSync(
    join(project, "nextly.sites.json"),
    JSON.stringify({
      version: 2,
      sites: {
        [name]: {
          url: "https://live.example.test",
          issuer: "https://live.example.test",
        },
      },
    })
  );
  return project;
}

/** The post's stored state and title, read as trusted test code. */
async function postOf(n: TestNextly, id: string) {
  const entry = (await n.nextly.findByID({
    collection: FIXTURE_POSTS,
    id,
  })) as Record<string, unknown>;
  return { title: entry.title, state: entry.state };
}

async function postCount(n: TestNextly): Promise<number> {
  return (await n.nextly.find({ collection: FIXTURE_POSTS })).items.length;
}

/**
 * Hands `upgrade` what the command line's program hands it, with package work that reports one
 * move: its own asks the npm registry which releases exist, and is held to change nothing by its
 * own tests. A run that is not a dry run ends the test.
 */
function handTheUpgradeItsCommandLine(): void {
  provideUpgradeCommandLine(() =>
    Promise.resolve({
      upgradePackages: args => {
        if (!args.dryRun) throw new Error("the sweep makes dry runs only");
        args.report({
          changes: [{ action: "move", target: "nextly from 1.0.0 to 1.1.0" }],
        });
        return Promise.resolve(undefined);
      },
      announceStart: () => {},
      planSteps: report => dryRunLines(report),
      logger: () => ({ info: () => {} }),
      // As a project no coding tool was set up in answers.
      refreshCodingTools: input => {
        if (!input.dryRun) throw new Error("the sweep makes dry runs only");
        return Promise.resolve({ kind: "not-set-up" });
      },
    })
  );
}

describe.each(getConfiguredTestDialects())("the local door (%s)", dialect => {
  it("refuses an editor what they lack, naming the permission, with the operation's code never called and nothing changed", async () => {
    const { n, list, fixtures, ed } = await install(dialect);
    for (const [op, input, permission] of [
      [fixtures.people, {}, "read-users"],
      [fixtures.settings, { title: "Corner" }, "update-settings"],
    ] as const) {
      const outcome = await local(list, op.id, input, ed);
      expect(outcome, op.id).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(outcome)).toBe("ACTING_PERSON_NOT_PERMITTED");
      expect((outcome.error as CliError).what).toContain(`\`${permission}\``);
      expect(spiesOf(op).plan?.mock.calls.length ?? 0).toBe(0);
      expect(spiesOf(op).run).not.toHaveBeenCalled();
    }
    expect(await postCount(n)).toBe(1);

    // The control: what the editor holds runs, through the same gate.
    const read = await local(list, fixtures.list.id, {}, ed);
    expect(read).toMatchObject({
      status: "done",
      result: { items: [{ title: "Spring menu", state: "draft" }] },
    });
  });

  it("refuses a create the collection's own code rule refuses, at the access step, before the plan", async () => {
    const { n, list, fixtures, ed } = await install(dialect);
    const outcome = await local(
      list,
      fixtures.lockedCreate.id,
      { title: "Locked" },
      ed
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("ACTING_PERSON_NOT_PERMITTED");
    expect((outcome.error as CliError).what).toContain(
      `\`create-${FIXTURE_LOCKED}\``
    );
    expect(spiesOf(fixtures.lockedCreate).plan).not.toHaveBeenCalled();
    expect(spiesOf(fixtures.lockedCreate).run).not.toHaveBeenCalled();
    expect((await n.nextly.find({ collection: FIXTURE_LOCKED })).items).toEqual(
      []
    );
  });

  it("reaches only what the person may read through the handle it hands the operation", async () => {
    const { list, fixtures, ed, ada } = await install(dialect);
    const asEd = await local(list, fixtures.peek.id, {}, ed);
    // Admitted on its own permission, the run reads the secrets as Ed, whose
    // rule refuses them: a refusal, or nothing, but never the secret.
    expect(JSON.stringify(asEd)).not.toContain("Only Ada reads this");
    expect(spiesOf(fixtures.peek).run).toHaveBeenCalledTimes(1);
    // The control: the same operation, as the one person the rule lets read.
    const asAda = await local(list, fixtures.peek.id, {}, ada);
    expect(asAda).toMatchObject({
      status: "done",
      result: { items: [{ title: "Only Ada reads this" }] },
    });
  });

  it("keeps the real Direct API's namespaces from handing themselves back unbounded", async () => {
    const { list, fixtures, ed } = await install(dialect);
    for (const key of ["valueOf", "constructor", "hasOwnProperty"]) {
      spiesOf(fixtures.peek).run.mockImplementationOnce(context => {
        const media = context.site.nextly.media as unknown as Record<
          string,
          unknown
        >;
        return Promise.resolve({ items: [typeof media[key]] });
      });
      const outcome = await local(list, fixtures.peek.id, {}, ed);
      expect(outcome, key).toMatchObject({ status: "failed", exitCode: 1 });
      expect((outcome.error as { code?: string }).code, key).toBe("FORBIDDEN");
    }
  });

  it("makes a dry run of every writing operation without one statement that writes", async () => {
    const { n, adapter, list, postId, ada } = await install(dialect);
    // A background run for the operations that steer one to plan against:
    // their plans read the run an ID names, and an example's ID names none.
    const run = await backgroundRun(n);
    const sitesProject = projectSaving("live");
    handTheUpgradeItsCommandLine();
    const inputs: Record<string, unknown> = {
      [`${FIXTURE_POSTS}.feature`]: { id: postId },
      "jobs.cancel": { id: run },
      "jobs.resume": { id: run },
    };
    // The media writes plan against a file on this machine and an item the site holds, which
    // their examples name neither of. The item is removed after the sweep, with its file.
    const mediaFile = join(
      scratchFolder("nextly-local-door-media-"),
      "menu.pdf"
    );
    writeFileSync(mediaFile, pdfDocument("sweep"));
    const mediaPdf = pdfDocument("held");
    const mediaItem = await n.nextly.media.upload({
      file: {
        data: mediaPdf,
        name: "held.pdf",
        mimetype: "application/pdf",
        size: mediaPdf.length,
      },
    });
    inputs["media.upload"] = { file: mediaFile };
    inputs["media.delete"] = { id: mediaItem.id };
    // A new entry, and a change of one that is there, from the revision it has.
    const { slug: drafts } = DRAFTS;
    const { item: draft } = await n.nextly.create({
      collection: drafts,
      data: { title: "Autumn", status: "published" },
    });
    const { id: draftId, _rev: rev } = draft as { id: string; _rev?: string };
    inputs["content.create"] = {
      collection: drafts,
      fields: { title: "Winter" },
    };
    inputs["content.update"] = {
      collection: drafts,
      id: draftId,
      rev,
      fields: { title: "Late autumn" },
    };
    // A dry run of the locked create is refused at the access step for Ed,
    // not Ada; the sweep runs as Ada, so it is planned like the rest.
    // The operations this door runs: one on a site's door alone (`approvals.reject`) is refused
    // here by its door, and its dry run is swept through that door instead
    // (`api/__tests__/approvals-operations.integration.test.ts`).
    const writing = list.operations.filter(
      op =>
        op.doors.includes("local") &&
        op.dryRun &&
        (levelRank(op.level) > 0 || (op.raise ?? []).length > 0)
    );
    const covered: string[] = [];
    for (const op of writing) {
      const recorder = await recordStatements(adapter, dialect);
      let outcome: OperationRunOutcome;
      // The saved-sites commands work in the run's folder: removing a site
      // runs in one that saves the site its example names (adding one, in
      // one that does not).
      const startedIn = process.cwd();
      if (op.id === "sites.remove") process.chdir(sitesProject);
      try {
        outcome = await local(
          list,
          op.id,
          inputs[op.id] ?? op.examples[0].input,
          ada,
          { dryRun: true }
        );
      } finally {
        process.chdir(startedIn);
        recorder.uninstall();
      }
      expect(outcome, op.id).toMatchObject({ status: "planned", exitCode: 0 });
      if (op.permission.kind === "project") {
        // A project operation touches only files on this machine: its plan
        // sends the database nothing at all.
        expect(recorder.statements, op.id).toEqual([]);
      } else {
        // The instrument read the run: the plan's own reads are among them.
        expect(recorder.statements.length, op.id).toBeGreaterThan(0);
      }
      expect(
        recorder.statements.filter(s => WRITES.test(s)),
        op.id
      ).toEqual([]);
      covered.push(op.id);
    }
    expect(covered).toEqual(
      expect.arrayContaining([
        `${FIXTURE_POSTS}.create`,
        `${FIXTURE_POSTS}.feature`,
        "fixture-settings.set",
        `${FIXTURE_LOCKED}.create`,
      ])
    );
    // Every writing operation core declares was swept with the fixtures.
    for (const op of CORE_OPERATIONS.filter(
      core =>
        core.doors.includes("local") &&
        core.dryRun &&
        (levelRank(core.level) > 0 || (core.raise ?? []).length > 0)
    )) {
      expect(covered).toContain(op.id);
    }
    expect(await postOf(n, postId)).toEqual({
      title: "Spring menu",
      state: "draft",
    });
    expect(await postCount(n)).toBe(1);
    // The media dry runs stored nothing and deleted nothing: the one item the setup stored.
    expect(
      (await n.nextly.media.find({ limit: 10 })).items.map(item => item.id)
    ).toEqual([mediaItem.id]);
    await n.nextly.media.delete({ id: mediaItem.id });
  });

  it("catches a plan that writes, with the same check (control); and the plan's own handle refuses to write", async () => {
    const { n, adapter, list, fixtures, ada } = await install(dialect);
    // A plan that writes some other way than its handle: the recorder sees it.
    spiesOf(fixtures.create).plan?.mockImplementationOnce(async () => {
      await n.nextly.create({
        collection: FIXTURE_POSTS,
        data: { title: "Written by a plan" },
      });
      return { steps: [], triggers: [], target: {} };
    });
    const recorder = await recordStatements(adapter, dialect);
    try {
      await local(list, fixtures.create.id, { title: "Spring" }, ada, {
        dryRun: true,
      });
    } finally {
      recorder.uninstall();
    }
    expect(
      recorder.statements.filter(s => WRITES.test(s)).length
    ).toBeGreaterThan(0);

    // Through its own handle, the plan's write is refused before it is sent.
    spiesOf(fixtures.create).plan?.mockImplementationOnce(async context => {
      await context.site.nextly.create({
        collection: FIXTURE_POSTS,
        data: { title: "Written through the plan's handle" },
      });
      return { steps: [], triggers: [], target: {} };
    });
    const refused = await local(
      list,
      fixtures.create.id,
      { title: "Spring" },
      ada,
      {
        dryRun: true,
      }
    );
    expect(refused).toMatchObject({ status: "failed", exitCode: 1 });
    expect(
      (await n.nextly.find({ collection: FIXTURE_POSTS })).items.map(
        item => (item as { title: string }).title
      )
    ).not.toContain("Written through the plan's handle");
  });

  it("refuses a run bound to a plan whose entry was edited since, changing nothing; an unedited one runs", async () => {
    const { n, list, postId, ed, fixtures } = await install(dialect);
    const plan = async () => {
      const outcome = await local(
        list,
        `${FIXTURE_POSTS}.feature`,
        { id: postId },
        ed,
        {
          dryRun: true,
        }
      );
      if (!outcome.plan) throw new Error("no plan");
      return outcome.plan;
    };

    const first = await plan();
    await n.nextly.update({
      collection: FIXTURE_POSTS,
      id: postId,
      data: { title: "Spring menu, edited", _overwrite: true },
    });
    const stale = await local(
      list,
      `${FIXTURE_POSTS}.feature`,
      { id: postId },
      ed,
      {
        boundTo: { planId: first.id, fingerprint: first.fingerprint },
      }
    );
    expect(stale).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(stale)).toBe("OPERATION_PLAN_CHANGED");
    expect(stale.plan?.target).toMatchObject({ title: "Spring menu, edited" });
    // Refused by the run path's own comparison, before the operation's code
    // runs: the service's check inside its transaction would also refuse the
    // write, so only this separates the two.
    expect(spiesOf(fixtures.feature).run).not.toHaveBeenCalled();
    expect((await postOf(n, postId)).state).toBe("draft");

    // The control: bound to a plan of the entry as it is, the run goes ahead.
    const fresh = await plan();
    const ran = await local(
      list,
      `${FIXTURE_POSTS}.feature`,
      { id: postId },
      ed,
      {
        boundTo: { planId: fresh.id, fingerprint: fresh.fingerprint },
      }
    );
    expect(ran).toMatchObject({ status: "done", exitCode: 0 });
    expect((await postOf(n, postId)).state).toBe("featured");
  });

  it("refuses an edit made after the run path's comparison, inside the service's own transaction", async () => {
    const world: LocalWorld = {};
    const { n, list, postId, ed } = await install(dialect, world);
    const planned = await local(
      list,
      `${FIXTURE_POSTS}.feature`,
      { id: postId },
      ed,
      {
        dryRun: true,
      }
    );
    if (!planned.plan) throw new Error("no plan");
    world.beforeWrite = async () => {
      world.beforeWrite = undefined;
      await n.nextly.update({
        collection: FIXTURE_POSTS,
        id: postId,
        data: { title: "Edited meanwhile", _overwrite: true },
      });
    };
    const outcome = await local(
      list,
      `${FIXTURE_POSTS}.feature`,
      { id: postId },
      ed,
      {
        boundTo: {
          planId: planned.plan.id,
          fingerprint: planned.plan.fingerprint,
        },
      }
    );
    expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
    expect(await postOf(n, postId)).toEqual({
      title: "Edited meanwhile",
      state: "draft",
    });
  });

  // SQLite serialises writers: no other save can commit while the operation's
  // save holds its transaction, so this race can't happen there. Its stale
  // case is the sequential one above, which runs on SQLite too.
  it.skipIf(dialect === "sqlite")(
    "stops at a write whose entry was changed inside the service's own transaction, returning the fresh plan",
    async () => {
      const { n, list, postId, ed } = await install(dialect);
      const planned = await local(
        list,
        `${FIXTURE_POSTS}.feature`,
        { id: postId },
        ed,
        {
          dryRun: true,
        }
      );
      if (!planned.plan) throw new Error("no plan");
      // Inside the operation's own save, once its transaction has opened and
      // just before it takes the entry's row lock: another save, on another
      // connection, commits a change to the same entry. Only the service's
      // check under that lock can see it.
      const adapter = n.adapter as unknown as {
        transaction(
          work: (tx: Record<string, unknown>) => unknown,
          ...rest: unknown[]
        ): unknown;
      };
      const opened = adapter.transaction;
      // Made here, outside the operation's flow, so the competing save runs
      // as another session would: on its own connection, in no flow's
      // transaction.
      const anotherSession = new AsyncResource("competing-save");
      let armed = true;
      let reached = false;
      adapter.transaction = function (work, ...rest) {
        return opened.call(
          this,
          (tx: Record<string, unknown>) => {
            const lockRow = tx.lockRow as
              | ((...args: unknown[]) => Promise<unknown>)
              | undefined;
            if (armed && typeof lockRow === "function") {
              tx.lockRow = async (...args: unknown[]) => {
                if (armed) {
                  armed = false;
                  reached = true;
                  await anotherSession.runInAsyncScope(() =>
                    n.nextly.update({
                      collection: FIXTURE_POSTS,
                      id: postId,
                      data: { title: "Edited in the window", _overwrite: true },
                    })
                  );
                }
                return lockRow.apply(tx, args);
              };
            }
            return work(tx);
          },
          ...rest
        );
      };
      let outcome: OperationRunOutcome;
      try {
        outcome = await local(
          list,
          `${FIXTURE_POSTS}.feature`,
          { id: postId },
          ed,
          {
            boundTo: {
              planId: planned.plan.id,
              fingerprint: planned.plan.fingerprint,
            },
          }
        );
      } finally {
        adapter.transaction = opened;
      }
      // The instrument reached the window: the competing save ran there.
      expect(reached).toBe(true);
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(outcome)).toBe("OPERATION_STOPPED_AT_CHANGED_TARGET");
      expect(outcome.plan?.target).toMatchObject({
        title: "Edited in the window",
      });
      expect(outcome.plan?.fingerprint).not.toBe(planned.plan.fingerprint);
      expect(await postOf(n, postId)).toEqual({
        title: "Edited in the window",
        state: "draft",
      });
    }
  );

  it("gives a stub site door the same results and the same permission checks as the local door", async () => {
    const { n, adapter, list, postId } = await install(dialect);
    /** Ed through a door's own caller, recording each permission asked. */
    function recordingEd(door: string, checks: string[]): RunCaller {
      const inner = localCaller(adapter, gateOf("ed", "Ed"), CONFIG);
      if (inner.kind !== "person") throw new Error("no person");
      return {
        ...inner,
        holds: async permission => {
          checks.push(`${door}:${permission}`);
          return inner.holds(permission);
        },
      };
    }
    // The site door's own approval rules are not built: this stub lets every
    // run go ahead, so the two doors differ only in the door itself.
    const siteRules: ApprovalDecider = {
      decide: () => Promise.resolve({ kind: "run" }),
    };
    /** The stub site door: its own caller, and only the list's `run`. */
    const siteDoor = (operation: string, input: unknown, checks: string[]) =>
      list.run(
        { operation, input, door: "site", caller: recordingEd("site", checks) },
        { activity: NO_ROWS, approval: siteRules, site: LOCAL_SITE }
      );

    const results: Record<"local" | "site", unknown[]> = {
      local: [],
      site: [],
    };
    const checks: Record<"local" | "site", string[]> = { local: [], site: [] };
    for (const door of ["local", "site"] as const) {
      // The same starting point for each door: the post back as it was.
      await n.nextly.update({
        collection: FIXTURE_POSTS,
        id: postId,
        data: { state: "draft", _overwrite: true },
      });
      for (const [operation, input] of [
        [`${FIXTURE_POSTS}.list`, {}],
        [`${FIXTURE_POSTS}.create`, { title: `By ${door}` }],
        [`${FIXTURE_POSTS}.feature`, { id: postId }],
        ["fixture-people.list", {}],
      ] as const) {
        const outcome =
          door === "local"
            ? await list.run(
                {
                  operation,
                  input,
                  door: "local",
                  caller: recordingEd("local", checks.local),
                },
                {
                  activity: NO_ROWS,
                  approval: LOCAL_AND_DEPLOY_APPROVALS,
                  site: LOCAL_SITE,
                }
              )
            : await siteDoor(operation, input, checks.site);
        results[door].push({
          operation,
          status: outcome.status,
          exitCode: outcome.exitCode,
          code: codeOf(outcome) ?? null,
          // The created post's title names its door: compared without it.
          result:
            operation === `${FIXTURE_POSTS}.create` ? null : outcome.result,
        });
      }
    }
    // Ed lacks `create-fixture-posts` and `read-users`: refused on both doors alike.
    expect(results.site).toEqual(results.local);
    expect(results.local.map(r => (r as { status: string }).status)).toEqual([
      "done",
      "refused",
      "done",
      "refused",
    ]);
    expect(checks.site.map(c => c.replace("site:", ""))).toEqual(
      checks.local.map(c => c.replace("local:", ""))
    );
    expect(checks.local).toEqual([
      `local:read-${FIXTURE_POSTS}`,
      `local:create-${FIXTURE_POSTS}`,
      `local:update-${FIXTURE_POSTS}`,
      "local:read-users",
    ]);
  });
});
