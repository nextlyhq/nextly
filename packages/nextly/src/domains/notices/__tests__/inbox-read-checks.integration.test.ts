/**
 * What a read of the Inbox asks of the alert kinds, against a real database,
 * on every configured dialect. Every screen of the admin reads the Inbox's
 * counts, so what a read costs is paid on every screen.
 *
 * - A kind's check runs at most once per `ALERT_CHECK_FRESH_MS` on an
 *   install: reads in between take the alerts as it left them, and the first
 *   read after that time checks again. A check that fails is not kept, and
 *   reads arriving while one runs wait for it rather than starting another.
 * - In one read, scheduled work's check and fixed-check share one answer when
 *   it finds the problem standing, so the queue is read once, not twice,
 *   while its alert is open. An answer of "fixed" is never reused: one read
 *   before the open alerts' write times may be older than an alert written
 *   since.
 * - Recording an alert for its audience walks the roles holding its
 *   permission once, and answers each person against those same roles.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { recordStatements } from "../../../__tests__/helpers/record-statements";
import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { consoleLogger } from "../../../shared/types";
import {
  EMAIL_NOT_SENDING_NOTICE,
  type EmailNotSendingNoticeData,
} from "../../email/email-not-sending";
import { JOBS_LAST_PASS_STARTED_AT_KEY } from "../../health/scheduled-work-times";
import { JobsRepository } from "../../jobs/jobs-repository";
import { MetaService } from "../../meta/services/meta-service";
import { createWorkScope } from "../../widgets/batch-scope";
import type { WidgetScope } from "../../widgets/widget-scope";
import {
  ALERT_CHECK_FRESH_MS,
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
} from "../notice-kinds";
import {
  checkAlertsOnEveryReadForTests,
  type NoticesService,
} from "../notices-service";
import {
  SCHEDULED_WORK_NOTICE,
  SCHEDULED_WORK_SUBJECT,
} from "../scheduled-work-notice";

let current: TestNextly | undefined;
/** What the test kind's check does when it runs; counted as it is asked. */
let onCheck: (read?: WidgetScope) => Promise<void> = () => Promise.resolve();
let checks = 0;

afterEach(async () => {
  vi.useRealTimers();
  checkAlertsOnEveryReadForTests(false);
  await current?.destroy();
  current = undefined;
  // The test kind goes; core's kinds are registered again by the next boot.
  clearNoticeKindsForTests();
  onCheck = () => Promise.resolve();
  checks = 0;
});

/** An alert kind whose problem only a read finds, counting its checks. */
const foundByReading = defineNoticeKind({
  key: "test.found-by-reading",
  intent: "operational",
  label: "Found by reading",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: data.title }),
  check: async read => {
    checks += 1;
    await onCheck(read);
  },
});

/** A site with one super admin, the reader, and the test kind registered. */
async function site(dialect: TestDialect): Promise<{
  t: TestNextly;
  notices: NoticesService;
  admin: string;
}> {
  const t = await createTestNextly({
    dialect,
    collections: [
      defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
    ],
  });
  current = t;
  registerNoticeKind(foundByReading);
  return {
    t,
    notices: container.get<NoticesService>("noticesService"),
    admin: await superAdminUser(t, "admin-1"),
  };
}

/** Scheduled work stopped an hour ago, with a job waiting for 20 minutes. */
async function workStopped(t: TestNextly): Promise<void> {
  const now = Date.now();
  await new MetaService(t.adapter, consoleLogger).set(
    JOBS_LAST_PASS_STARTED_AT_KEY,
    new Date(now - 60 * 60_000).toISOString()
  );
  await new JobsRepository(t.adapter).enqueue({
    slug: "test-task",
    input: {},
    runAt: null,
    runAsUserId: null,
    dedupeKey: null,
    now: new Date(now - 20 * 60_000),
  });
}

