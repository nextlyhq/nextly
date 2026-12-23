/**
 * `nextly versions list|restore` through the run path's `local` door, on every configured
 * dialect, as the command line runs them: a person signed in, the operation reaching the site only
 * through the handle the door gives.
 *
 * - a published entry's versions listed, newest first; one restored: the published version is
 *   unchanged and the entry's draft holds that version's values;
 * - a dry run of a restore changes nothing;
 * - each is judged on the collection its input names: a person without `read-<collection>` is
 *   refused the list, and one without `update-<collection>` the restore, the exact permission
 *   named, with nothing changed.
 *
 * What separates a correct operation from a plausible broken one: a restore that publishes (the
 * live title would change), one that writes the published row in place (the same), a dry run that
 * restores and reports afterwards (the draft would move), and a check of one fixed permission
 * instead of the collection's (the reader without `update-<collection>` would get through, or the
 * refusal would name some other permission).
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  account,
  adapterOf,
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

/** A collection that keeps drafts and their history. */
const POSTS = "version-op-posts";

const COLLECTIONS = [
  defineCollection({
    slug: POSTS,
    dbName: "verop_posts",
    status: true,
    versions: { drafts: true },
    fields: [text({ name: "title" })],
  }),
];

const CONFIG = { collections: COLLECTIONS };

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
 * A site with Ada, a super-admin; Ed, who may read posts but not update them; Bo, who may do
 * neither; one post published as "Spring menu" and published again as "Summer menu"; and core's
 * operations.
 */
