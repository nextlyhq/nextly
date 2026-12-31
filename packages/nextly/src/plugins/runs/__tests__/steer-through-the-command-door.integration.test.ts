/**
 * Who a run's kind is told of when `nextly jobs cancel`, `resume` and `get`
 * reach a site, on every configured dialect: the site's own list of operations
 * and its real command door, with a person's real command-line sign-in and two
 * real API keys of theirs. All three hold every permission, so only the kind
 * tells them apart: it lets a run be steered, and its result be read, by the
 * credential the run says it was started on. A resume is kept for a person as
 * well: a key its kind lets steer the run is still refused one.
 *
 * What separates a correct path from a plausible broken one: a key taken for
 * its person, which would steer what they started signed in; a sign-in told of
 * as a key; and one key taken for another.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createCommandDoor } from "../../../api/command-door/route";
import {
  siteActorFor,
  siteOperationList,
} from "../../../api/command-door/site-actor";
import { commandDoorSiteReads } from "../../../api/command-door/site-state";
import { createCliCredentialService } from "../../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../../auth/cli-credentials/store";
import { requireApiKeyAuth } from "../../../auth/middleware";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../../cli/__tests__/helpers/local-people";
import { memoryChangeLimit } from "../../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
import { forgetAILock, recordAILock } from "../../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../../domains/command-door/ai-access-level";
import {
  defineRunKind,
  type RunSteerer,
} from "../../../domains/data/runs/run-kinds";
import type { RunView } from "../../../domains/data/runs/run-view";
import { createCommandDoorLimits } from "../../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../../domains/limits/memory-limit-store";
import { MetaService } from "../../../domains/meta/services/meta-service";
import { consoleLogger } from "../../../shared/types";
import { definePlugin, type PluginContext } from "../../plugin-context";
import { rateLimitClient } from "../../routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../test-nextly";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";

/** Ada's own sign-in, and the two keys she made. */
type Credential = "signIn" | "oneKey" | "otherKey";

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** The error code of an answer, or undefined for one that is not an error. */
const codeOf = ({ body }: Answer): string | undefined =>
  (body.error as { code?: string } | undefined)?.code;

