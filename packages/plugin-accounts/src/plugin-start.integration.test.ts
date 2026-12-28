/**
 * The plugin starting on core, on each dialect: on core's own helpers, with
 * nothing standing in for them; refused at start by a core that does not
 * lend every helper; and refused in production by limit counts each
 * instance keeps apart. A refusal reaches the operator with the plugin's own
 * code and its reason.
 *
 * @module plugin-start.integration.test
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { readAccountsCore } from "./core/adapter";
import { accountsLimitRules } from "./core/limit-rules";
import type { AccountsErrorCode } from "./errors";
import { buildAccounts } from "./plugin";
import { accountsServices } from "./server/installed";
import { resolveAccountsSettings } from "./settings";
import { accountByAddress } from "./storage/accounts";
import { bootAccounts, TEST_ORIGIN } from "./test-support/boot";
import { fakeAccountsCore } from "./testing";

const VISITOR = {
  client: null,
  sessionToken: null,
  knownTokens: [],
  signUpToken: null,
};

/**
 * Core's error for a start this plugin refused: the reason where the operator
 * reads it, in what is logged, and the plugin's own error as the cause.
 */
const refusedStart = (code: AccountsErrorCode, reason: RegExp) => ({
  code: "INTERNAL_ERROR",
  logMessage: expect.stringMatching(reason),
  logContext: expect.objectContaining({
    reason: "plugin-init-failed",
    pluginCode: code,
  }),
  cause: expect.objectContaining({
    code,
    message: expect.stringMatching(reason),
  }),
});

describe.each(getConfiguredTestDialects())(
  "the plugin starting on core (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    it("starts on core's own helpers, and signs up and refuses a wrong password through them", async () => {
      const booted = await bootAccounts(dialect);
      current = booted.nextly;
      const service = accountsServices(booted.ctx);

      const signedUp = await service.signUp({
        visitor: VISITOR,
        name: "Dana Reyes",
        address: "dana@example.com",
        password: "a long passphrase",
      });
      expect(signedUp.cookies.map(change => change.cookie)).toContain("signUp");
      expect(
        (await accountByAddress(booted.ctx.db, "dana@example.com"))
          ?.passwordHash
      ).toMatch(/^\S+$/);
      await expect(
        service.signIn({
          visitor: VISITOR,
          address: "dana@example.com",
          password: "not the passphrase",
        })
      ).rejects.toMatchObject({ code: "ACCOUNTS_WRONG_CREDENTIALS" });
    });

    it("refuses to start on a core that does not lend every helper", async () => {
      // Core as it stood before the other helpers landed: passwords alone.
      const plugin = buildAccounts({ origin: TEST_ORIGIN }, ctx =>
        readAccountsCore({ security: { passwords: ctx.security.passwords } })
      );

      await expect(
        createTestNextly({ dialect, plugins: [plugin] }).then(started => {
          current = started;
        })
      ).rejects.toMatchObject(
        refusedStart(
          "ACCOUNTS_CORE_MISSING",
          /cannot start on this version of Nextly/
        )
      );
    });

    /** The plugin in production, on a limiter whose store is as given. */
    const inProduction = (store: {
      shared: boolean;
      singleInstance: boolean;
    }) => {
      const rules = accountsLimitRules(
        resolveAccountsSettings({ origin: TEST_ORIGIN })
      );
      const core = fakeAccountsCore({ rules, store });
      return buildAccounts(
        { origin: TEST_ORIGIN },
        () => core,
        ctx => core.watch(ctx.db),
        () => true
      );
    };

    it("refuses to start in production on limit counts each instance keeps apart", async () => {
      await expect(
        createTestNextly({
          dialect,
          plugins: [inProduction({ shared: false, singleInstance: false })],
        }).then(started => {
          current = started;
        })
      ).rejects.toMatchObject(
        refusedStart(
          "ACCOUNTS_LIMITS_NOT_SHARED",
          /needs limit counts every instance shares/
        )
      );
    });

    it("starts in production on those counts once the site runs one instance", async () => {
      current = await createTestNextly({
        dialect,
        plugins: [inProduction({ shared: false, singleInstance: true })],
      });
      expect(current.nextly).toBeDefined();
    });
  }
);
