/**
 * The Activity log row of an operation's run, through the `local` door, read
 * back from the database on every configured dialect:
 * - a draft write that ran gives one row: the person, the door `local` as
 *   its attribution, the operation, the plan's ID, `done`, `draft`;
 * - a change refused for a permission the person lacks gives a `refused`
 *   row with no plan, and the refusal's code;
 * - a run bound to a plan whose entry changed since gives an `out-of-date`
 *   row naming the fresh plan, not the one it was bound to;
 * - a run whose write fails gives a `failed` row, written after the owning
 *   service rolled the write back: the entry and its own row are gone, the
 *   run's row stays;
 * - a read and a dry run give none.
 *
 * What separates a correct writer from a plausible broken one: rows for
 * successes only (the refusals find none), rows for reads or dry runs (the
 * last case finds some), the door stored as the list spells it, or as a fact
 * (the attribution column says `local`, the facts hold no door), the plan
 * dropped or the bound one recorded (the IDs are compared), and a failed
 * run's row written inside the transaction that rolled back (it is gone).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { CliError } from "../../cli/errors/cli-error";
import {
  readerOf,
  session,
} from "../../domains/audit/__tests__/activity-log-viewers";
import { csvHeader, csvRecord } from "../../domains/audit/activity-export-csv";
import { listActivityLog } from "../../domains/audit/activity-log-read";
import { parseActivityLogQuery } from "../../domains/audit/activity-log-query";
import type { GateAnswer } from "../../cli/local-owner/setup-only";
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
import { ActivityLogService } from "../../services/dashboard/activity-log-service";
import { assembleOperationList, type OperationList } from "../list";
import {
  OPERATION_RUN_ACTIVITY_COLLECTION,
  SITE_ACTIVITY_LOG,
} from "../run/activity";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../run/approval";
import { localCaller } from "../run/local-door";
import { LOCAL_SITE } from "../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../run/request";

import {
  FIXTURE_COLLECTIONS,
  FIXTURE_POSTS,
  localFixtures,
} from "./local-door-fixtures";

const CONFIG = { collections: FIXTURE_COLLECTIONS };

/** An `activity_log` row as read back. */
interface ActivityRow {
  userId: string | null;
  action: string;
  collection: string;
  entryId: string | null;
  entryTitle: string | null;
  subjectKind: string | null;
  door: string | null;
  metadata: unknown;
}

let t: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await t?.destroy();
  t = undefined;
});

/** The gate's answer for a person it settled. */
function gateOf(id: string, name: string): GateAnswer {
  return {
    kind: "person",
    person: {
      kind: "person",
      userId: id,
      email: `${id}@example.test`,
      name,
      role: "",
      chosen: false,
    },
  };
}

/**
 * A site with Ada, a super-admin, and Ed, an editor who may read and update
 * the posts and nothing more; one post, "Spring menu"; and the operations.
 */
async function install(dialect: TestDialect) {
  t = await createTestNextly({ dialect, collections: FIXTURE_COLLECTIONS });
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
    ])
  );
  const post = await n.nextly.create({
    collection: FIXTURE_POSTS,
    data: { title: "Spring menu", state: "draft" },
  });
  const fixtures = localFixtures();
  const list = await assembleOperationList({ core: Object.values(fixtures) });
  const adapter = adapterOf(n);
  return {
    n,
    list,
    fixtures,
    postId: String((post.item as { id: unknown }).id),
    ada: localCaller(adapter, gateOf("ada", "Ada"), CONFIG),
    ed: localCaller(adapter, gateOf("ed", "Ed"), CONFIG),
  };
}

/** A run through the local door, recorded in the site's Activity log. */
function local(
  list: OperationList,
  operation: string,
  input: unknown,
  caller: RunCaller,
  extra: {
    dryRun?: boolean;
    boundTo?: { planId: string; fingerprint: string };
  } = {}
): Promise<OperationRunOutcome> {
  return list.run(
    { operation, input, door: "local", caller, ...extra },
    {
      activity: SITE_ACTIVITY_LOG,
      approval: LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
    }
  );
}

async function activityRows(n: TestNextly): Promise<ActivityRow[]> {
  return n.adapter.select<ActivityRow>("activity_log");
}

/** The operation runs' rows, oldest first as written. */
async function runRows(n: TestNextly): Promise<ActivityRow[]> {
  return (await activityRows(n)).filter(
    row => row.collection === OPERATION_RUN_ACTIVITY_COLLECTION
  );
}

function factsOf(row: ActivityRow | undefined): Record<string, unknown> {
  const metadata = row?.metadata;
  if (typeof metadata === "string") {
    return JSON.parse(metadata) as Record<string, unknown>;
  }
  return (metadata as Record<string, unknown> | null) ?? {};
}

async function postTitles(n: TestNextly): Promise<string[]> {
  return (await n.nextly.find({ collection: FIXTURE_POSTS })).items.map(item =>
    String((item as { title: unknown }).title)
  );
}

function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

