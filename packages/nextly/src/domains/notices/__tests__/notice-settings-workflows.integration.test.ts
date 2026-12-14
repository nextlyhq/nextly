/**
 * A workflow notice's email goes only when the site's switch for its trigger
 * and the person's own Email are both on, and a person's settings say when the
 * site has turned it off: in every workflow, or in some of them.
 *
 * The site's switch is held where the email is queued, and the person's where
 * it is sent, an hour after the move; the email is sent through a capturing
 * provider, so what the person would receive is read as the provider was
 * handed it.
 *
 * Runs on every configured dialect.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import { WORKFLOW_SETTINGS_TABLE } from "../../../schemas/workflow-settings";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { defineEmailProvider } from "../../email/provider-definition";
import type { EmailProviderAdapter } from "../../email/types";
import type { JobRegistry } from "../../jobs/job-registry";
import { runJobsPass } from "../../jobs/jobs-runner";
import { workflowDefinitionHash } from "../../workflows/hash";
import { registeredWorkflows } from "../../workflows/registry";
import { takeWorkflowStep } from "../../workflows/steps";
import {
  writeWorkflowSettings,
  type WorkflowSettings,
} from "../../workflows/workflow-settings-repository";
import {
  bootSteps,
  entry,
  partOf,
  person,
  seedState,
  stateDb,
  stateOf,
  versionOf,
} from "../../workflows/__tests__/helpers/step-harness";
import { editorial } from "../../workflows/__tests__/helpers/step-workflows";
import { NOTICE_EMAIL_UNREAD_DELAY_MS } from "../notice-email";
import type { NoticesService } from "../notices-service";

const EDITORIAL = workflowDefinitionHash(editorial);

const sent: Array<Parameters<EmailProviderAdapter["send"]>[0]> = [];
let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  sent.length = 0;
});

const capturing = defineEmailProvider<Record<string, never>>({
  type: "capturing-notice-settings",
  label: "Capturing",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    send: async options => {
      sent.push(options);
      return { success: true, messageId: "captured" };
    },
  }),
});

/** The step install, with email set up. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  const n = await bootSteps(
    dialect,
    [
      definePlugin({
        name: "mailer",
        version: "1.0.0",
        nextly: ">=0.0.0",
        contributes: { emailProviders: [capturing] },
      } as never),
    ],
    // A table prefix of this file's own, so its tables are never another file's.
    { tablePrefix: "nsw_" }
  );
  t = n;
  await n.nextly.emailProviders.create({
    data: {
      name: "Capturing",
      type: "capturing-notice-settings",
      fromEmail: "provider@example.com",
      configuration: {},
      isDefault: true,
    },
  });
  return n;
}

const app = (): TestNextly => {
  if (!t) throw new Error("not booted");
  return t;
};

const notices = (): NoticesService =>
  app().getService("noticesService") as NoticesService;

const settle = (workflow: string, settings: WorkflowSettings) =>
  writeWorkflowSettings(stateDb(app()), workflow, settings, null, null);

/** Each workflow kind's site switch, as a person's settings report it. */
async function siteSwitches(userId: string): Promise<Record<string, string>> {
  const rows = await notices().settingsOf(userId);
  return Object.fromEntries(
    rows
      .filter(row => row.kind.startsWith("workflows."))
      .map(row => [row.kind, row.siteEmail])
  );
}

/** A Posts document whose English part alice brought into Legal check. */
async function postInLegal(): Promise<string> {
  const post = await entry(app(), "posts");
  await seedState(app(), partOf("posts", post, "en"), "legal", {
    enteredBy: "alice",
    definitionHash: EDITORIAL,
  });
  return post;
}

