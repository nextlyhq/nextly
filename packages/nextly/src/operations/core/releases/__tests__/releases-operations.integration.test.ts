/**
 * `nextly releases list|get|create|add|schedule|publish` through the run path's `local` door, on
 * every configured dialect, as the command line runs them: a person signed in, the operation
 * reaching the site only through the handle the door gives.
 *
 * - a release created, two entries added, read back, scheduled and published: both entries are
 *   live afterwards, written by the releases service the admin uses;
 * - a dry run of `releases publish` names the entry the release's readiness check stops, and
 *   changes nothing;
 * - an author who may assemble releases but not publish them is refused `releases publish`, the
 *   permission named, with nothing published.
 *
 * What separates a correct operation from a plausible broken one: a publish made some other way
 * than the releases service (the stored rows would not be written as each member's author), a
 * dry run that runs the release and reports afterwards (the entries would be live), and a publish
 * judged on the wrong permission (the author who lacks it would get through).
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  account,
  adapterOf,
  deactivate,
  makeSuperAdmin,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import { CliError } from "../../../../cli/errors/cli-error";
import type { ResolvedPerson } from "../../../../cli/local-owner/person";
import type { GateAnswer } from "../../../../cli/local-owner/setup-only";
import { defineCollection } from "../../../../collections/config/define-collection";
import { text } from "../../../../collections/fields";
import {
  giveRole,
  role,
} from "../../../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { NO_ROWS } from "../../../__tests__/run-fixtures";
import { CORE_OPERATIONS } from "../..";
import { assembleOperationList, type OperationList } from "../../../list";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../../../run/approval";
import { localCaller } from "../../../run/local-door";
import { LOCAL_SITE } from "../../../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../../../run/request";

/** A collection that keeps drafts, so a release can put its entries live. */
const POSTS = "release-op-posts";

const COLLECTIONS = [
  defineCollection({
    slug: POSTS,
    dbName: "relop_posts",
    status: true,
    fields: [text({ name: "title" })],
  }),
];

const CONFIG = { collections: COLLECTIONS };

const DAY = 24 * 60 * 60 * 1000;

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

/** The gate's answer for a person it settled, by their account's id and name. */
function gateOf(id: string, name: string): GateAnswer {
  const person: ResolvedPerson = {
    kind: "person",
    userId: id,
    email: `${id}@example.test`,
    name,
    role: "",
    chosen: false,
  };
  return { kind: "person", person };
}

/**
 * A site with Ada, a super-admin, and Ed, who may read, update and publish posts and read and
 * assemble releases but not publish a release; two draft posts; and core's operations. Adding an
 * entry asks for its author's own publish authority, which Ed holds on posts.
 */
async function install(dialect: TestDialect) {
  t = await createTestNextly({ dialect, collections: COLLECTIONS });
  const n = t;
  await account(n, "ada", "Ada", minute(1));
  await makeSuperAdmin(n, "ada");
  await account(n, "ed", "Ed", minute(2));
  await giveRole(
    n,
    "ed",
    await role(n, "release-assembler", [
      ["read", POSTS],
      ["update", POSTS],
      ["publish", POSTS],
      ["read", "content-releases"],
      ["create", "content-releases"],
    ])
  );
  const draft = async (title: string) => {
    const made = await n.nextly.create({
      collection: POSTS,
      data: { title, status: "draft" },
    });
    return String((made.item as { id: unknown }).id);
  };
  const first = await draft("Spring menu");
  const second = await draft("Summer menu");
  const list = await assembleOperationList({ core: [...CORE_OPERATIONS] });
  const adapter = adapterOf(n);
  return {
    n,
    list,
    first,
    second,
    ada: localCaller(adapter, gateOf("ada", "Ada"), CONFIG),
    ed: localCaller(adapter, gateOf("ed", "Ed"), CONFIG),
  };
}

/** A run of `operation` through the local door, as the command line makes it. */
function local(
  list: OperationList,
  operation: string,
  input: unknown,
  caller: RunCaller,
  extra: { dryRun?: boolean } = {}
): Promise<OperationRunOutcome> {
  return list.run(
    { operation, input, door: "local", caller, ...extra },
    {
      activity: NO_ROWS,
      approval: LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
    }
  );
}

