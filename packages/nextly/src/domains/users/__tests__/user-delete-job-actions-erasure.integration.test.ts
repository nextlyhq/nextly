/**
 * Deleting a person erases them from the background jobs they retried or
 * cancelled: each entry naming them keeps its action and time and loses who,
 * while other people's entries and an API key's stay as they were. A
 * deletion that rolls back leaves every entry as it was.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { keptSnapshot } from "../../../__tests__/helpers/kept-snapshot";
import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { runReadsInTransaction } from "../../../shared/lib/read-transaction-scope";
import {
  readPersonActions,
  type JobPersonAction,
} from "../../jobs/job-person-action-record";
import {
  cancelJob,
  installedJobPersonActionDeps,
} from "../../jobs/job-person-actions";
import {
  erasePersonFromJobActions,
  type JobActionsErasureDb,
} from "../../jobs/erase-person-from-job-actions";
import { JobsRepository } from "../../jobs/jobs-repository";
import { jobsTables } from "../../../schemas/jobs";
import { UserMutationService } from "../services/user-mutation-service";

import { makeAdministrator } from "./administrator-fixture";

const silentLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

const AT = "2026-01-01T00:00:00.000Z";

describe.each(getConfiguredTestDialects())(
  "deleting a person erases them from the jobs' person actions (%s)",
  dialect => {
    let handle: TestNextly;
    let users: UserMutationService;
    const tables = getDialectTables(dialect);

    beforeAll(async () => {
      handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      // An administrator already, so the people this suite deletes are not
      // the install's last one.
      const now = new Date();
      await (
        handle.adapter.getDrizzle() as unknown as {
          insert(table: unknown): { values(row: unknown): Promise<unknown> };
        }
      )
        .insert(tables.users)
        .values({
          id: "sentinel",
          email: "sentinel@test.local",
          name: "Sentinel",
          isActive: true,
          createdAt: now,
          updatedAt: now,
        });
      await makeAdministrator(handle.adapter, "sentinel");
      users = new UserMutationService(handle.adapter, silentLogger);
    });

    afterAll(async () => {
      await handle?.destroy();
    });

    async function person(email: string, name: string): Promise<string> {
      const made = await users.createLocalUser({
        email,
        name,
        password: "TestPassword123!",
        isActive: true,
      });
      return String(made.id);
    }

    /** A job whose stored person actions are `actions`. */
    async function jobWith(actions: JobPersonAction[]): Promise<string> {
      const { id } = await new JobsRepository(handle.adapter).enqueue({
        slug: "test:erasure",
        input: null,
        runAt: null,
        runAsUserId: null,
        dedupeKey: null,
        now: new Date(AT),
      });
      await handle.adapter.update(
        "nextly_jobs",
        { person_actions: JSON.stringify(actions) },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      return id;
    }

    async function actionsOf(id: string): Promise<JobPersonAction[]> {
      const job = await new JobsRepository(handle.adapter).findById(id);
      return readPersonActions(job?.personActions ?? null);
    }

    const by = (
      id: string,
      name: string,
      type: "user" | "apiKey" = "user"
    ) => ({
      type,
      id,
      name,
    });

    it("erases the entries naming them, and leaves the others", async () => {
      const gone = await person("erased-from-jobs@test.local", "Ada Gone");
      const other = await person("kept-in-jobs@test.local", "Bo Kept");
      const mixed = await jobWith([
        { action: "retry", at: AT, by: by(gone, "Ada Gone") },
        { action: "cancel", at: AT, by: by(other, "Bo Kept") },
        // A key is not a person, even one whose id matches theirs.
        { action: "retry", at: AT, by: by(gone, "Deploy key", "apiKey") },
      ]);
      const untouched = await jobWith([
        { action: "cancel", at: AT, by: by(other, "Bo Kept") },
      ]);

      await users.deleteUser(gone);

      expect(await actionsOf(mixed)).toEqual([
        {
          action: "retry",
          at: AT,
          by: { type: "user", id: null, name: null, erased: true },
        },
        { action: "cancel", at: AT, by: by(other, "Bo Kept") },
        { action: "retry", at: AT, by: by(gone, "Deploy key", "apiKey") },
      ]);
      expect(await actionsOf(untouched)).toEqual([
        { action: "cancel", at: AT, by: by(other, "Bo Kept") },
      ]);
    });

    // MySQL's usual collation finds an account by any letter case of its id;
    // the entries record the id as stored, so the erasure must use that.
    it.runIf(dialect === "mysql")(
      "erases by the stored id when the account is deleted by another letter case of it",
      async () => {
        const gone = await person("cased-erasure@test.local", "Di Cased");
        // The control: the id has letters, so its upper case is another spelling.
        expect(gone.toUpperCase()).not.toBe(gone);
        const job = await jobWith([
          { action: "retry", at: AT, by: by(gone, "Di Cased") },
        ]);

        await users.deleteUser(gone.toUpperCase());

        expect(await actionsOf(job)).toEqual([
          {
            action: "retry",
            at: AT,
            by: { type: "user", id: null, name: null, erased: true },
          },
        ]);
      }
    );

    // The same collation lets a caller name the person by another letter case
    // of their id; the action records the id as stored, so the erasure finds it.
    it.runIf(dialect === "mysql")(
      "erases a Cancel recorded for a person named by another letter case of their id",
      async () => {
        const gone = await person("cased-actor@test.local", "Ed Cased");
        // The control: the id has letters, so its upper case is another spelling.
        expect(gone.toUpperCase()).not.toBe(gone);
        const { id: job } = await new JobsRepository(handle.adapter).enqueue({
          slug: "test:erasure",
          input: null,
          runAt: null,
          runAsUserId: null,
          dedupeKey: null,
          now: new Date(AT),
        });

        await cancelJob(installedJobPersonActionDeps(), {
          id: job,
          caller: null,
          actor: { type: "user", id: gone.toUpperCase() },
        });
        expect((await actionsOf(job))[0]?.by).toEqual(by(gone, "Ed Cased"));

        await users.deleteUser(gone);

        expect((await actionsOf(job))[0]?.by).toEqual({
          type: "user",
          id: null,
          name: null,
          erased: true,
        });
      }
    );

    // At REPEATABLE READ MySQL gives a transaction one snapshot from its first
    // read: an action committed after that read must still be found.
    it.runIf(dialect === "mysql")(
      "erases an action committed after the deletion's transaction first read",
      async () => {
        const gone = await person("late-actor@test.local", "Fe Late");
        const { id: job } = await new JobsRepository(handle.adapter).enqueue({
          slug: "test:erasure",
          input: null,
          runAt: null,
          runAsUserId: null,
          dedupeKey: null,
          now: new Date(AT),
        });
        const jobs = jobsTables(dialect).nextlyJobs;
        const drizzle = handle.adapter.getDrizzle() as unknown as {
          transaction<T>(
            work: (tx: JobActionsErasureDb) => Promise<T>,
            options?: ReturnType<typeof keptSnapshot>
          ): Promise<T>;
        };

        // The deletion's transaction and the person's Cancel are two flows:
        // the deletion reads first, the Cancel commits on its own connection,
        // then the deletion erases.
        let snapshotTaken = () => {};
        const taken = new Promise<void>(resolve => {
          snapshotTaken = resolve;
        });
        let cancelCommitted = () => {};
        const committed = new Promise<void>(resolve => {
          cancelCommitted = resolve;
        });
        const deletion = drizzle.transaction(async tx => {
          // A plain read first, as the deletion makes before it locks the
          // account: on MySQL it fixes the transaction's snapshot.
          await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, job));
          snapshotTaken();
          await committed;
          await erasePersonFromJobActions(tx, gone, dialect);
        }, keptSnapshot(dialect));
        await taken;
        await cancelJob(installedJobPersonActionDeps(), {
          id: job,
          caller: null,
          actor: { type: "user", id: gone },
        });
        cancelCommitted();
        await deletion;

        expect((await actionsOf(job))[0]?.by).toEqual({
          type: "user",
          id: null,
          name: null,
          erased: true,
        });
      }
    );

    it("leaves every entry as it was when the deletion rolls back", async () => {
      const kept = await person("rolled-back-jobs@test.local", "Cy Kept");
      const actions: JobPersonAction[] = [
        { action: "retry", at: AT, by: by(kept, "Cy Kept") },
      ];
      const job = await jobWith(actions);

      await expect(
        handle.adapter.transaction(tx =>
          runReadsInTransaction(tx, async () => {
            await users.deleteUser(kept);
            throw new Error("rolled back on purpose");
          })
        )
      ).rejects.toThrow("rolled back on purpose");

      expect(await actionsOf(job)).toEqual(actions);
    });
  }
);