/** The statements `work` sends whose text matches `pattern`. */
async function statementsMatching(
  t: TestNextly,
  dialect: TestDialect,
  pattern: RegExp,
  work: () => Promise<unknown>
): Promise<string[]> {
  const recorder = await recordStatements(t.adapter, dialect);
  try {
    await work();
  } finally {
    recorder.uninstall();
  }
  return recorder.calls
    .map(call => call.text)
    .filter(statement => pattern.test(statement));
}

describe.each(getConfiguredTestDialects())(
  "a read of the Inbox (%s)",
  (dialect: TestDialect) => {
    it("checks a kind once per interval, however many screens read it", async () => {
      // Only the clock: the database's own timers keep running.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-14T09:00:00.000Z"));
      const { notices, admin } = await site(dialect);

      await notices.counts(admin);
      await notices.counts(admin);
      vi.setSystemTime(Date.now() + ALERT_CHECK_FRESH_MS - 1);
      await notices.counts(admin);
      expect(checks).toBe(1);

      // Once the interval has passed, the next read checks again.
      vi.setSystemTime(Date.now() + 1);
      await notices.counts(admin);
      expect(checks).toBe(2);
    });

    it("checks again on the next read after a check that failed", async () => {
      const { notices, admin } = await site(dialect);
      onCheck = () => Promise.reject(new Error("store unavailable"));

      // The read goes on with the alerts as they stand.
      await expect(notices.counts(admin)).resolves.toBeDefined();
      onCheck = () => Promise.resolve();
      await notices.counts(admin);
      expect(checks).toBe(2);
      // A check that ended well is kept, as ever.
      await notices.counts(admin);
      expect(checks).toBe(2);
    });

    it("has reads arriving while a check runs wait for that one", async () => {
      const { notices, admin } = await site(dialect);
      // A first read checks every kind, and the test kind's check fails, so
      // it alone is due again: the next reads reach it with no statement
      // sent on the way, each one step behind the other.
      onCheck = () => Promise.reject(new Error("not yet"));
      await notices.counts(admin);
      checks = 0;
      const waiting: Array<() => void> = [];
      onCheck = () =>
        new Promise<void>(resolve => {
          waiting.push(resolve);
        });

      // Started together, so the second arrives while the first's check runs.
      const reads = [notices.counts(admin), notices.counts(admin)];
      await vi.waitFor(() => expect(checks).toBeGreaterThan(0));
      for (const resolve of waiting) resolve();
      await Promise.all(reads);

      expect(checks).toBe(1);
    });

    it("hands each kind a view of the read's shared work of its own", async () => {
      checkAlertsOnEveryReadForTests(true);
      const { notices, admin } = await site(dialect);
      // The test kind's check keeps an answer under a key in its view.
      onCheck = async read => {
        await read?.getOrCompute("shared-key", () =>
          Promise.resolve("the checked kind's")
        );
      };
      let seen: string | undefined;
      const other = defineNoticeKind({
        key: "test.other-kind",
        intent: "operational",
        label: "Another kind",
        subjectType: "other-thing",
        data: z.object({ title: z.string() }),
        render: data => ({ title: data.title }),
        resolve: async (_ids, read) => {
          seen = await read?.getOrCompute("shared-key", () =>
            Promise.resolve("its own")
          );
          return new Set<string>();
        },
      });
      registerNoticeKind(other);
      // An open alert of the other kind, so its fixed-check is asked.
      await notices.record({
        kind: other,
        userId: admin,
        subjectId: "one",
        occurrence: "one",
        data: { title: "Open" },
        actor: null,
      });
      await notices.counts(admin);

      expect(checks).toBeGreaterThan(0);
      expect(seen).toBe("its own");
    });

    it("reads scheduled work once in a read that finds its alert open", async () => {
      checkAlertsOnEveryReadForTests(true);
      const { t, notices, admin } = await site(dialect);
      await workStopped(t);
      // The first read opens the alert; the one measured both checks the
      // problem and asks whether the open alert is fixed.
      await notices.counts(admin);

      const queueReads = await statementsMatching(
        t,
        dialect,
        /\bfrom\s+["`]?nextly_jobs["`]?/i,
        () => notices.counts(admin)
      );

      expect(queueReads).toHaveLength(1);
      // The fixed-check was asked, and left the alert open.
      expect((await notices.counts(admin)).critical).toBe(0);
      const open = await t.adapter.select<{ id: string }>(NOTICES_TABLE, {
        columns: ["id"],
        where: {
          and: [
            { column: "kind", op: "=", value: SCHEDULED_WORK_NOTICE.key },
            { column: "resolvedAt", op: "IS NULL" },
          ],
        },
      });
      expect(open).toHaveLength(1);
    });

    it("never closes the alert on a reused answer of fixed, read before the alert's write time", async () => {
      const { t } = await site(dialect);
      await workStopped(t);
      // A read whose check found scheduled work fine, before it stopped.
      const read = createWorkScope();
      await read.getOrCompute("scheduled-work:answer", () =>
        Promise.resolve("none")
      );

      const fixed = await SCHEDULED_WORK_NOTICE.resolve?.(
        [SCHEDULED_WORK_SUBJECT],
        read
      );

      // Read again, it is not running: nothing is fixed.
      expect([...(fixed ?? [])]).toEqual([]);
    });

    // The email alert asks two permissions, "Receive system alerts" and the
    // email settings' read: the roles holding each are walked once, two walks
    // for three people, never one per person.
    it("walks the roles holding each of an alert's permissions once when recording it for everyone", async () => {
      const { t, notices } = await site(dialect);
      await superAdminUser(t, "admin-2");
      await superAdminUser(t, "admin-3");

      const walks = await statementsMatching(
        t,
        dialect,
        /\bfrom\s+["`]?role_inherits["`]?/i,
        () =>
          notices.recordForAudience<EmailNotSendingNoticeData>({
            kind: EMAIL_NOT_SENDING_NOTICE,
            subjectId: "email-sending",
            occurrence: "2026-12-14T00:00:00.000Z",
            data: { band: "some", since: "2026-12-14T00:00:00.000Z" },
            actor: null,
          })
      );

      expect(walks).toHaveLength(2);
      // Everyone holding the permissions still received it.
      const rows = await t.adapter.select<{ userId: string }>(NOTICES_TABLE, {
        columns: ["userId"],
        where: {
          and: [
            { column: "kind", op: "=", value: EMAIL_NOT_SENDING_NOTICE.key },
          ],
        },
      });
      expect(rows.map(row => row.userId).sort()).toEqual([
        "admin-1",
        "admin-2",
        "admin-3",
      ]);
    });

    it("refuses a group read without its kind before checking any alert", async () => {
      const { notices, admin } = await site(dialect);

      await expect(
        notices.find({ userId: admin, group: "some-group" })
      ).rejects.toThrow("A group is read with its kind.");
      await expect(
        notices.count({ userId: admin, group: "some-group" })
      ).rejects.toThrow("A group is read with its kind.");
      expect(checks).toBe(0);
    });

    it.each(["find", "count"] as const)(
      "shows, in %s, the first alert a read's own check records, of a kind with a visible of its own",
      async read => {
        const { notices, admin } = await site(dialect);
        // A kind that narrows who sees it, and whose problem only a read
        // finds: the person holds none of it until this read's check
        // records one for them.
        const narrowed = defineNoticeKind({
          key: "test.found-and-narrowed",
          intent: "operational",
          label: "Found and narrowed",
          subjectType: "narrowed-thing",
          data: z.object({ title: z.string() }),
          render: data => ({ title: data.title }),
          visible: () => Promise.resolve(true),
          check: async () => {
            await notices.record({
              kind: narrowed,
              userId: admin,
              subjectId: "one",
              occurrence: "one",
              data: { title: "Found on reading" },
              actor: null,
            });
          },
        });
        registerNoticeKind(narrowed);

        const shown =
          read === "find"
            ? (await notices.find({ userId: admin, tab: "alerts" })).total
            : await notices.count({ userId: admin, tab: "alerts" });

        expect(shown).toBe(1);
        // The counts, settled first, agree with it.
        expect((await notices.counts(admin)).alerts).toBe(1);
      }
    );
  }
);