describe.each(getConfiguredTestDialects())(
  "a run steered through the site's command door (%s)",
  dialect => {
    let t: TestNextly;
    let ctx: PluginContext | undefined;
    let serve: (
      operation: string,
      id: string,
      as: Credential
    ) => Promise<Answer>;
    const tokens: Record<Credential, string> = {
      signIn: "",
      oneKey: "",
      otherKey: "",
    };
    /** Each key's id; none for a sign-in. */
    const keyIds: Record<Credential, string | null> = {
      signIn: null,
      oneKey: null,
      otherKey: null,
    };
    /** Who the kind was told of, in order. */
    let told: { id: string; key: string | null }[] = [];

    const startedOn = (steerer: RunSteerer, run: RunView) => {
      told.push({ id: steerer.id, key: steerer.apiKeyId ?? null });
      return Promise.resolve(
        (steerer.apiKeyId ?? null) ===
          (run.input as { startedOn: string | null }).startedOn
      );
    };
    const plugin = definePlugin({
      name: "@test/steered",
      version: "1.0.0",
      nextly: ">=0.0.0",
      contributes: {
        runKinds: [
          defineRunKind<{ startedOn: string | null }, { i: number }>({
            kind: "test-steered.work",
            start: () =>
              Promise.resolve({ position: { i: 0 }, stage: "s", counts: {} }),
            // Pauses at its first step, and ends at the next.
            step: ({ position }) =>
              Promise.resolve({
                position: { i: position.i + 1 },
                stage: "s",
                counts: {},
                ...(position.i === 0
                  ? { pause: { reason: { code: "waits", text: "Waits." } } }
                  : { finished: { result: { made: "a thing" } } }),
              }),
            maySteer: startedOn,
            mayRead: startedOn,
          }),
        ],
      },
      init(started) {
        ctx = started;
      },
    });

    const runs = () => {
      if (ctx === undefined) throw new Error("the plugin never started");
      return ctx.services.runs;
    };
    /** A run started on `as`, paused. */
    const pausedRun = async (as: Credential): Promise<string> => {
      const { id } = await runs().start({
        kind: "test-steered.work",
        input: { startedOn: keyIds[as] },
      });
      await runs().driveNow(id);
      expect((await runs().get(id))?.state).toBe("paused");
      return id;
    };

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({ dialect, plugins: [plugin] });
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      const credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });
      const signedIn = await credentials.signIn({
        userId: "ada",
        machine: null,
      });
      if (!signedIn.ok) throw new Error(`refused: ${signedIn.reason}`);
      tokens.signIn = signedIn.accessToken;
      for (const name of ["oneKey", "otherKey"] as const) {
        const made = await t.getService("apiKeyService").createApiKey("ada", {
          name,
          tokenType: "full-access",
          expiresIn: "30d",
        });
        tokens[name] = made.key;
        keyIds[name] = String(made.meta.id);
      }

      const meta = new MetaService(t.adapter, consoleLogger);
      // A site with no level stored reads Off, and its door is shut to everyone.
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: "test-full",
        level: "full",
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
      const door = createCommandDoor(() =>
        Promise.resolve({
          meta,
          credentials,
          apiKeys: requireApiKeyAuth,
          limits: createCommandDoorLimits({
            store: createMemoryLimitStore(),
            secret: SECRET,
            singleInstance: true,
            transactions: { transactionOpenInFlow: () => false },
            clientAddress: () => "203.0.113.9",
            clientOf: rateLimitClient,
          }),
          changes: memoryChangeLimit(),
          phoneSignInAllowed: () => true,
          operations: () => siteOperationList(),
          actorFor: siteActorFor(t.adapter),
          // Staging, so no run here waits for the approval page.
          siteState: {
            ...commandDoorSiteReads,
            environment: () => Promise.resolve("staging" as const),
          },
          runs: () => t.getService("dataRuns"),
        })
      );
      serve = async (operation, id, as) => {
        const response = await door(
          new Request(`${SITE}/api/command`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${tokens[as]}`,
              "content-type": "application/json",
              "nextly-protocol-version": "1",
            },
            body: JSON.stringify({ operation, input: { id } }),
          }),
          ["command"]
        );
        return {
          status: response.status,
          body: (await response.json()) as Record<string, unknown>,
        };
      };
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(() => {
      told = [];
    });

    it.each([
      { operation: "jobs.cancel", after: "cancelled", takesKeys: true },
      { operation: "jobs.resume", after: "queued", takesKeys: false },
    ] as const)(
      "$operation tells the run's kind which key asks, and of none for a sign-in",
      async ({ operation, after, takesKeys }) => {
        const all: readonly Credential[] = ["signIn", "oneKey", "otherKey"];
        for (const owner of all) {
          const id = await pausedRun(owner);
          for (const as of all.filter(each => each !== owner)) {
            told = [];
            const refused = await serve(operation, id, as);
            expect(codeOf(refused), `${as} on ${owner}'s`).toBe(
              "BACKGROUND_RUN_STEER_REFUSED"
            );
            expect(told).toContainEqual({ id: "ada", key: keyIds[as] });
            expect(new Set(told.map(each => each.key)).size).toBe(1);
            expect((await runs().get(id))?.state).toBe("paused");
          }
          told = [];
          const steered = await serve(operation, id, owner);
          expect(told).toContainEqual({ id: "ada", key: keyIds[owner] });
          if (owner !== "signIn" && !takesKeys) {
            // Its kind lets it, so the refusal is the operation's own.
            expect(codeOf(steered)).toBe("OPERATION_KEPT_FOR_PERSON");
            expect((await runs().get(id))?.state).toBe("paused");
            continue;
          }
          expect(steered.status, JSON.stringify(steered.body)).toBe(200);
          expect((await runs().get(id))?.state).toBe(after);
        }
      }
    );

    it("shows what a run made to the key it was started on, and not to another", async () => {
      const id = await pausedRun("oneKey");
      await runs().resume(id);
      await runs().driveNow(id);
      expect((await runs().get(id))?.state).toBe("done");
      const resultFor = async (as: Credential) =>
        JSON.stringify((await serve("jobs.get", id, as)).body);
      expect(await resultFor("oneKey")).toContain("a thing");
      expect(await resultFor("otherKey")).not.toContain("a thing");
      expect(await resultFor("signIn")).not.toContain("a thing");
      expect(told.map(each => each.key)).toEqual(
        expect.arrayContaining([keyIds.oneKey, keyIds.otherKey, null])
      );
    });
  }
);