/** Bob clears a post's English part, which tells alice it was approved. */
async function approve(
  post: string,
  bob: Awaited<ReturnType<typeof person>>
): Promise<void> {
  const state = await stateOf(app(), partOf("posts", post, "en"));
  await takeWorkflowStep(app().adapter, {
    document: { scopeKind: "collection", scopeSlug: "posts", entryId: post },
    step: "clear",
    parts: ["en"],
    seen: [
      {
        part: "en",
        revision: state?.revision ?? 0,
        version: await versionOf(app(), "posts", post, "en"),
      },
    ],
    caller: bob,
  });
}

/**
 * A jobs pass an hour and a minute from now: a workflow notice's email waits
 * an hour for its notice to be read, so only a pass past that hour runs it.
 */
const runJobs = () =>
  runJobsPass(app().adapter, container.get<JobRegistry>("jobRegistry"), {
    retentionMs: null,
    now: () => new Date(Date.now() + NOTICE_EMAIL_UNREAD_DELAY_MS + 60_000),
  });

/** The state of each workflow notice email job, as the jobs table holds it. */
async function emailJobStates(): Promise<string[]> {
  const rows = await app().adapter.select<{ state: unknown }>("nextly_jobs", {
    columns: ["state"],
    where: {
      and: [{ column: "slug", op: "=", value: "workflows:notice-email" }],
    },
  });
  return rows.map(row => String(row.state));
}

describe.each(getConfiguredTestDialects())(
  "workflow emails under the site's switch and the person's (%s)",
  dialect => {
    it("says the site turned a trigger's email off only where every workflow did, and partly where some did", async () => {
      await boot(dialect);
      const alice = await person(app(), "alice", [["read", "posts"]]);
      expect(await siteSwitches(alice.userId)).toEqual({
        "workflows.assigned": "on",
        "workflows.approved": "on",
        "workflows.changes-requested": "on",
      });
      await settle("editorial", { emails: { approved: false } });
      expect((await siteSwitches(alice.userId))["workflows.approved"]).toBe(
        "partly-off"
      );
      // Off in every registered workflow, however many the install has.
      const workflows = registeredWorkflows().map(each => each.workflow.slug);
      expect(workflows.length).toBeGreaterThan(1);
      for (const workflow of workflows) {
        await settle(workflow, { emails: { approved: false } });
      }
      expect(await siteSwitches(alice.userId)).toEqual({
        "workflows.assigned": "on",
        "workflows.approved": "off",
        "workflows.changes-requested": "on",
      });
    });

    it("reads every workflow's switches in one query, however many workflows there are", async () => {
      await boot(dialect);
      const alice = await person(app(), "alice", [["read", "posts"]]);
      expect(registeredWorkflows().length).toBeGreaterThan(1);
      const adapter = container.get<{
        select: (...args: unknown[]) => unknown;
      }>("adapter");
      const select = vi.spyOn(adapter, "select");
      try {
        await siteSwitches(alice.userId);
        const reads = select.mock.calls.filter(
          ([table]) => table === WORKFLOW_SETTINGS_TABLE
        );
        expect(reads).toHaveLength(1);
      } finally {
        select.mockRestore();
      }
    });

    it("sends the email only when the person's Email is on as well as the site's", async () => {
      await boot(dialect);
      const alice = await person(app(), "alice", [
        ["read", "posts"],
        ["update", "posts"],
      ]);
      const bob = await person(app(), "bob", [
        ["read", "posts"],
        ["sign-off", "posts"],
      ]);
      // The site's switch is on; alice's own Email for approvals is off.
      await notices().updateSetting(alice.userId, "workflows.approved", {
        email: false,
      });
      await approve(await postInLegal(), bob);
      await runJobs();
      // Positive control: the email's job ran, so nothing sent is its answer.
      expect(await emailJobStates()).toEqual(["done"]);
      expect(sent).toEqual([]);

      // Both on: the next approval's email is sent.
      await notices().updateSetting(alice.userId, "workflows.approved", {
        email: true,
      });
      await approve(await postInLegal(), bob);
      await runJobs();
      expect(sent).toHaveLength(1);
      expect(sent[0]?.to).toBe("alice@example.test");
    });
  }
);
