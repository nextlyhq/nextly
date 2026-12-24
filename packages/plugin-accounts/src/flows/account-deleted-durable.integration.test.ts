/**
 * An account deleted reaches every durable subscriber at least once, on each
 * dialect: the event is recorded in the transaction that deletes the account,
 * and core's dispatcher hands it to each `onDurable` subscriber until that
 * subscriber's handler succeeds, the same event again after a failure.
 *
 * What separates a durable event from the plain emit it sits beside: a
 * handler that throws once loses a plain event for good, and is handed a
 * durable one again on a later pass, with the same id to de-duplicate on.
 *
 * @module flows/account-deleted-durable.integration.test
 */
import type { DurableEvent } from "@nextlyhq/plugin-sdk";
import {
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { accountById } from "../storage/accounts";
import { makeAccount, TEST_PASSWORD } from "../test-support/accounts";
import { bootAccounts } from "../test-support/boot";
import { flowDeps } from "../test-support/flow-deps";
import { runJobs } from "../test-support/mail-site";
import { accountsEvents } from "../wiring/runtime";

import { deleteOwnAccount } from "./delete-account";
import { MINUTE } from "./deps";
import { signIn } from "./sign-in";

const DELETED = "nextlyhq-plugin-accounts.account.deleted";

/** Each test's subscriber name: the process keeps subscribers between instances. */
let subscriberCount = 0;

describe.each(getConfiguredTestDialects())(
  "an account deleted, as a durable event (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      vi.useRealTimers();
      await current?.destroy();
      current = undefined;
    });

    /**
     * A site with one signed-in account, whose flows tell other plugins
     * through the plugin's own event wiring, and a durable subscriber whose
     * handler fails the first time it is handed an event.
     */
    async function boot() {
      const booted = await bootAccounts(dialect);
      current = booted.nextly;
      const made = flowDeps(booted.ctx);
      // The plugin's own events, as a started site wires them, in place of
      // the recorder the other flow tests read.
      const deps = { ...made.deps, events: accountsEvents(booted.ctx) };
      const id = await makeAccount(deps, "dana@example.com");
      const signedIn = await signIn(deps, {
        address: "dana@example.com",
        password: TEST_PASSWORD,
        client: null,
      });
      if (signedIn.status !== "signed-in")
        throw new Error("expected a sign-in");

      const handed: Array<{ id: string; attempt: number; payload: unknown }> =
        [];
      subscriberCount += 1;
      booted.ctx.events.onDurable(
        DELETED,
        `erase-crm-${subscriberCount}`,
        (event: DurableEvent) => {
          handed.push({
            id: event.id,
            attempt: event.attempt,
            payload: event.payload,
          });
          if (event.attempt === 1) throw new Error("the CRM was not reachable");
        }
      );
      // Every part of the site reads this clock, so a later pass can find a
      // failed delivery's backoff over.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      return { ...booted, deps, id, session: signedIn.session.token, handed };
    }

    it("hands a subscriber whose handler failed once the same event again, and it succeeds", async () => {
      const { nextly, ctx, deps, id, session, handed } = await boot();

      expect(
        await deleteOwnAccount(deps, {
          sessionToken: session,
          currentPassword: TEST_PASSWORD,
          client: null,
        })
      ).toEqual({ status: "deleted" });
      expect(await accountById(ctx.db, id)).toBeNull();

      // The first delivery: the handler throws.
      await runJobs(nextly);
      await runJobs(nextly);
      expect(handed).toEqual([
        { id: expect.any(String), attempt: 1, payload: { accountId: id } },
      ]);

      // Past the backoff, the same event again: the handler succeeds.
      vi.setSystemTime(Date.now() + MINUTE);
      await runJobs(nextly);
      await runJobs(nextly);
      expect(handed).toEqual([
        { id: handed[0]?.id, attempt: 1, payload: { accountId: id } },
        { id: handed[0]?.id, attempt: 2, payload: { accountId: id } },
      ]);

      // Delivered: later passes hand it to no one.
      vi.setSystemTime(Date.now() + 60 * MINUTE);
      await runJobs(nextly);
      await runJobs(nextly);
      expect(handed).toHaveLength(2);
    });

    it("records nothing for a deletion that did not commit", async () => {
      const { nextly, deps, session, handed } = await boot();
      const failing = {
        ...deps,
        principals: {
          reportDeleted: () =>
            Promise.reject(new Error("core's record was not reachable")),
        },
      };

      await expect(
        deleteOwnAccount(failing, {
          sessionToken: session,
          currentPassword: TEST_PASSWORD,
          client: null,
        })
      ).rejects.toThrow("core's record was not reachable");

      await runJobs(nextly);
      await runJobs(nextly);
      expect(handed).toEqual([]);
    });
  }
);