/** The outcome's result, once it is done; a failure names the outcome. */
function resultOf<T>(outcome: OperationRunOutcome): T {
  expect(outcome, JSON.stringify(outcome.error ?? null)).toMatchObject({
    status: "done",
    exitCode: 0,
  });
  return (outcome as { result: T }).result;
}

/** A post's stored lifecycle, read as trusted test code. */
async function statusOf(n: TestNextly, id: string): Promise<unknown> {
  const row = await n.adapter.selectOne<{ status?: string }>("dc_relop_posts", {
    where: { and: [{ column: "id", op: "=", value: id }] },
  });
  return row?.status;
}

/** A release's state, read as trusted test code. */
async function releaseState(n: TestNextly, id: string): Promise<unknown> {
  return (await n.nextly.releases.findByID({ id }))?.state;
}

interface ReleaseResult {
  id: string;
  name: string;
  state: string;
  scheduledAt: string | null;
  timezone: string | null;
}

describe.each(getConfiguredTestDialects())(
  "the releases commands (%s)",
  dialect => {
    it("create a release, add two entries, read it back, schedule it and publish it", async () => {
      const { n, list, first, second, ada } = await install(dialect);

      const created = resultOf<ReleaseResult>(
        await local(list, "releases.create", { name: "QA release" }, ada)
      );
      expect(created).toMatchObject({ name: "QA release", state: "draft" });

      for (const id of [first, second]) {
        resultOf(
          await local(
            list,
            "releases.add",
            { release: created.id, collection: POSTS, ids: [id] },
            ada
          )
        );
      }

      const read = resultOf<{
        id: string;
        entries: { scope: string; slug: string; id: string; action: string }[];
      }>(await local(list, "releases.get", { id: created.id }, ada));
      expect(read.id).toBe(created.id);
      expect(read.entries).toEqual([
        {
          scope: "collection",
          slug: POSTS,
          id: first,
          action: "publish",
          locale: null,
        },
        {
          scope: "collection",
          slug: POSTS,
          id: second,
          action: "publish",
          locale: null,
        },
      ]);

      const listed = resultOf<{ items: { id: string }[] }>(
        await local(list, "releases.list", {}, ada)
      );
      expect(listed.items.map(item => item.id)).toContain(created.id);

      // A week ahead, so only `publish` explains the entries going live today; on the minute, so
      // a dialect that keeps no milliseconds stores the same instant.
      const at = new Date(
        Math.floor((Date.now() + 7 * DAY) / 60_000) * 60_000
      ).toISOString();
      const scheduled = resultOf<ReleaseResult>(
        await local(
          list,
          "releases.schedule",
          { id: created.id, at, timezone: "Europe/Berlin" },
          ada
        )
      );
      expect(scheduled).toMatchObject({
        state: "scheduled",
        timezone: "Europe/Berlin",
      });
      expect(scheduled.scheduledAt).toBe(at);
      expect(await statusOf(n, first)).toBe("draft");

      const published = resultOf<ReleaseResult>(
        await local(list, "releases.publish", { id: created.id }, ada)
      );
      expect(published.state).toBe("published");
      // The stored rows: a release that wrote nothing would still read as done.
      expect(await statusOf(n, first)).toBe("published");
      expect(await statusOf(n, second)).toBe("published");
    });

    it("names the entry the readiness check stops on a dry run of publish, and changes nothing", async () => {
      const { n, list, first, second, ada, ed } = await install(dialect);
      const created = resultOf<ReleaseResult>(
        await local(list, "releases.create", { name: "Launch" }, ada)
      );
      resultOf(
        await local(
          list,
          "releases.add",
          { release: created.id, collection: POSTS, ids: [first] },
          ada
        )
      );
      resultOf(
        await local(
          list,
          "releases.add",
          { release: created.id, collection: POSTS, ids: [second] },
          ed
        )
      );
      // The release would publish Ed's entry as Ed, who is gone: the readiness check stops it,
      // and Ada may still read it, so the plan can name it.
      await deactivate(n, "ed");

      const outcome = await local(
        list,
        "releases.publish",
        { id: created.id },
        ada,
        { dryRun: true }
      );

      expect(outcome).toMatchObject({ status: "planned", exitCode: 0 });
      const plan = outcome.plan;
      if (plan === undefined) throw new Error("the dry run made no plan");
      expect(plan.level).toBe("critical");
      const naming = (id: string) =>
        plan.steps.filter(step => step.includes(id));
      expect(naming(second), plan.steps.join("\n")).toEqual([
        `Stopped: ${POSTS} ${second}, AUTHOR_GONE.`,
      ]);
      // The entry the check passes is named as going live, not as stopped.
      expect(naming(first), plan.steps.join("\n")).toEqual([
        `Goes live: ${POSTS} ${first}.`,
      ]);
      expect(await releaseState(n, created.id)).toBe("draft");
      expect(await statusOf(n, first)).toBe("draft");
      expect(await statusOf(n, second)).toBe("draft");
    });

    it("counts a stopped entry the person can't read, without naming it, on a dry run of publish", async () => {
      const { n, list, first, second, ada } = await install(dialect);
      const created = resultOf<ReleaseResult>(
        await local(list, "releases.create", { name: "Launch" }, ada)
      );
      resultOf(
        await local(
          list,
          "releases.add",
          { release: created.id, collection: POSTS, ids: [first, second] },
          ada
        )
      );
      // Gone after it was added: no one reads it now, so it is counted, never named.
      await n.nextly.delete({ collection: POSTS, id: second });

      const outcome = await local(
        list,
        "releases.publish",
        { id: created.id },
        ada,
        { dryRun: true }
      );

      expect(outcome).toMatchObject({ status: "planned", exitCode: 0 });
      const steps = outcome.plan?.steps ?? [];
      expect(steps.some(step => step.includes(second))).toBe(false);
      expect(steps).toContain(`Stopped: 1 entry in ${POSTS} you may not read.`);
      expect(await statusOf(n, first)).toBe("draft");
    });

    it("plans create and add without making a release or a member", async () => {
      const { n, list, first, ada } = await install(dialect);
      const dryCreate = await local(
        list,
        "releases.create",
        { name: "Not made" },
        ada,
        { dryRun: true }
      );
      expect(dryCreate).toMatchObject({ status: "planned", exitCode: 0 });
      expect((await n.nextly.releases.find({})).items).toEqual([]);

      const created = resultOf<ReleaseResult>(
        await local(list, "releases.create", { name: "Made" }, ada)
      );
      const dryAdd = await local(
        list,
        "releases.add",
        { release: created.id, collection: POSTS, ids: [first] },
        ada,
        { dryRun: true }
      );
      expect(dryAdd).toMatchObject({ status: "planned", exitCode: 0 });
      expect(
        await n.nextly.releases.listMembers({ releaseId: created.id })
      ).toEqual([]);
    });

    it("refuses publish to an author without publish-content-releases, naming it, with nothing published", async () => {
      const { n, list, first, ed } = await install(dialect);
      // Ed may assemble the release: the control that Ed is a real, working caller.
      const created = resultOf<ReleaseResult>(
        await local(list, "releases.create", { name: "Ed's release" }, ed)
      );
      resultOf(
        await local(
          list,
          "releases.add",
          { release: created.id, collection: POSTS, ids: [first] },
          ed
        )
      );

      for (const op of ["releases.publish", "releases.schedule"] as const) {
        const input =
          op === "releases.publish"
            ? { id: created.id }
            : {
                id: created.id,
                at: new Date(Date.now() + DAY).toISOString(),
                timezone: "UTC",
              };
        const outcome = await local(list, op, input, ed);
        expect(outcome, op).toMatchObject({ status: "refused", exitCode: 2 });
        expect(outcome.error, op).toBeInstanceOf(CliError);
        const error = outcome.error as CliError;
        expect(error.code, op).toBe("ACTING_PERSON_NOT_PERMITTED");
        expect(error.what, op).toContain("`publish-content-releases`");
      }
      expect(await releaseState(n, created.id)).toBe("draft");
      expect(await statusOf(n, first)).toBe("draft");
    });
  }
);