describe.each(getConfiguredTestDialects())(
  "an operation run's Activity log row (%s)",
  dialect => {
    it("records a draft write: the person, the door local, the plan, done, draft", async () => {
      const { n, list, fixtures, ada } = await install(dialect);
      const outcome = await local(
        list,
        fixtures.create.id,
        { title: "Summer menu" },
        ada
      );
      expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
      const rows = await runRows(n);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        userId: "ada",
        action: "run",
        collection: "operation-runs",
        subjectKind: "settings",
        entryId: fixtures.create.id,
        door: "local",
      });
      expect(factsOf(rows[0])).toEqual({
        operation: fixtures.create.id,
        plan: outcome.plan?.id,
        outcome: "done",
        level: "draft",
      });
      // The input is a value: no row keeps it.
      expect(JSON.stringify(rows)).not.toContain("Summer menu");

      // Read back through the Activity log, the row is a run of the
      // operation named by its command words, and its export says "Ran".
      const page = await listActivityLog(
        n.adapter,
        { auth: session("ada"), caller: readerOf("ada") },
        parseActivityLogQuery(new URLSearchParams(), {
          aiOff: false,
          pluginFilters: [],
        })
      );
      const item = page.items.find(
        shown =>
          shown.target?.kind === "settings" &&
          shown.target.slug === "operation-runs"
      );
      if (item === undefined) throw new Error("the run's row was not read");
      expect(item.what.action).toBe("run");
      expect(item.target).toMatchObject({ label: "fixture-posts create" });
      const header = csvHeader(false).split(",");
      const cells = csvRecord(item, false).split(",");
      expect(cells[header.indexOf(`"Action"`)]).toBe(`"Ran"`);
    });

    it("records a change refused for a missing permission, with no plan and the refusal's code", async () => {
      const { n, list, fixtures, ed } = await install(dialect);
      const outcome = await local(
        list,
        fixtures.settings.id,
        { title: "Corner" },
        ed
      );
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(outcome)).toBe("ACTING_PERSON_NOT_PERMITTED");
      const rows = await runRows(n);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ userId: "ed", door: "local" });
      expect(factsOf(rows[0])).toEqual({
        operation: fixtures.settings.id,
        plan: null,
        outcome: "refused",
        level: "change",
        reason: "ACTING_PERSON_NOT_PERMITTED",
      });
      expect(await postTitles(n)).toEqual(["Spring menu"]);
    });

    it("records a run bound to a changed plan as out of date, naming the fresh plan", async () => {
      const { n, list, fixtures, postId, ed } = await install(dialect);
      const planned = await local(
        list,
        fixtures.feature.id,
        { id: postId },
        ed,
        {
          dryRun: true,
        }
      );
      const first = planned.plan;
      if (first === undefined) throw new Error("no plan");
      await n.nextly.update({
        collection: FIXTURE_POSTS,
        id: postId,
        data: { title: "Spring menu, edited", _overwrite: true },
      });
      const outcome = await local(
        list,
        fixtures.feature.id,
        { id: postId },
        ed,
        {
          boundTo: { planId: first.id, fingerprint: first.fingerprint },
        }
      );
      expect(codeOf(outcome)).toBe("OPERATION_PLAN_CHANGED");
      const fresh = outcome.plan;
      if (fresh === undefined) throw new Error("no fresh plan");
      expect(fresh.id).not.toBe(first.id);
      // The dry run left no row; the bound run left this one.
      const rows = await runRows(n);
      expect(rows).toHaveLength(1);
      expect(factsOf(rows[0])).toEqual({
        operation: fixtures.feature.id,
        plan: fresh.id,
        outcome: "out-of-date",
        level: "change",
        reason: "OPERATION_PLAN_CHANGED",
      });
    });

    it("records a failed run after its write rolled back: the entry and its own row are gone, the run's row stays", async () => {
      const { n, list, fixtures, ada } = await install(dialect);
      const before = (await activityRows(n)).length;
      // The entry's own activity row, written inside the collection
      // service's transaction with the entry, fails once: the service rolls
      // the entry back with it, and the run fails.
      const inTx = vi
        .spyOn(ActivityLogService.prototype, "logActivityInTx")
        .mockRejectedValueOnce(new Error("activity table unavailable"));
      const outcome = await local(
        list,
        fixtures.create.id,
        { title: "Rolled back" },
        ada
      );
      // The instrument reached the service's transaction.
      expect(inTx).toHaveBeenCalled();
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(await postTitles(n)).toEqual(["Spring menu"]);
      const after = await activityRows(n);
      // The only row the run left is its own.
      expect(after).toHaveLength(before + 1);
      const rows = await runRows(n);
      expect(rows).toHaveLength(1);
      expect(factsOf(rows[0])).toMatchObject({
        operation: fixtures.create.id,
        plan: outcome.plan?.id,
        outcome: "failed",
        level: "draft",
      });
      expect(factsOf(rows[0]).reason).toEqual(expect.any(String));
      expect(JSON.stringify(rows)).not.toContain("activity table unavailable");
    });

    it("records no row for a read, nor for a dry run, planned or refused", async () => {
      const { n, list, fixtures, ada, ed } = await install(dialect);
      const read = await local(list, fixtures.list.id, {}, ada);
      expect(read).toMatchObject({ status: "done" });
      const dry = await local(
        list,
        fixtures.create.id,
        { title: "Not made" },
        ada,
        { dryRun: true }
      );
      expect(dry).toMatchObject({ status: "planned" });
      // Ed lacks the create permission: his dry run is refused, still unrecorded.
      const refusedDry = await local(
        list,
        fixtures.create.id,
        { title: "Not made" },
        ed,
        { dryRun: true }
      );
      expect(refusedDry).toMatchObject({ status: "refused", exitCode: 2 });
      expect(await runRows(n)).toEqual([]);
      // The control: the same write, run for real, is recorded.
      await local(list, fixtures.create.id, { title: "Made" }, ada);
      expect(await runRows(n)).toHaveLength(1);
    });
  }
);
