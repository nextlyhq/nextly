/**
 * A queued email's one-time link is never at rest in core's jobs table: not
 * in the job's input when it is queued, not after it is sent, and not in the
 * error a failed send leaves on the row, however many times it fails. Nor
 * on a delivery record, nor in a log line along the way. The plugin runs as
 * a site boots it, on core's own secrets, job runner and email service, on
 * each dialect. Only the email provider is the test's: a plugin's, stored
 * as the default, which hands the test the email a person would be sent,
 * and whose failures quote its link back.
 *
 * @module wiring/queued-secrets.integration.test
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import {
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAccount } from "../storage/accounts";
import { accountsServices } from "../server/installed";
import {
  bootMailSite,
  deliveries,
  emailJobs,
  runJobs,
  tokenIn,
  tokenInBody,
  type MailWatch,
} from "../test-support/mail-site";

describe.each(getConfiguredTestDialects())(
  "a queued email's one-time link, never at rest in the jobs table (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let watch: MailWatch;

    beforeEach(() => {
      watch = { sends: [], answers: [], logged: [] };
      for (const level of ["log", "info", "warn", "error", "debug"] as const)
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
          watch.logged.push(`console ${level} ${args.map(String).join(" ")}`);
        });
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await current?.destroy();
      current = undefined;
    });

    /** The plugin on a site that sends email, watched by this test. */
    async function boot(): Promise<{
      ctx: PluginContext;
      nextly: TestNextly;
    }> {
      const booted = await bootMailSite(dialect, watch);
      current = booted.nextly;
      return booted;
    }

    it("keeps an invitation's link out of its job's row and every log, queued, failed and sent", async () => {
      const { ctx, nextly } = await boot();
      const service = accountsServices(ctx);

      const issued = await service.invite({
        address: "ayesha@example.com",
        name: "Ayesha Khan",
      });
      const token = tokenIn(issued.link);

      // Queued: the row exists, and names no secret.
      const queued = await emailJobs(nextly);
      expect(queued.rows).toHaveLength(1);
      expect(queued.text).not.toContain(token);

      // The first send fails with an error that echoes the whole email.
      watch.answers = ["throws"];
      await runJobs(nextly, 0);
      const failed = await emailJobs(nextly);
      expect(failed.rows[0]).toMatchObject({ state: "pending" });
      expect(String(failed.rows[0]?.lastError)).toContain("did not send");
      expect(failed.text).not.toContain(token);

      // Its retry sends the link the invitation was issued with.
      await runJobs(nextly, 60_000);
      expect(watch.sends.map(send => tokenInBody(send.html))).toEqual([
        token,
        token,
      ]);
      // The email sent greets by name and says when its link stops working,
      // from the job's input, beside the link rebuilt at send time.
      expect(watch.sends[1]?.html).toContain("Hello Ayesha Khan,");
      expect(watch.sends[1]?.html).toMatch(
        /The link works until \d{1,2} \w+ \d{4}, \d{1,2}:\d{2} [AP]M \(UTC\)\./
      );
      const sent = await emailJobs(nextly);
      expect(sent.rows[0]).toMatchObject({ state: "done" });
      expect(sent.text).not.toContain(token);

      // The failed attempt is recorded, and logged with the provider's own
      // words, but never the link it quoted.
      const recorded = await deliveries(nextly);
      expect(recorded.failed).toHaveLength(1);
      expect(recorded.text).not.toContain(token);
      expect(
        watch.logged.filter(line => line.includes("could not take"))
      ).toEqual([expect.stringContaining("could not take [secret]")]);
      expect(watch.logged.filter(line => line.includes(token))).toEqual([]);
    });

    it("sends no link that was replaced before its email went, and the newer one as issued", async () => {
      const { ctx, nextly } = await boot();
      const service = accountsServices(ctx);

      await service.invite({ address: "ayesha@example.com", name: "Ayesha" });
      const newer = await service.invite({
        address: "ayesha@example.com",
        name: "Ayesha",
      });
      await runJobs(nextly, 0);

      // The first invitation's link was voided by the second: its email is
      // not sent, as its link would be refused, and its job ends.
      expect(watch.sends.map(send => tokenInBody(send.html))).toEqual([
        tokenIn(newer.link),
      ]);
      const jobs = await emailJobs(nextly);
      expect(jobs.rows.map(row => row.state)).toEqual(["done", "done"]);
      expect(
        watch.logged.filter(line => line.includes("can no longer be used"))
      ).toHaveLength(1);
    });

    it("keeps a reset link out of its job's row and every log, through every failed attempt to the failed job", async () => {
      const { ctx, nextly } = await boot();
      const made = await createAccount(ctx.db, ctx.dialect, {
        address: "dana@example.com",
        name: "Dana Reyes",
        passwordHash: null,
        verified: { at: new Date(), by: "test" },
      });
      if (made.status !== "created") throw new Error("expected an account");
      const service = accountsServices(ctx);

      await service.requestPasswordReset({
        visitor: {
          client: null,
          sessionToken: null,
          knownTokens: [],
          signUpToken: null,
        },
        address: "dana@example.com",
      });
      expect(await emailJobs(nextly)).toMatchObject({
        rows: [expect.anything()],
      });

      // Every attempt fails, each with an error that echoes the email, until
      // the runner gives up on the job. Each pass runs once the longest retry
      // wait has passed: core waits at most 30 s, then 60 s, 2 min and 4 min
      // (a 30-second base, doubling), so the passes run at 0, 30, 90, 210 and
      // 450 seconds, and each finds the job due.
      watch.answers = Array.from({ length: 10 }, () => "throws" as const);
      for (let pass = 0; pass < 5; pass += 1)
        await runJobs(nextly, 30_000 * (2 ** pass - 1));
      expect(watch.sends).toHaveLength(5);
      const token = tokenInBody(watch.sends[0]?.html ?? "");
      expect(watch.sends.map(send => tokenInBody(send.html))).toEqual(
        Array.from({ length: 5 }, () => token)
      );

      const gaveUp = await emailJobs(nextly);
      expect(gaveUp.rows[0]).toMatchObject({ state: "failed" });
      expect(String(gaveUp.rows[0]?.lastError)).toContain("did not send");
      expect(gaveUp.text).not.toContain(token);
      const recorded = await deliveries(nextly);
      expect(recorded.failed).toHaveLength(5);
      expect(recorded.text).not.toContain(token);
      // Each failure was logged with the provider's words, the link blanked.
      expect(
        watch.logged.filter(line => line.includes("could not take"))
      ).toEqual(
        Array.from({ length: 5 }, () =>
          expect.stringContaining("could not take [secret]")
        )
      );
      expect(watch.logged.filter(line => line.includes(token))).toEqual([]);
    });
  }
);
