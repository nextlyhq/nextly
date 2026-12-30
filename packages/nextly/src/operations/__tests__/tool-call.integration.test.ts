/**
 * The Activity log's rows for tool calls, in the database on every configured
 * dialect: how long each is kept, that the dashboard's feed leaves them out, and
 * that a row and another request's open transaction leave each other be.
 *
 * The rows a real endpoint writes are proved in `@nextlyhq/plugin-mcp`.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  account,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { readerOf } from "../../domains/audit/__tests__/activity-log-viewers";
import { pruneAuditData } from "../../domains/audit/prune";
import { resolveAuditRetentionConfig } from "../../domains/audit/retention-config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import type { ActivityLogService } from "../../services/dashboard/activity-log-service";
import { allResources } from "../../services/dashboard/readable-resources";
import { recordToolCall, type PluginToolCall } from "../run/tool-call";

const DAY_MS = 24 * 60 * 60 * 1000;

const callOf = (tool: string, changes: boolean): PluginToolCall => ({
  tool,
  changes,
  inputs: [],
  outcome: "done",
  requestId: "5b1c7f0e-9f0a-4b7e-8a52-0f6d3c1e2a4b",
});

describe.each(getConfiguredTestDialects())(
  "tool calls' rows (%s)",
  dialect => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /** A site, and one read and one change by a key that names no agent. */
    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({ dialect, collections: [] });
      const key = {
        actor: { type: "apiKey", id: "0a1b2c3d4e5f60718293a4b5" },
        agentName: null,
      } as const;
      await recordToolCall(key, callOf("get_workflow", false));
      await recordToolCall(key, callOf("submit_for_review", true));
      return current;
    }

    const toolsKept = async ({ adapter }: TestNextly) =>
      (
        await adapter.select<{ entryId: string }>("activity_log", {
          where: {
            and: [{ column: "collection", op: "=", value: "operation-runs" }],
          },
        })
      )
        .map(row => row.entryId)
        .sort();

    it("go after 30 days for a read, and stay as any change's do for a change", async () => {
      const site = await boot();
      const pruneIn = (days: number) =>
        pruneAuditData(
          {
            adapter: site.adapter,
            now: () => new Date(Date.now() + days * DAY_MS),
          },
          resolveAuditRetentionConfig()
        );
      await pruneIn(29);
      expect(await toolsKept(site)).toEqual([
        "get_workflow",
        "submit_for_review",
      ]);
      await pruneIn(31);
      expect(await toolsKept(site)).toEqual(["submit_for_review"]);
      await pruneIn(91);
      expect(await toolsKept(site)).toEqual([]);
    });

    it("stay out of the dashboard's feed, which an owner is shown all of", async () => {
      const site = await boot();
      const owner = await account(site, "owner", "Owner", minute(1));
      await makeSuperAdmin(site, owner);
      await site.adapter.insert("activity_log", {
        id: "a-change",
        userId: owner,
        actorType: "user",
        action: "update",
        collection: "settings",
        subjectKind: "settings",
        createdAt: new Date(),
      });
      const log = site.getService("activityLogService") as ActivityLogService;
      const { activities } = await log.getRecentActivity({
        scope: allResources(),
        caller: readerOf(owner),
      });
      expect(activities.map(({ id }) => id)).toEqual(["a-change"]);
    });

    it("neither end another request's open transaction nor go with it", async () => {
      const site = await boot();
      let opened: () => void = () => undefined;
      let goOn: () => void = () => undefined;
      const isOpen = new Promise<void>(resolve => (opened = resolve));
      const mayEnd = new Promise<void>(resolve => (goOn = resolve));
      const undone = site.adapter.transaction(async tx => {
        await tx.insert("activity_log", {
          id: "undone",
          userId: "u-1",
          action: "update",
          collection: "posts",
          createdAt: new Date(),
        });
        opened();
        await mayEnd;
        throw new Error("undo it");
      });
      await isOpen;
      // From a request of its own, while the other one's is still open.
      const recorded = recordToolCall(
        { actor: { type: "apiKey", id: "k-1" }, agentName: null },
        callOf("list_waiting_for_review", false)
      );
      await new Promise(resolve => setTimeout(resolve, 50));
      goOn();
      await expect(undone).rejects.toThrow();
      await recorded;
      expect(await toolsKept(site)).toContain("list_waiting_for_review");
      expect(
        await site.adapter.select("activity_log", {
          where: { and: [{ column: "id", op: "=", value: "undone" }] },
        })
      ).toEqual([]);
    });
  }
);
