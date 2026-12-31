/**
 * What the command door's caller answer says of the running site, on every
 * configured dialect: a real site, started with a `NEXTLY_ENV` of the test's
 * own, a real CLI sign-in on its database, and the door's real reading of the
 * site (`api/command-door/site-state`).
 *
 * - A staging site that is not held says so, with the schema version its
 *   database stores.
 * - A site started with a `NEXTLY_ENV` that is not an environment starts
 *   held, and the answer says held, with the very environment and held state
 *   the environment service and the held route (`GET /api/environment/held`)
 *   read.
 *
 * What separates a correct answer from a plausible broken one: an answer
 * that says "not held" whatever the site is (the held case), one that names
 * the deploy's environment rather than the service's (the held case's
 * environment comes from the database's place, not `NEXTLY_ENV`), and a
 * schema version that is not the stored one (a literal stored first).
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createCliCredentialService } from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { requireApiKeyAuth } from "../../auth/middleware";
import { account, minute } from "../../cli/__tests__/helpers/local-people";
import { getService } from "../../di/service-access";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import { currentSiteEnvironment } from "../../domains/environments/current";
import { readHeldAnswer } from "../../domains/environments/held/answer";
import { siteHeldGate } from "../../domains/environments/held/gate";
import { memoryChangeLimit } from "../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import { MetaService } from "../../domains/meta/services/meta-service";
import { storeSchemaVersion } from "../../domains/schema/schema-version";
import { assembleOperationList } from "../../operations/list";
import { rateLimitClient } from "../../plugins/routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { consoleLogger } from "../../shared/types";
import { createCommandDoor } from "../command-door/route";
import { siteActorFor } from "../command-door/site-actor";
import { commandDoorSiteReads } from "../command-door/site-state";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";

/** A migration name the database's stored schema version is set to. */
const MIGRATION = "20261201_120000_add_menus";

/** Every variable the environment is read from, set only as a case sets it. */
const ENVIRONMENT_VARIABLES = [
  "NEXTLY_ENV",
  "VERCEL_ENV",
  "VERCEL_TARGET_ENV",
  "VERCEL_PROJECT_ID",
] as const;

for (const dialect of getConfiguredTestDialects()) {
  describe(`the command door's caller answer names the site — ${dialect}`, () => {
    let t: TestNextly | undefined;

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
      forgetAILock();
      vi.unstubAllEnvs();
    });

    /**
     * A site started with `NEXTLY_ENV` set to `stated`, a person signed in to
     * it from the command line, and the body of the door's caller answer.
     */
    async function callerAnswerOn(
      stated: string
    ): Promise<{ answer: Record<string, unknown>; site: TestNextly }> {
      for (const name of ENVIRONMENT_VARIABLES) vi.stubEnv(name, undefined);
      vi.stubEnv("NEXTLY_ENV", stated);
      recordAILock({ environment: {} });
      const site = await createTestNextly({ dialect });
      t = site;
      const meta = new MetaService(site.adapter, consoleLogger);
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-${Math.random()}`,
        level: "read-only",
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
      await storeSchemaVersion(site.adapter.getDrizzle(), dialect, {
        wrote: true,
        migration: MIGRATION,
      });
      await account(site, "ada", "Ada", minute(1));
      const credentials = createCliCredentialService({
        store: cliCredentialStore(site.adapter),
        secret: SECRET,
      });
      const signedIn = await credentials.signIn({
        userId: "ada",
        machine: null,
      });
      if (!signedIn.ok) throw new Error(`sign-in refused: ${signedIn.reason}`);
      const list = await assembleOperationList({ core: [] });
      const door = createCommandDoor(() =>
        Promise.resolve({
          meta,
          credentials,
          apiKeys: requireApiKeyAuth,
          changes: memoryChangeLimit(),
          limits: createCommandDoorLimits({
            store: createMemoryLimitStore(),
            secret: SECRET,
            singleInstance: true,
            transactions: { transactionOpenInFlow: () => false },
            clientAddress: () => "203.0.113.9",
            clientOf: rateLimitClient,
          }),
          phoneSignInAllowed: () => true,
          operations: () => Promise.resolve(list),
          actorFor: siteActorFor(site.adapter),
          siteState: commandDoorSiteReads,
          // The site's one run record, as the live door hands it; this suite runs no long operation.
          runs: () => getService("dataRuns"),
        })
      );
      const response = await door(
        new Request(`${SITE}/api/command/caller`, {
          method: "GET",
          headers: {
            authorization: `Bearer ${signedIn.accessToken}`,
            "nextly-protocol-version": "1",
          },
        }),
        ["command", "caller"]
      );
      expect(response.status).toBe(200);
      return {
        answer: (await response.json()) as Record<string, unknown>,
        site,
      };
    }

    it("says a staging site that is not held is staging, not held, at its stored schema version", async () => {
      expect((await callerAnswerOn("staging")).answer).toEqual({
        person: { id: "ada", name: "Ada" },
        credential: "cli-sign-in",
        agent: null,
        environment: "staging",
        held: false,
        schemaVersion: MIGRATION,
      });
    }, 180_000);

    it("says a held site is held, with the environment and held state the site's own readers give", async () => {
      // Not an environment: the site starts held, its environment from where its database is.
      const { answer, site } = await callerAnswerOn("prod");
      const [state, mode] = await Promise.all([
        currentSiteEnvironment(),
        siteHeldGate.now(),
      ]);
      // What `GET /api/environment/held` answers, from the same two readings.
      const heldRoute = await readHeldAnswer({
        adapter: site.adapter,
        logger: consoleLogger,
        state,
        mode,
        userId: null,
      });
      expect(heldRoute.held).toBe(true);
      expect(answer).toMatchObject({
        environment: state.environment,
        held: true,
        schemaVersion: MIGRATION,
      });
    }, 180_000);
  });
}
