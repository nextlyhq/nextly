/**
 * A plugin's operations through the site's command door, on every configured
 * dialect: the site runs the fixture plugin (`pages export`, a read, and
 * `pages import`, a draft write), and the door is the real one, with its
 * operation list as the running site assembles it from the configuration it
 * started with (`siteOperationList`), real CLI credentials on the site's own
 * database, who each caller runs as (`siteActorFor`), and the AI access level
 * as stored.
 *
 * - A person whose sign-in lacks the write's permission is refused by the run
 *   path's own check, the permission named, the plugin's code never called and
 *   nothing stored; a person who holds it stores the pages (the control).
 * - An agent pass is capped by the AI access level as a core operation is: at
 *   Read only the plugin's read runs and its write is refused as above the
 *   level, nothing stored; at Drafts the write runs.
 *
 * What separates a correct door from a plausible broken one: a door whose list
 * holds core's operations alone answers every plugin call as an unknown
 * operation; a door with a check of its own for plugins, or none, would let
 * Ed's write through, or refuse it with another code; a cap that judged
 * plugins apart would let the pass write at Read only.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  createCliCredentialService,
  type CliCredentialService,
} from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { requireApiKeyAuth } from "../../auth/middleware";
import {
  siteActorFor,
  siteOperationList,
} from "../../api/command-door/site-actor";
import { createCommandDoor } from "../../api/command-door/route";
import { commandDoorSiteReads } from "../../api/command-door/site-state";
import { account, minute } from "../../cli/__tests__/helpers/local-people";
import type { AIAccessLevel } from "../../domains/ai/ai-contract";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import { memoryChangeLimit } from "../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import { MetaService } from "../../domains/meta/services/meta-service";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import { consoleLogger } from "../../shared/types";
import { rateLimitClient } from "../routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../test-nextly";

import {
  PAGES,
  pagesOperations,
  pagesPlugin,
} from "./fixtures/pages-operations-plugin";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";

/** The door's answer to one call: its status and its body. */
interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** The error code of an answer, or undefined for one that is not an error. */
function codeOf(answer: Answer): string | undefined {
  return (answer.body.error as { code?: string } | undefined)?.code;
}

describe.each(getConfiguredTestDialects())(
  "a plugin's operations through the site's command door (%s)",
  dialect => {
    let t: TestNextly;
    let meta: MetaService;
    let credentials: CliCredentialService;
    const operations = pagesOperations();
    /** Ed's sign-in, Cy's sign-in, and an agent pass made from Cy's. */
    const tokens = { ed: "", cy: "", pass: "" };
    let serve: (
      operation: string,
      input: unknown,
      token: string
    ) => Promise<Answer>;

    /** Store `level` as the setting, as a change in Settings would. */
    async function storeLevel(level: AIAccessLevel): Promise<void> {
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-${level}-${Math.random()}`,
        level,
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
    }

    /** Every stored page's title, read as trusted test code. */
    async function storedTitles(): Promise<string[]> {
      const found = await t.nextly.find({ collection: PAGES });
      return (found.items as { title?: unknown }[])
        .map(page => String(page.title))
        .sort();
    }

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({
        dialect,
        plugins: [pagesPlugin(Object.values(operations))],
      });
      meta = new MetaService(t.adapter, consoleLogger);
      // Ed may read the pages and not create them; Cy may do both.
      await account(t, "ed", "Ed", minute(1));
      await giveRole(t, "ed", await role(t, "reader", [["read", PAGES]]));
      await account(t, "cy", "Cy", minute(2));
      await giveRole(
        t,
        "cy",
        await role(t, "writer", [
          ["read", PAGES],
          ["create", PAGES],
        ])
      );
      credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });
      for (const who of ["ed", "cy"] as const) {
        const made = await credentials.signIn({ userId: who, machine: null });
        if (!made.ok) throw new Error(`sign-in refused: ${made.reason}`);
        tokens[who] = made.accessToken;
      }
      const cy = await credentials.verify(tokens.cy, "command");
      if (!cy.ok) throw new Error("Cy's sign-in unverified");
      const issued = await credentials.issueAgentPass({
        from: cy.credential,
        agentName: "Import agent",
        machine: null,
      });
      if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);
      tokens.pass = issued.accessToken;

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
          // The running site's own list, from the configuration it started with.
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
      serve = async (operation, input, token) => {
        const response = await door(
          new Request(`${SITE}/api/command`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              "nextly-protocol-version": "1",
            },
            body: JSON.stringify({ operation, input }),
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
      recordAILock({ environment: {} });
      // The plugin's own code is a spy: each test counts its own calls.
      vi.clearAllMocks();
      // Each test starts from no pages.
      const stored = await t.nextly.find({ collection: PAGES });
      for (const page of stored.items as { id: string }[]) {
        await t.nextly.delete({ collection: PAGES, id: page.id });
      }
    });

    it("refuses a person without the plugin's write permission in the run path's own check, naming it, storing nothing", async () => {
      await storeLevel("full");
      const refused = await serve(
        "pages.import",
        { titles: ["By Ed"] },
        tokens.ed
      );
      expect(refused.status).toBe(403);
      expect(codeOf(refused)).toBe("ACTING_PERSON_NOT_PERMITTED");
      expect((refused.body.error as { message: string }).message).toContain(
        `\`create-${PAGES}\``
      );
      expect(operations.importPages.run).not.toHaveBeenCalled();
      expect(await storedTitles()).toEqual([]);

      // The control: Cy holds it, and the plugin's own code stores the pages.
      const ran = await serve("pages.import", { titles: ["By Cy"] }, tokens.cy);
      expect(ran.status).toBe(200);
      expect(operations.importPages.run).toHaveBeenCalledTimes(1);
      expect(await storedTitles()).toEqual(["By Cy"]);
    });

    it("caps an agent pass by the AI access level as it caps a core operation", async () => {
      await storeLevel("read-only");
      const read = await serve("pages.export", {}, tokens.pass);
      expect(read.status).toBe(200);
      expect(read.body.result).toEqual({ titles: [] });
      const capped = await serve(
        "pages.import",
        { titles: ["By the agent"] },
        tokens.pass
      );
      expect(capped.status).toBe(403);
      expect(codeOf(capped)).toBe("AI_ACCESS_LEVEL_EXCEEDED");
      expect(operations.importPages.run).not.toHaveBeenCalled();
      expect(await storedTitles()).toEqual([]);

      // At Drafts the same pass runs the draft write, as Cy may.
      await storeLevel("drafts");
      const ran = await serve(
        "pages.import",
        { titles: ["By the agent"] },
        tokens.pass
      );
      expect(ran.status).toBe(200);
      expect(await storedTitles()).toEqual(["By the agent"]);
    });
  }
);
