/**
 * A super-admin's agent pass asking for a plugin's `critical` operation at the
 * site's command door, on every configured dialect: the site runs the fixture
 * plugin with its `pages import` declared critical, and the door is the real
 * one, with the running site's operation list (`siteOperationList`), real CLI
 * credentials on the site's own database, who each caller runs as
 * (`siteActorFor`), the AI access level as stored, and the site's own approval
 * requests.
 *
 * - On production the pass's call waits for the approval page: answered 202 as
 *   held, stored as a waiting approval request naming the pass as an agent
 *   pass and the super-admin as its person, the plugin's code never called and
 *   no page stored.
 * - On staging, which never uses the page, the same pass's same call runs and
 *   stores the page (the control). The pass, the operation, its level, its
 *   input and the AI access level are the ones the held call had; only the
 *   environment differs, so the hold is the page's and nothing else's.
 *
 * What separates a correct door from a plausible broken one: a door that let
 * a super-admin's agent past the page (the run stores the page on
 * production), one that judged a plugin's operation apart from core's and
 * never asked the policy about its level, one that answered the page with a
 * refusal rather than a held request, and one that held the run but recorded
 * it as the person's own sign-in or as someone else's.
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
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { ApprovalRequests } from "../../domains/agent-access/approvals/approval-requests";
import { forgetAILock, recordAILock } from "../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../domains/command-door/ai-access-level";
import type { SiteEnvironment } from "../../domains/environments/environments";
import { memoryChangeLimit } from "../../domains/agent-access/limits/__tests__/helpers/memory-change-limit";
import { createCommandDoorLimits } from "../../domains/limits/command-door-limits";
import { createMemoryLimitStore } from "../../domains/limits/memory-limit-store";
import { MetaService } from "../../domains/meta/services/meta-service";
import type { RiskLevel } from "../../operations/definition";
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

/** The level the plugin declares for its import here. */
const IMPORT_LEVEL: RiskLevel = "critical";

/** The door's answer to one call: its status and its body. */
interface Answer {
  status: number;
  body: Record<string, unknown>;
}

describe.each(getConfiguredTestDialects())(
  "a super-admin's agent asking for a plugin's critical operation (%s)",
  dialect => {
    let t: TestNextly;
    let meta: MetaService;
    let credentials: CliCredentialService;
    let approvals: ApprovalRequests;
    const { importPages } = pagesOperations();
    /** The plugin's import, declared critical: the same code, plan and permission. */
    const criticalImport = { ...importPages, level: IMPORT_LEVEL };
    /** Ada's agent pass, its credential, and the sign-in it was made from. */
    const pass = { token: "", credentialId: "", familyId: "" };
    /** The site's environment as the door reads it for each call. */
    let environment: SiteEnvironment = "production";
    let serve: (input: unknown) => Promise<Answer>;

    /** Every stored page's title, read as trusted test code. */
    async function storedTitles(): Promise<string[]> {
      const found = await t.nextly.find({ collection: PAGES });
      return (found.items as { title?: unknown }[])
        .map(page => String(page.title))
        .sort();
    }

    /** How many approval requests Ada's sign-in and its passes have made. */
    async function requestCount(): Promise<number> {
      const { total } = await approvals.listForFamily(pass.familyId, {
        limit: 10,
        offset: 0,
      });
      return total;
    }

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({
        dialect,
        plugins: [pagesPlugin([criticalImport])],
      });
      meta = new MetaService(t.adapter, consoleLogger);
      // Full, so the level lets an agent run every level and only the page
      // stands between the pass and a critical run.
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-full-${Math.random()}`,
        level: "full",
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
      // Ada, a super-admin, holds no role naming the pages: her authority is
      // what lets her create them.
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });
      const signedIn = await credentials.signIn({
        userId: "ada",
        machine: null,
      });
      if (!signedIn.ok) throw new Error(`sign-in refused: ${signedIn.reason}`);
      const ada = await credentials.verify(signedIn.accessToken, "command");
      if (!ada.ok) throw new Error("Ada's sign-in unverified");
      const issued = await credentials.issueAgentPass({
        from: ada.credential,
        agentName: "Build agent",
        machine: null,
      });
      if (!issued.ok) throw new Error(`pass refused: ${issued.reason}`);
      const verified = await credentials.verify(issued.accessToken, "command");
      if (!verified.ok) throw new Error("the pass is unverified");
      pass.token = issued.accessToken;
      pass.credentialId = verified.credential.credentialId;
      pass.familyId = verified.credential.familyId;

      approvals = new ApprovalRequests({
        db: t.adapter,
        notices: () => t.getService("noticesService"),
        credentials: cliCredentialStore(t.adapter),
      });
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
            clientAddress: () => "203.0.113.11",
            clientOf: rateLimitClient,
          }),
          phoneSignInAllowed: () => true,
          // The running site's own list, from the configuration it started with.
          operations: () => siteOperationList(),
          actorFor: siteActorFor(t.adapter),
          // The site's own reads, but for its environment, which each test sets.
          siteState: {
            ...commandDoorSiteReads,
            environment: () => Promise.resolve(environment),
          },
          runs: () => t.getService("dataRuns"),
          // The site's approval requests, where a run that needs the page is held.
          approvals: () => approvals,
        })
      );
      serve = async input => {
        const response = await door(
          new Request(`${SITE}/api/command`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${pass.token}`,
              "content-type": "application/json",
              "nextly-protocol-version": "1",
            },
            body: JSON.stringify({ operation: criticalImport.id, input }),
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
      vi.clearAllMocks();
      environment = "production";
      const stored = await t.nextly.find({ collection: PAGES });
      for (const page of stored.items as { id: string }[]) {
        await t.nextly.delete({ collection: PAGES, id: page.id });
      }
    });

    it("holds the run for the approval page on production, changing nothing, and runs the same call on staging", async () => {
      const input = { titles: ["Launch page"] };
      const held = await serve(input);
      expect(held.status).toBe(202);
      expect(held.body).toMatchObject({
        operation: criticalImport.id,
        status: "held",
        approval: { state: "waiting" },
      });

      // Stored as the agent pass's request, for Ada, holding the call as sent.
      const id = (held.body.approval as { id: string }).id;
      const request = await approvals.get(id);
      expect(request).toMatchObject({
        state: "waiting",
        callerKind: "agent-pass",
        personId: "ada",
        credentialId: pass.credentialId,
        agentName: "Build agent",
        door: "site",
        environment: "production",
      });
      expect(request?.items).toEqual([
        expect.objectContaining({
          operation: criticalImport.id,
          input,
          level: "critical",
        }),
      ]);
      expect(await requestCount()).toBe(1);
      // Nothing the operation would change is changed.
      expect(importPages.run).not.toHaveBeenCalled();
      expect(await storedTitles()).toEqual([]);

      // The control: the same pass's same call on staging runs, with
      // Ada's reach, and holds nothing.
      environment = "staging";
      const ran = await serve(input);
      expect(ran.status).toBe(200);
      expect(importPages.run).toHaveBeenCalledTimes(1);
      expect(await storedTitles()).toEqual(["Launch page"]);
      expect(await requestCount()).toBe(1);
    });
  }
);
