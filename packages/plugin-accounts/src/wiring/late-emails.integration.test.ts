/**
 * An email queued at sign-up and sent late, as a site that runs its job
 * queue seldom sends it. Its link outlives its code, so an email whose code
 * ran out before the queue ran still goes, saying nothing of a code; one
 * whose link ran out does not, and its job says so. The plugin runs as a
 * site boots it, on core's own secrets, job runner and email service, on
 * each dialect; only the clock and the email provider are the test's.
 *
 * @module wiring/late-emails.integration.test
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import {
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readAccountsCore } from "../core/adapter";
import type { AccountsServer, AccountVisitor } from "../server/contract";
import { accountsServices } from "../server/installed";
import { resolveAccountsSettings } from "../settings";
import { TEST_ORIGIN } from "../test-support/boot";
import {
  bootMailSite,
  emailJobs,
  runJobs,
  tokenInBody,
  type MailWatch,
} from "../test-support/mail-site";

import { templateSlug, templateSlugWithoutCode } from "./emails";
import { EMAIL_LINK_EXPIRED, sendQueuedEmail } from "./runtime";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const visitor: AccountVisitor = {
  client: null,
  sessionToken: null,
  knownTokens: [],
  signUpToken: null,
};

const dana = {
  name: "Dana Reyes",
  address: "dana@example.com",
  password: "a long passphrase",
};

describe.each(getConfiguredTestDialects())(
  "an email sent long after it was queued (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let watch: MailWatch;

    beforeEach(() => {
      watch = { sends: [], answers: [], logged: [] };
    });

    afterEach(async () => {
      vi.useRealTimers();
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<{
      ctx: PluginContext;
      nextly: TestNextly;
    }> {
      const booted = await bootMailSite(dialect, watch);
      current = booted.nextly;
      // Only the clock: the database drivers keep their own timers.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      return booted;
    }

    /** Moves the clock every part of the site reads on by `ms`. */
    const pass = (ms: number): void => {
      vi.setSystemTime(Date.now() + ms);
    };

    /** Every token and code the emails sent so far carried. */
    const secretsSent = (): string[] =>
      watch.sends.flatMap(({ html }) => [
        ...[...html.matchAll(/token=([\w%-]+)/g)].map(match => match[1] ?? ""),
        ...[...html.matchAll(/<strong>(\d{6})</g)].map(match => match[1] ?? ""),
      ]);

    /** The code the last email sent carried. */
    const codeSent = (): string =>
      /<strong>(\d{6})</.exec(watch.sends.at(-1)?.html ?? "")?.[1] ?? "";

    /** Each email job's end: its state, its attempts and its error. */
    async function jobsEnded(nextly: TestNextly) {
      return (await emailJobs(nextly)).rows.map(
        ({ state, attemptCount, lastError }) => ({
          state,
          attemptCount,
          lastError,
        })
      );
    }

    const DONE = { state: "done", attemptCount: 1, lastError: null };
    const EXPIRED = {
      state: "failed",
      attemptCount: 1,
      lastError: EMAIL_LINK_EXPIRED,
    };

    it("goes with its link and code while both work", async () => {
      const { ctx, nextly } = await boot();
      await accountsServices(ctx).signUp({ visitor, ...dana });

      pass(5 * MINUTE);
      await runJobs(nextly);

      expect(watch.sends).toHaveLength(1);
      expect(watch.sends[0]?.html).toMatch(/type the code <strong>\d{6}</);
      expect(await jobsEnded(nextly)).toEqual([DONE]);
    });

    it("goes with its link alone once its code has expired, and the link works", async () => {
      const { ctx, nextly } = await boot();
      const server = accountsServices(ctx);
      await server.signUp({ visitor, ...dana });

      pass(11 * MINUTE);
      await runJobs(nextly);
      // The next pass finds it sent.
      await runJobs(nextly);

      expect(watch.sends).toHaveLength(1);
      const { html, text } = watch.sends[0] ?? { html: "", text: "" };
      for (const body of [html, text]) {
        expect(body).toContain("Confirm your email address");
        expect(body).toContain("Remove this account");
        expect(body).toContain("/account/verify?token=");
        expect(body).toContain("/account/not-me?token=");
        expect(body).not.toMatch(/the code|\{\{|\{%/i);
      }
      expect(await jobsEnded(nextly)).toEqual([DONE]);
      expect(
        watch.logged.filter(line => line.includes("sent without its code"))
      ).toHaveLength(1);
      // A late email's links are no more at rest than any other's.
      expect(secretsSent()).toHaveLength(2);
      for (const secret of secretsSent()) {
        expect((await emailJobs(nextly)).text).not.toContain(secret);
        expect(watch.logged.join("\n")).not.toContain(secret);
      }

      const verified = await server.verifyAddress({
        visitor,
        token: tokenInBody(html),
        password: dana.password,
      });
      expect(verified.signedIn).toBe(true);
    });

    it("judges its code again on a retry", async () => {
      const { ctx, nextly } = await boot();
      await accountsServices(ctx).signUp({ visitor, ...dana });

      watch.answers = ["throws"];
      pass(9 * MINUTE);
      await runJobs(nextly);
      pass(2 * MINUTE);
      await runJobs(nextly);

      expect(watch.sends.map(hasCode)).toEqual([true, false]);
    });

    it("is not sent once its link has expired: its job fails at once, with a code for why", async () => {
      const { ctx, nextly } = await boot();
      await accountsServices(ctx).signUp({ visitor, ...dana });

      pass(25 * HOUR);
      await runJobs(nextly);
      pass(HOUR);
      await runJobs(nextly);

      expect(watch.sends).toEqual([]);
      expect(await jobsEnded(nextly)).toEqual([EXPIRED]);
      expect(
        watch.logged.filter(line => line.includes("its link expired"))
      ).toHaveLength(1);
    });

    it("fails the same way once core has removed the expired link, but ends quietly for a job queued with no expiry", async () => {
      const { ctx, nextly } = await boot();
      const server = accountsServices(ctx);
      await server.signUp({ visitor, ...dana });
      await server.signUp({ visitor, ...dana, address: "ayesha@example.com" });
      // The second job as one queued before expiries were is: refs alone.
      const before = (await emailJobs(nextly)).rows.find(
        row => inputOf(row).email.to === "ayesha@example.com"
      );
      await withoutExpiry(nextly, before);

      pass(3 * 24 * HOUR);
      await nextly.adapter.delete("nextly_one_time_secrets", {
        and: [{ column: "expiresAt", op: "<", value: new Date() }],
      });
      await runJobs(nextly);

      expect(watch.sends).toEqual([]);
      const ended = new Map(
        (await emailJobs(nextly)).rows.map(row => [row.id, row.state])
      );
      expect(ended.get(before?.id)).toBe("done");
      expect([...ended.values()].sort()).toEqual(["done", "failed"]);
    });

    it("is sent, whole or with its link alone, from a job queued with no expiry", async () => {
      const { ctx, nextly } = await boot();
      const server = accountsServices(ctx);
      for (const [address, wait] of [
        [dana.address, 5 * MINUTE],
        ["ayesha@example.com", 11 * MINUTE],
      ] as const) {
        await server.signUp({ visitor, ...dana, address });
        for (const row of (await emailJobs(nextly)).rows)
          if (row.state === "pending") await withoutExpiry(nextly, row);
        pass(wait);
        await runJobs(nextly);
      }

      expect(watch.sends.map(hasCode)).toEqual([true, false]);
      expect(await jobsEnded(nextly)).toEqual([DONE, DONE]);
    });

    it.each([
      ["while both codes would work", 1, true],
      ["once the older code has run out", 6, true],
      ["once both codes have run out", 11, false],
    ])(
      "is not sent when a newer one was asked for, which goes instead, %s",
      async (_when, minutes, whole) => {
        const { ctx, nextly } = await boot();
        const server = accountsServices(ctx);
        await server.signUp({ visitor, ...dana });
        const older = (await emailJobs(nextly)).rows[0]?.id;
        pass(5 * MINUTE);
        await server.resendVerification({ visitor, address: dana.address });
        const newer = (await emailJobs(nextly)).rows.find(
          row => row.id !== older
        );
        if (newer === undefined) throw new Error("expected a second email");

        pass(minutes * MINUTE);
        await runJobs(nextly);

        expect(watch.sends.map(hasCode)).toEqual([whole]);
        // The link sent is the newer email's, as core derives it from its ref.
        const { secrets } = readAccountsCore(ctx);
        expect(
          await secrets.reveal({ ref: inputOf(newer).email.refs.link ?? "" })
        ).toMatchObject({
          ok: true,
          secret: tokenInBody(watch.sends[0]?.html ?? ""),
        });
        expect(await jobsEnded(nextly)).toEqual([DONE, DONE]);
        expect(
          watch.logged.filter(line => line.includes("can no longer be used"))
        ).toHaveLength(1);
      }
    );

    it("goes by the template the plugin ships while a site has not stored it yet, whatever engine its templates are on", async () => {
      const { ctx, nextly } = await boot();
      // A site upgraded from before this template, and from before templates
      // had conditions, whose first start has not reached its templates: no
      // row for it, and the switch to the newer engine not recorded.
      const slug = templateSlugWithoutCode("verify-address");
      const removed = await nextly.adapter.delete("email_templates", {
        and: [{ column: "slug", op: "=", value: slug }],
      });
      expect(removed).toBe(1);
      await nextly.adapter.delete("nextly_meta", {
        and: [{ column: "key", op: "LIKE", value: "email%" }],
      });
      await accountsServices(ctx).signUp({ visitor, ...dana });

      pass(11 * MINUTE);
      await runJobs(nextly);

      expect(await jobsEnded(nextly)).toEqual([DONE]);
      expect(watch.sends.map(hasCode)).toEqual([false]);
      for (const body of [watch.sends[0]?.html, watch.sends[0]?.text]) {
        expect(body).toContain("/account/verify?token=");
        expect(body).not.toMatch(/\{\{|\{%/);
      }
    });

    it("is not sent late when the site has switched its first template off", async () => {
      const { ctx, nextly } = await boot();
      const { emailTemplates } = nextly.nextly;
      const first = await emailTemplates.findBySlug({
        slug: templateSlug("verify-address"),
      });
      if (first === null) throw new Error("expected the template");
      // It can only be switched off: an owned template is never deleted.
      await expect(
        emailTemplates.delete({ id: first.id })
      ).rejects.toMatchObject({ code: "BUSINESS_RULE_VIOLATION" });
      await emailTemplates.update({ id: first.id, data: { isActive: false } });
      const server = accountsServices(ctx);
      await server.signUp({ visitor, ...dana });
      await runJobs(nextly);
      await server.signUp({ visitor, ...dana, address: "ayesha@example.com" });

      pass(11 * MINUTE);
      await runJobs(nextly);

      expect(watch.sends).toEqual([]);
    });

    it("never sends a site's own wording about a code once the code has expired", async () => {
      const { ctx, nextly } = await boot();
      const slug = templateSlug("verify-address");
      const { emailTemplates } = nextly.nextly;
      const shipped = await emailTemplates.findBySlug({ slug });
      if (shipped === null) throw new Error("expected the template");
      await emailTemplates.override({ id: shipped.id });
      await emailTemplates.update({
        id: shipped.id,
        data: {
          htmlContent: `<p>Hola. <a href="{{link}}">Confirmar</a>. <strong>{{code}}</strong></p><p>Valid for 10 minutes.</p>`,
          textContent: `Hola. {{link}} {{code}}. Valid for 10 minutes.`,
        },
      });
      const server = accountsServices(ctx);
      await server.signUp({ visitor, ...dana });
      await runJobs(nextly);
      await server.signUp({ visitor, ...dana, address: "ayesha@example.com" });
      pass(11 * MINUTE);
      await runJobs(nextly);

      const [inTime, late] = watch.sends;
      // The control: the site's wording is what an email in time is sent in.
      expect(inTime?.html).toContain("Valid for 10 minutes");
      expect(inTime?.text).toMatch(/\d{6}\. Valid for 10 minutes/);
      for (const body of [late?.html, late?.text]) {
        expect(body).toContain("/account/verify?token=");
        expect(body).not.toMatch(/10 minutes|the code|Hola/);
      }
    });

    it("confirms a new address by its link alone once the code has expired, and sends neither email of a change asked for again", async () => {
      const { ctx, nextly } = await boot();
      const server = accountsServices(ctx);
      const held = await signedIn(nextly, server);
      for (const newAddress of ["first@example.com", "second@example.com"])
        await server.changeAddress({
          visitor: held,
          currentPassword: dana.password,
          newAddress,
        });

      pass(11 * MINUTE);
      await runJobs(nextly);

      expect(watch.sends.map(({ to }) => to).sort()).toEqual([
        dana.address,
        "second@example.com",
      ]);
      const confirm = watch.sends.find(({ to }) => to === "second@example.com");
      for (const body of [confirm?.html, confirm?.text]) {
        expect(body).toContain("/account/address?token=");
        expect(body).not.toMatch(/the code/i);
      }
      await server.confirmAddressChange({
        visitor: held,
        token: tokenInBody(confirm?.html ?? ""),
      });
      expect(await server.currentAccount({ visitor: held })).toMatchObject({
        address: "second@example.com",
      });
    });

    it("fails no job of an email that was replaced, however late the queue runs, only the newer one's", async () => {
      const { ctx, nextly } = await boot();
      const server = accountsServices(ctx);
      const held = await signedIn(nextly, server);
      const ask = (newAddress: string) =>
        server.changeAddress({
          visitor: held,
          currentPassword: dana.password,
          newAddress,
        });
      const pending = async () =>
        (await emailJobs(nextly)).rows
          .filter(row => row.state === "pending")
          .map(row => row.id);
      await ask("first@example.com");
      const replaced = await pending();
      expect(replaced).toHaveLength(2);
      await ask("second@example.com");

      // Past both changes' links, while core still holds them all.
      pass(25 * HOUR);
      await runJobs(nextly);

      expect(watch.sends).toEqual([]);
      const { rows } = await emailJobs(nextly);
      for (const row of rows.filter(({ id }) => replaced.includes(id)))
        expect(row.state).toBe("done");
      expect(rows.filter(({ state }) => state === "failed")).toHaveLength(2);
    });

    it.each<
      [
        string,
        number,
        (server: AccountsServer, held: AccountVisitor) => Promise<unknown>,
      ]
    >([
      [
        "a reset",
        2 * HOUR,
        server =>
          server.requestPasswordReset({ visitor, address: dana.address }),
      ],
      [
        "an invitation",
        8 * 24 * HOUR,
        server => server.invite({ address: "new@example.com", name: "New" }),
      ],
      [
        "an address change",
        25 * HOUR,
        (server, held) =>
          server.changeAddress({
            visitor: held,
            currentPassword: dana.password,
            newAddress: "new@example.com",
          }),
      ],
    ])(
      "fails the job of %s whose link has expired, and sends nothing",
      async (_what, wait, ask) => {
        const { ctx, nextly } = await boot();
        const server = accountsServices(ctx);
        const held = await signedIn(nextly, server);
        await ask(server, held);
        const waiting = (await emailJobs(nextly)).rows.filter(
          row => row.state === "pending"
        );
        expect(waiting.length).toBeGreaterThan(0);

        pass(wait);
        await runJobs(nextly);

        expect(watch.sends).toEqual([]);
        expect(
          (await jobsEnded(nextly)).filter(({ state }) => state !== "done")
        ).toEqual(waiting.map(() => EXPIRED));
      }
    );

    it("is judged secret by secret: only an expired code is ever left out", async () => {
      const { ctx } = await boot();
      type Answer = "ok" | "expired" | "spent" | "invalid";
      let sent: string[] = [];
      const site = {
        db: ctx.db,
        dialect: ctx.dialect,
        services: {
          email: {
            sendWithTemplate: async (
              _slug: string,
              _to: string | string[],
              variables: Record<string, unknown>
            ) => {
              sent = Object.keys(variables).sort();
              return { success: true };
            },
          },
        },
      };
      let job = 0;
      /** What becomes of an email whose secrets core answers for like this. */
      const outcome = async (link: Answer, code: Answer, notMeLink: Answer) => {
        sent = [];
        job += 1;
        const answers: Record<string, Answer> = { link, code, notMeLink };
        try {
          await sendQueuedEmail(
            site,
            {
              kind: "verify-address",
              accountId: "a-1",
              to: dana.address,
              refs: { link: "link", code: "code", notMeLink: "notMeLink" },
            },
            { jobId: `judged-${job}`, now: new Date() },
            {
              secrets: {
                reveal: async ({ ref }) => {
                  const answer = answers[ref] ?? "invalid";
                  return answer === "ok"
                    ? { ok: true, secret: ref, expiresAt: new Date() }
                    : { ok: false, reason: answer };
                },
              },
              settings: resolveAccountsSettings({ origin: TEST_ORIGIN }),
              logger: { warn: () => undefined },
            }
          );
        } catch (error) {
          return [(error as { code?: string }).code];
        }
        return sent;
      };

      expect(await outcome("ok", "ok", "ok")).toEqual([
        "code",
        "link",
        "notMeLink",
      ]);
      expect(await outcome("ok", "expired", "ok")).toEqual([
        "link",
        "notMeLink",
      ]);

      // A spent or replaced secret stops the email, whatever still works.
      for (const gone of ["spent", "invalid"] as const) {
        expect(await outcome("ok", gone, "ok")).toEqual([]);
        expect(await outcome("ok", "expired", gone)).toEqual([]);
        expect(await outcome(gone, "ok", "ok")).toEqual([]);
        expect(await outcome(gone, "expired", "ok")).toEqual([]);
      }

      // Two links expire together, so either one expired is the email's end.
      for (const code of ["ok", "expired"] as const)
        expect(await outcome("ok", code, "expired")).toEqual([
          EMAIL_LINK_EXPIRED,
        ]);
      // An expired link leaves nothing worth sending, code or no code.
      expect(await outcome("expired", "ok", "ok")).toEqual([
        EMAIL_LINK_EXPIRED,
      ]);
      expect(await outcome("expired", "expired", "expired")).toEqual([
        EMAIL_LINK_EXPIRED,
      ]);
    });

    /** Signs dana up, and in by the code she was emailed; the emails so far are forgotten. */
    async function signedIn(
      nextly: TestNextly,
      server: AccountsServer
    ): Promise<AccountVisitor> {
      await server.signUp({ visitor, ...dana });
      await runJobs(nextly);
      const { cookies } = await server.verifyAddress({
        visitor,
        address: dana.address,
        code: codeSent(),
        password: dana.password,
      });
      const session = cookies.find(({ cookie }) => cookie === "session");
      if (session?.action !== "set") throw new Error("expected a session");
      watch.sends.length = 0;
      return { ...visitor, sessionToken: session.value };
    }
  }
);

/** Whether an email gives a code to type. */
function hasCode({ html }: { html: string }): boolean {
  return /the code <strong>\d{6}</.test(html);
}

/** A queued email as its job holds it. */
interface QueuedInput {
  email: Record<string, unknown> & { refs: Record<string, string> };
}

/** A job's stored input: text on some dialects, a value on others. */
function inputOf(row: Record<string, unknown>): QueuedInput {
  const { input } = row;
  return (typeof input === "string" ? JSON.parse(input) : input) as QueuedInput;
}

/** Takes the expiries out of a queued email, as one queued before they were has none. */
async function withoutExpiry(
  nextly: TestNextly,
  row: Record<string, unknown> | undefined
): Promise<void> {
  if (row === undefined) throw new Error("expected a queued email");
  const { refsExpireAt, ...email } = inputOf(row).email;
  if (refsExpireAt === undefined) throw new Error("expected its expiries");
  const input = { email };
  await nextly.adapter.updateCount(
    "nextly_jobs",
    { input: typeof row.input === "string" ? JSON.stringify(input) : input },
    { and: [{ column: "id", op: "=", value: String(row.id) }] }
  );
}
