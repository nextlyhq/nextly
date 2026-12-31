/**
 * Who an AI run is made as when an operation of the AI plugin starts it through
 * a site's command door, on every configured dialect: the site's own list and
 * its real door, with a person's real command-line sign-in, a pass made from
 * it, and two real API keys of theirs, one marked as an agent's.
 *
 * What separates a correct path from a plausible broken one: a key's run judged
 * or recorded as the person's own, an agent's run that names no agent, a pass
 * that spends at Read only, an operation of another plugin handed a caller, and
 * a used-up budget answered as a refusal that lost when to ask again.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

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
import type {
  AIAccessLevel,
  AIProvider,
  AIProviderRunRequest,
} from "../../../domains/ai/ai-contract";
import { forgetAILock, recordAILock } from "../../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../../domains/command-door/ai-access-level";
import { createCommandDoorLimits } from "../../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../../domains/limits/memory-limit-store";
import { MetaService } from "../../../domains/meta/services/meta-service";
import { NextlyError } from "../../../errors/nextly-error";
import type { OperationContext } from "../../../operations/definition";
import { consoleLogger } from "../../../shared/types";
import { definePlugin } from "../../plugin-context";
import type { PluginOperationDefinition } from "../../plugin-operations";
import { rateLimitClient } from "../../routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../test-nextly";
import { runAITaskAs } from "../run-as";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";
const PERMISSIONS = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
} as const;

type Credential = "signIn" | "pass" | "key" | "agentKey";

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

const codeOf = ({ body }: Answer): string | undefined =>
  (body.error as { code?: string } | undefined)?.code;

/** An operation that needs "Use AI" and runs `work` with its context. */
const operation = (
  noun: string,
  permission: PluginOperationDefinition["permission"],
  work: (context: OperationContext) => Promise<{ said: string }>
): PluginOperationDefinition => ({
  id: `${noun}.ask`,
  version: 1,
  command: [noun, "ask"],
  aliases: [],
  summary: "Ask",
  description: "Asks.",
  input: z.object({}),
  output: z.object({ said: z.string() }),
  level: permission.kind === "own-data" ? "read" : "draft",
  effects: {
    destroys: false,
    idempotent: false,
    outside: false,
    spendsAi: permission.kind !== "own-data",
  },
  doors: ["site"],
  permission,
  dryRun: permission.kind !== "own-data",
  long: false,
  examples: [{ summary: "Ask", input: {} }],
  exitCodes: [],
  stability: "experimental",
  plan: () => Promise.resolve({ steps: ["Ask"], triggers: [], target: {} }),
  run: work,
});