async function install(dialect: TestDialect) {
  t = await createTestNextly({ dialect, collections: COLLECTIONS });
  const n = t;
  await account(n, "ada", "Ada", minute(1));
  await makeSuperAdmin(n, "ada");
  await account(n, "ed", "Ed", minute(2));
  await giveRole(n, "ed", await role(n, "post-reader", [["read", POSTS]]));
  await account(n, "bo", "Bo", minute(3));
  const made = await n.nextly.create({
    collection: POSTS,
    data: { title: "Spring menu", status: "published" },
  });
  const id = String((made.item as { id: unknown }).id);
  await n.nextly.update({
    collection: POSTS,
    id,
    // Trusted set-up: it replaces what is stored rather than naming the version it read.
    data: { title: "Summer menu", status: "published", _overwrite: true },
  });
  const list = await assembleOperationList({ core: [...CORE_OPERATIONS] });
  const adapter = adapterOf(n);
  return {
    n,
    list,
    id,
    ada: localCaller(adapter, gateOf("ada", "Ada"), CONFIG),
    ed: localCaller(adapter, gateOf("ed", "Ed"), CONFIG),
    bo: localCaller(adapter, gateOf("bo", "Bo"), CONFIG),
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

/** The post as a visitor's read serves it: what is published. */
async function liveTitle(n: TestNextly, id: string): Promise<unknown> {
  const entry = (await n.nextly.findByID({
    collection: POSTS,
    id,
    overrideAccess: true,
  })) as Record<string, unknown>;
  return entry.title;
}

/** The post as its editor reads it: the working draft over what is published. */
async function draftTitle(n: TestNextly, id: string): Promise<unknown> {
  const entry = (await n.nextly.findByID({
    collection: POSTS,
    id,
    draft: true,
    status: "all",
    overrideAccess: true,
  } as never)) as Record<string, unknown>;
  return entry.title;
}

/** The post's stored lifecycle, read as trusted test code. */
async function storedStatus(n: TestNextly, id: string): Promise<unknown> {
  const row = await n.adapter.selectOne<{ status?: string }>("dc_verop_posts", {
    where: { and: [{ column: "id", op: "=", value: id }] },
  });
  return row?.status;
}

/** The number of the version whose values hold `title`, read as trusted test code. */
async function versionHolding(
  n: TestNextly,
  id: string,
  title: string
): Promise<number> {
  const { items } = await n.nextly.versions.list({
    collection: POSTS,
    id,
    overrideAccess: true,
  });
  for (const meta of items) {
    if (meta.versionNo === null) continue;
    const version = await n.nextly.versions.get({
      collection: POSTS,
      id,
      versionNo: meta.versionNo,
      overrideAccess: true,
    });
    if ((version.snapshot as { title?: unknown } | null)?.title === title) {
      return meta.versionNo;
    }
  }
  throw new Error(`no version holds "${title}"`);
}

interface VersionResult {
  number: number | null;
  status: string;
  createdAt: string;
}

describe.each(getConfiguredTestDialects())(
  "the versions commands (%s)",
  dialect => {
    it("list a published entry's versions newest first, and restore one into its draft, never publishing", async () => {
      const { n, list, id, ada } = await install(dialect);

      const listed = resultOf<{ items: VersionResult[] }>(
        await local(list, "versions.list", { collection: POSTS, id }, ada)
      );
      const numbers = listed.items
        .map(item => item.number)
        .filter((no): no is number => no !== null);
      expect(numbers.length).toBeGreaterThanOrEqual(2);
      expect(numbers).toEqual([...numbers].sort((a, b) => b - a));
      for (const item of listed.items) {
        expect(Number.isNaN(Date.parse(item.createdAt))).toBe(false);
      }

      const older = await versionHolding(n, id, "Spring menu");
      expect(numbers).toContain(older);

      const restored = resultOf<{ restoredFrom: number }>(
        await local(
          list,
          "versions.restore",
          { collection: POSTS, id, version: String(older) },
          ada
        )
      );

      expect(restored.restoredFrom).toBe(older);
      // The draft holds the old values; what is live is the newer version, still published.
      expect(await draftTitle(n, id)).toBe("Spring menu");
      expect(await liveTitle(n, id)).toBe("Summer menu");
      expect(await storedStatus(n, id)).toBe("published");
    });

    it("plans a restore without writing the draft", async () => {
      const { n, list, id, ada } = await install(dialect);
      const older = await versionHolding(n, id, "Spring menu");

      const outcome = await local(
        list,
        "versions.restore",
        { collection: POSTS, id, version: String(older) },
        ada,
        { dryRun: true }
      );

      expect(outcome).toMatchObject({ status: "planned", exitCode: 0 });
      const plan = outcome.plan;
      if (plan === undefined) throw new Error("the dry run made no plan");
      expect(plan.level).toBe("draft");
      expect(plan.steps.join("\n")).toContain(`version ${older}`);
      expect(await draftTitle(n, id)).toBe("Summer menu");
      expect(await liveTitle(n, id)).toBe("Summer menu");
    });

    it("refuses each command to a person without the collection's own permission, naming it exactly", async () => {
      const { n, list, id, ed, bo } = await install(dialect);
      const older = await versionHolding(n, id, "Spring menu");

      // Ed may read posts: the list runs for Ed, the control that Ed is a real, working caller.
      resultOf(
        await local(list, "versions.list", { collection: POSTS, id }, ed)
      );

      for (const [caller, op, input, needs] of [
        [bo, "versions.list", { collection: POSTS, id }, `read-${POSTS}`],
        [
          ed,
          "versions.restore",
          { collection: POSTS, id, version: String(older) },
          `update-${POSTS}`,
        ],
      ] as const) {
        const outcome = await local(list, op, input, caller);
        expect(outcome, op).toMatchObject({ status: "refused", exitCode: 2 });
        expect(outcome.error, op).toBeInstanceOf(CliError);
        const error = outcome.error as CliError;
        expect(error.code, op).toBe("ACTING_PERSON_NOT_PERMITTED");
        expect(error.what, op).toContain(`it needs \`${needs}\`.`);
      }
      expect(await draftTitle(n, id)).toBe("Summer menu");
      expect(await liveTitle(n, id)).toBe("Summer menu");
    });
  }
);
