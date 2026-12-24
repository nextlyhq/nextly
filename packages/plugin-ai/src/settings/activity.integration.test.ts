/**
 * Every AI settings save is recorded once, from either door: the admin's
 * routes (`api` for an API key, as here) and the command line's operations
 * (`cli`). For keys, roles, budgets and prices, each save writes exactly one
 * activity row naming what changed and the door, and no row carries a key,
 * any part of one, or a digest of one.
 *
 * What separates one recorder from a plausible broken one: a door that
 * records nothing (the command line's budgets did), a save recorded twice
 * (a route writing a row beside its store's), and a row that quotes a key.
 */
import { createHash } from "node:crypto";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { AI_SETTINGS_OPERATIONS } from "nextly/ai-contract";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { BUDGET_AUDIT_KINDS } from "../budgets/audit";
import { KEY_AUDIT_KINDS, ROLE_AUDIT_KINDS } from "../keys/audit";
import { aiPlugin } from "../plugin";

/** Obviously fake keys, one saved through each door. */
const ROUTE_KEY = "sk-ant-FAKE-route-key-00000000000Cc33";
const COMMAND_KEY = "sk-ant-FAKE-command-key-000000000Dd44";
const SECRET = "a-site-secret-for-this-test-written-out-in-plain-words";
const PREFIX = ["plugins", "@nextlyhq", "plugin-ai"];

/** An activity row as read back. */
interface ActivityRow {
  id: string;
  kind: string;
  metadata: unknown;
  [column: string]: unknown;
}

describe.each(getConfiguredTestDialects())(
  "every AI settings save, recorded once from either door, on %s",
  (dialect: TestDialect) => {
    let site: TestNextly;
    let plugin: ReturnType<typeof aiPlugin>;
    let ownerId = "";
    let ownerKey = "";

    const rows = () =>
      site.adapter.executeQuery<ActivityRow>("SELECT * FROM audit_log");

    /** What `act` added to the activity log. */
    const added = async (act: () => Promise<unknown>) => {
      const before = new Set((await rows()).map(row => String(row.id)));
      await act();
      return (await rows())
        .filter(row => !before.has(String(row.id)))
        .map(row => ({
          ...row,
          metadata:
            typeof row.metadata === "string"
              ? (JSON.parse(row.metadata) as Record<string, unknown>)
              : (row.metadata as Record<string, unknown>),
        }));
    };

    /** A package route through core's handler, with the owner's API key. */
    const route = async (method: "PUT", path: string, body: unknown) => {
      const params = [...PREFIX, ...path.split("/").filter(Boolean)];
      const response = await createDynamicHandlers()[method](
        new Request(`http://localhost/api/${params.join("/")}`, {
          method,
          headers: {
            authorization: `Bearer ${ownerKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ params }) }
      );
      expect(response.status).toBe(200);
    };

    /** The plugin's operation `id` run as the owner, as the command line runs it. */
    const command = async (id: string, input: unknown) => {
      const op = (plugin.contributes?.operations ?? []).find(
        each => each.id === id
      );
      if (op === undefined) throw new Error(`no operation ${id}`);
      const parsed = await op.input["~standard"].validate(input);
      if (parsed.issues !== undefined) throw new Error(`bad input for ${id}`);
      await op.run(
        {
          door: "local",
          access: { kind: "person", person: { id: ownerId, name: "Owner" } },
          site: null,
          plan: null,
        },
        parsed.value
      );
    };

    /** No row may carry a key, its last four characters, or a digest of it. */
    const quotesNoKey = (written: unknown[], key: string) => {
      const text = JSON.stringify(written);
      expect(text).not.toContain(key);
      expect(text).not.toContain(key.slice(-4));
      expect(text).not.toContain(
        createHash("sha256").update(key).digest("hex").slice(0, 16)
      );
    };

    beforeAll(async () => {
      vi.stubEnv("NEXTLY_SECRET", SECRET);
      vi.stubEnv("OPENAI_API_KEY", undefined);
      vi.stubEnv("ANTHROPIC_API_KEY", undefined);
      plugin = aiPlugin({
        providers: [{ kind: "openai" }, { kind: "anthropic" }],
      });
      site = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        plugins: [plugin],
      });
      const owner = await site.nextly.users.create({
        email: "owner@ai-activity.test",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      ownerId = String((owner.item as { id: string | number }).id);
      ownerKey = (
        await site.nextly.apiKeys.create({
          userId: ownerId,
          name: "owner-key",
          tokenType: "full-access",
          expiresIn: "unlimited",
        })
      ).key;
    }, 120_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await site?.destroy();
    });

    it("records a key saved from the admin once, naming the provider and door, never the key", async () => {
      const written = await added(() =>
        route("PUT", "keys/anthropic", { key: ROUTE_KEY })
      );
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({
        kind: KEY_AUDIT_KINDS.added,
        metadata: { provider: "anthropic", via: "api" },
      });
      quotesNoKey(written, ROUTE_KEY);
    });

    it("records a key saved from the command line once, naming the provider and door, never the key", async () => {
      const written = await added(() =>
        command(AI_SETTINGS_OPERATIONS.saveKey, {
          provider: "anthropic",
          key: COMMAND_KEY,
        })
      );
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({
        kind: KEY_AUDIT_KINDS.replaced,
        metadata: { provider: "anthropic", via: "cli" },
      });
      quotesNoKey(written, COMMAND_KEY);
    });

    it("records a role set from the admin once, with its model and door", async () => {
      const written = await added(() =>
        route("PUT", "roles/writer", {
          provider: "openai",
          model: "a-writer-model",
        })
      );
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({
        kind: ROLE_AUDIT_KINDS.set,
        metadata: {
          role: "writer",
          provider: "openai",
          model: "a-writer-model",
          via: "api",
        },
      });
    });

    it("records a role set from the command line once, with its model and door", async () => {
      const written = await added(() =>
        command(AI_SETTINGS_OPERATIONS.setRole, {
          role: "writer",
          provider: "anthropic",
          model: "another-writer-model",
        })
      );
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({
        kind: ROLE_AUDIT_KINDS.set,
        metadata: { role: "writer", provider: "anthropic", via: "cli" },
      });
    });

    it("records budgets saved from the admin once, with what they were saved as and the door", async () => {
      const written = await added(() =>
        route("PUT", "budgets", { site: "20", perPerson: null, tasks: [] })
      );
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({
        kind: BUDGET_AUDIT_KINDS.budgetsSaved,
        metadata: { siteUsd: "20", perPersonUsd: "none", via: "api" },
      });
    });

    it("records budgets set from the command line once, with what they were saved as and the door", async () => {
      const written = await added(() =>
        command(AI_SETTINGS_OPERATIONS.setBudgets, { perPersonUsd: "3" })
      );
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({
        kind: BUDGET_AUDIT_KINDS.budgetsSaved,
        metadata: { siteUsd: "20", perPersonUsd: "3", via: "cli" },
      });
    });

    it("records prices saved from the admin once, with how many and the door", async () => {
      const written = await added(() =>
        route("PUT", "prices", {
          overrides: [
            {
              provider: "openai",
              model: "a-priced-model",
              inUsdPerMillion: 1,
              outUsdPerMillion: 2,
            },
          ],
        })
      );
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({
        kind: BUDGET_AUDIT_KINDS.pricesSaved,
        metadata: { prices: 1, via: "api" },
      });
    });
  }
);