describe.each(getConfiguredTestDialects())(
  "an AI run an operation starts through the site's command door (%s)",
  dialect => {
    let t: TestNextly;
    let meta: MetaService;
    let serve: (operation: string, as: Credential) => Promise<Answer>;
    const tokens: Record<Credential, string> = {
      signIn: "",
      pass: "",
      key: "",
      agentKey: "",
    };
    let agentKeyId = "";
    let passId = "";
    /** What the provider was asked, in order. */
    let asked: AIProviderRunRequest[] = [];
    let refusal: NextlyError | undefined;
    /** Whether the other plugin's operation was handed a caller. */
    let otherHanded: boolean | undefined;

    const provider: AIProvider = {
      permissions: PERMISSIONS,
      status: () => ({ roles: { fast: true } }),
      run: request => {
        asked.push(request);
        if (refusal !== undefined) return Promise.reject(refusal);
        return Promise.resolve({
          output: { said: "hello" },
          usage: {
            model: "m",
            tokensIn: 1,
            tokensOut: 1,
            estimatedCostMicroUsd: 1,
          },
        });
      },
      stream: () => Promise.reject(new Error("not used here")),
      embed: () => Promise.reject(new Error("not used here")),
    };
    const ai = definePlugin({
      name: "@test/ai",
      version: "1.0.0",
      nextly: ">=0.0.0",
      provides: ["ai"],
      contributes: {
        services: { ai: () => provider },
        permissions: Object.values(PERMISSIONS).map(each => ({ ...each })),
        aiTasks: [
          {
            name: "greet",
            version: 1,
            title: "Greet",
            description: "Greets.",
            input: z.object({}),
            output: z.object({ said: z.string() }),
            role: "fast",
            instructions: "Greet.",
            resultGoesTo: "caller",
          },
        ],
        aiTaskOperations: tasks =>
          tasks.map(({ owner, name }) => ({
            ...operation(
              "ai",
              { kind: "permission", name: "use-ai" },
              async ({ aiCaller }) => {
                if (aiCaller === undefined) throw new Error("nobody named");
                const { output } = await runAITaskAs(
                  await aiCaller.identity(),
                  {
                    task: { owner, name },
                    input: {},
                    startedBy: "cli",
                    agent: aiCaller.agent,
                  }
                );
                return output as { said: string };
              }
            ),
          })),
      },
    });
    const other = definePlugin({
      name: "@test/other",
      version: "1.0.0",
      nextly: ">=0.0.0",
      contributes: {
        operations: [
          operation(
            "others",
            { kind: "own-data", reason: "Reads only its own rows." },
            context => {
              otherHanded = context.aiCaller !== undefined;
              return Promise.resolve({ said: "" });
            }
          ),
        ],
      },
    });

    const storeLevel = (level: AIAccessLevel) =>
      meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-${level}-${Math.random()}`,
        level,
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({ dialect, plugins: [ai, other] });
      meta = new MetaService(t.adapter, consoleLogger);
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
      const verified = await credentials.verify(tokens.signIn, "command");
      if (!verified.ok) throw new Error("the sign-in is unverified");
      const pass = await credentials.issueAgentPass({
        from: verified.credential,
        agentName: "Docs agent",
        machine: null,
      });
      if (!pass.ok) throw new Error(`pass refused: ${pass.reason}`);
      tokens.pass = pass.accessToken;
      const passRead = await credentials.verify(tokens.pass, "command");
      if (!passRead.ok) throw new Error("the pass is unverified");
      passId = passRead.credential.credentialId;
      for (const [name, forAgent] of [
        ["key", false],
        ["agentKey", true],
      ] as const) {
        const made = await t.getService("apiKeyService").createApiKey("ada", {
          name,
          tokenType: "full-access",
          expiresIn: "30d",
          ...(forAgent ? { forAgent } : {}),
        });
        tokens[name] = made.key;
        if (forAgent) agentKeyId = String(made.meta.id);
      }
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
          phoneSignInAllowed: () => true,
          operations: () => siteOperationList(),
          actorFor: siteActorFor(t.adapter),
          siteState: {
            ...commandDoorSiteReads,
            environment: () => Promise.resolve("staging" as const),
          },
          runs: () => t.getService("dataRuns"),
        })
      );
      serve = async (id, as) => {
        const response = await door(
          new Request(`${SITE}/api/command`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${tokens[as]}`,
              "content-type": "application/json",
              "nextly-protocol-version": "1",
            },
            body: JSON.stringify({ operation: id, input: {} }),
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

    beforeEach(async () => {
      asked = [];
      refusal = undefined;
      otherHanded = undefined;
      await storeLevel("drafts");
    });

    it("is the person's on their sign-in, names the agent on a pass and on an agent's key, and claims no command line for a key", async () => {
      for (const as of ["signIn", "pass", "key", "agentKey"] as const) {
        const answer = await serve("ai.ask", as);
        expect(answer.status, `${as}: ${JSON.stringify(answer.body)}`).toBe(
          200
        );
        expect(answer.body.result).toEqual({ said: "hello" });
      }
      expect(asked.map(each => each.personId)).toEqual(
        Array.from({ length: 4 }, () => "ada")
      );
      expect(asked.map(each => [each.startedBy, each.agent])).toEqual([
        ["cli", null],
        ["agent", { id: passId, name: "Docs agent" }],
        ["api", null],
        ["agent", { id: agentKeyId, name: expect.any(String) as string }],
      ]);
    });

    it("isn't made by an agent held to reading, and is by the person (control)", async () => {
      await storeLevel("read-only");
      for (const as of ["pass", "agentKey"] as const) {
        expect(codeOf(await serve("ai.ask", as)), as).toBe(
          "AI_ACCESS_LEVEL_EXCEEDED"
        );
      }
      expect(asked).toEqual([]);
      expect((await serve("ai.ask", "signIn")).status).toBe(200);
    });

    it("answers a used-up budget with its own status, words and when to ask again", async () => {
      refusal = new NextlyError({
        code: "AI_BUDGET_USED_UP",
        statusCode: 429,
        publicMessage: "It would take the budget past its limit.",
        publicData: { retryAfterSeconds: 60 },
      });
      const answer = await serve("ai.ask", "signIn");
      expect(answer.status).toBe(429);
      expect(answer.body.error).toMatchObject({
        code: "AI_BUDGET_USED_UP",
        message: "It would take the budget past its limit.",
        data: { retryAfterSeconds: 60 },
      });
    });

    it("can't be started by another plugin's operation, which is handed nobody", async () => {
      expect((await serve("others.ask", "signIn")).status).toBe(200);
      expect(otherHanded).toBe(false);
    });
  }
);
