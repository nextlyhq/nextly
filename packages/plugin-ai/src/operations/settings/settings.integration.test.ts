/**
 * The AI settings' summary and operations on a started site, on each dialect:
 *
 * - core's `nextly.ai.status({ settings: true })` gives the owner the package's summary: each
 *   provider and where its key comes from, the roles, the budgets and this month's spend, with
 *   no part of any key in it, and nothing sent anywhere (every fetch is refused while it reads);
 * - a person who may use AI and no more gets no summary;
 * - each settings operation reaches the store it names: a role's model, the site budget, and a
 *   key saved sealed, which the summary then reads back as "stored", never the key.
 *
 * What separates the wiring from a plausible broken one: a summary that calls a provider (the
 * fetch guard), one that carries a key's characters, an operation that never reaches its store,
 * and a summary handed to someone who may not manage AI's settings.
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import type { AISettingsSummary } from "nextly/ai-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { aiPlugin } from "../../plugin";

/** Obviously fake keys: the server's for OpenAI, and one saved for Anthropic. */
const SERVER_KEY = "sk-FAKE-server-key-000000000000Aa11";
const SAVED_KEY = "sk-ant-FAKE-saved-key-0000000000Bb22";
const SECRET = "a-site-secret-for-this-test-written-out-in-plain-words";

/** The operations the plugin contributes, by ID. */
function operationsOf(plugin: ReturnType<typeof aiPlugin>) {
  return new Map((plugin.contributes?.operations ?? []).map(op => [op.id, op]));
}

describe.each(getConfiguredTestDialects())(
  "the AI settings on %s",
  (dialect: TestDialect) => {
    let site: TestNextly;
    let plugin: ReturnType<typeof aiPlugin>;
    // Stands in for core's plugin transport (`ctx.fetch`), which the plugin is
    // handed at its start and sends every provider request through: nothing
    // in this suite may reach a provider, so each request is refused.
    const transport = vi.fn((_input: unknown, _init?: unknown) =>
      Promise.reject(new Error("a provider was reached"))
    );
    let ownerId = "";
    let editorId = "";

    /** Runs the plugin's operation `id` as the owner, as the run path hands it over. */
    const runAsOwner = async (id: string, input: unknown) => {
      const op = operationsOf(plugin).get(id);
      if (op === undefined) throw new Error(`no operation ${id}`);
      const parsed = await op.input["~standard"].validate(input);
      if (parsed.issues !== undefined) throw new Error(`bad input for ${id}`);
      return op.run(
        {
          door: "local",
          access: { kind: "person", person: { id: ownerId, name: "Owner" } },
          site: null,
          plan: null,
        },
        parsed.value
      );
    };

    /** The owner's summary, read with every fetch refused, the plugin's own transport included. */
    const summary = async (): Promise<AISettingsSummary | undefined> => {
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("the summary sent a request"));
      // The transport core hands the plugin at its start, through which every
      // provider request goes, is swapped for `transport` (refused, counted).
      transport.mockClear();
      try {
        return (
          await site.nextly.ai.status({ user: { id: ownerId }, settings: true })
        ).settings;
      } finally {
        expect(fetch).not.toHaveBeenCalled();
        expect(transport).not.toHaveBeenCalled();
        fetch.mockRestore();
      }
    };

    beforeAll(async () => {
      vi.stubEnv("OPENAI_API_KEY", SERVER_KEY);
      vi.stubEnv("NEXTLY_SECRET", SECRET);
      // Whatever the machine's own shell sets: Anthropic's key is the one
      // the suite saves, so none may come from the environment.
      vi.stubEnv("ANTHROPIC_API_KEY", undefined);
      plugin = aiPlugin({
        providers: [{ kind: "openai" }, { kind: "anthropic" }],
      });
      const init = plugin.init;
      plugin = {
        ...plugin,
        init: ctx =>
          init?.(
            new Proxy(ctx, {
              get: (target, name, receiver) =>
                name === "fetch"
                  ? transport
                  : Reflect.get(target, name, receiver),
            })
          ),
      };
      site = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        plugins: [plugin],
      });
      // The site's first account is its super admin.
      const owner = await site.nextly.users.create({
        email: "owner@ai-settings.test",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      ownerId = String((owner.item as { id: string | number }).id);
      const all = (
        await site.nextly.permissions.find({
          overrideAccess: true,
          limit: 1000,
        })
      ).items;
      const useAI = all.find(permission => permission.slug === "use-ai");
      if (useAI === undefined) throw new Error("no use-ai permission");
      const role = await site.nextly.roles.create({
        data: {
          name: "ai-user",
          slug: "ai-user",
          permissionIds: [String(useAI.id)],
        },
      });
      const editor = await site.nextly.users.create({
        email: "editor@ai-settings.test",
        password: "Password123!",
        data: { name: "Editor", isActive: true },
      });
      editorId = String((editor.item as { id: string | number }).id);
      const assigned = await new ServiceContainer(
        site.adapter
      ).userRoles.assignRoleToUser(editorId, String(role.item.id));
      if (!assigned.success) throw new Error(assigned.message);
    }, 120_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await site?.destroy();
    });

    it("gives the owner the summary, key sources only, sending nothing", async () => {
      const read = await summary();
      expect(read?.providers).toEqual([
        expect.objectContaining({
          id: "openai",
          key: "environment",
          variable: "OPENAI_API_KEY",
        }),
        expect.objectContaining({ id: "anthropic", key: "none" }),
      ]);
      expect(read?.budgets).toEqual([]);
      expect(read?.spentMicroUsd).toBe(0);
      expect(JSON.stringify(read)).not.toContain(SERVER_KEY.slice(-8));
    });

    it("gives no summary to a person who may use AI and no more", async () => {
      const status = await site.nextly.ai.status({
        user: { id: editorId },
        settings: true,
      });
      expect(status.configured).toBe(true);
      expect(status.settings).toBeUndefined();
    });

    it("keeps both of two first budget changes made at once, on a site with no budgets yet", async () => {
      await Promise.all([
        runAsOwner("ai.budgets.set", { siteUsd: "7" }),
        runAsOwner("ai.budgets.set", { perPersonUsd: "2" }),
      ]);
      const read = await summary();
      expect(read?.budgets).toEqual([
        {
          scope: "site",
          task: null,
          limitMicroUsd: 7_000_000,
          usedMicroUsd: 0,
        },
        {
          scope: "per-person",
          task: null,
          limitMicroUsd: 2_000_000,
          usedMicroUsd: null,
        },
      ]);
      await runAsOwner("ai.budgets.set", {
        siteUsd: "none",
        perPersonUsd: "none",
      });
    });

    it("keeps both of two budget changes made at once over saved budgets", async () => {
      await runAsOwner("ai.budgets.set", { siteUsd: "10", perPersonUsd: "1" });
      await Promise.all([
        runAsOwner("ai.budgets.set", { siteUsd: "20" }),
        runAsOwner("ai.budgets.set", { perPersonUsd: "5" }),
      ]);
      const read = await summary();
      expect(read?.budgets).toEqual([
        {
          scope: "site",
          task: null,
          limitMicroUsd: 20_000_000,
          usedMicroUsd: 0,
        },
        {
          scope: "per-person",
          task: null,
          limitMicroUsd: 5_000_000,
          usedMicroUsd: null,
        },
      ]);
      await runAsOwner("ai.budgets.set", {
        siteUsd: "none",
        perPersonUsd: "none",
      });
    });

    it("saves a role's model, the site budget and a key through the operations, read back by the summary", async () => {
      await runAsOwner("ai.roles.set", {
        role: "fast",
        provider: "openai",
        model: "gpt-4.1-mini",
      });
      await runAsOwner("ai.budgets.set", { siteUsd: "20" });
      const saved = await runAsOwner("ai.keys.save", {
        provider: "anthropic",
        key: SAVED_KEY,
      });
      expect(saved).toEqual({ provider: "anthropic", key: "stored" });
      const read = await summary();
      expect(read?.roles.fast).toEqual({
        provider: "openai",
        model: "gpt-4.1-mini",
        setIn: "settings",
        fallback: null,
      });
      expect(read?.budgets).toEqual([
        {
          scope: "site",
          task: null,
          limitMicroUsd: 20_000_000,
          usedMicroUsd: 0,
        },
      ]);
      expect(read?.providers[1]).toMatchObject({
        id: "anthropic",
        key: "stored",
      });
      expect(JSON.stringify(read)).not.toContain(SAVED_KEY.slice(-8));
    });

    it("puts the role's fallback in a role change's plan, so a waiting approval goes out of date when only the fallback changed", async () => {
      const op = operationsOf(plugin).get("ai.roles.set");
      if (op?.plan === undefined) throw new Error("no plan");
      const input = { role: "writer", provider: "openai", model: "gpt-4.1" };
      const planOf = async () =>
        op.plan?.(
          {
            door: "local",
            access: { kind: "person", person: { id: ownerId, name: "Owner" } },
            site: null,
          },
          input
        );
      await runAsOwner("ai.roles.set", input);
      const before = await planOf();
      await runAsOwner("ai.roles.set", {
        ...input,
        fallback: { provider: "anthropic", model: "claude-3-5-haiku-latest" },
      });
      const after = await planOf();
      expect(before?.target).not.toEqual(after?.target);
      expect(after?.target).toMatchObject({
        now: {
          fallback: { provider: "anthropic", model: "claude-3-5-haiku-latest" },
        },
      });
    });

    it("refuses, at a role change's plan, a model its role can't use, saving nothing", async () => {
      const op = operationsOf(plugin).get("ai.roles.set");
      if (op?.plan === undefined) throw new Error("no plan");
      const before = (await summary())?.roles.embedding ?? null;
      await expect(
        op.plan(
          {
            door: "local",
            access: { kind: "person", person: { id: ownerId, name: "Owner" } },
            site: null,
          },
          { role: "embedding", provider: "openai", model: "gpt-6-luna" }
        )
      ).rejects.toMatchObject({
        logContext: { reason: "ai-role-model-unsuitable" },
      });
      expect((await summary())?.roles.embedding ?? null).toEqual(before);
    });

    it("puts the saved key's revision in a key removal's plan, so a waiting removal goes out of date when the key is replaced", async () => {
      const op = operationsOf(plugin).get("ai.keys.remove");
      if (op?.plan === undefined) throw new Error("no plan");
      const planOf = async () =>
        op.plan?.(
          {
            door: "local",
            access: { kind: "person", person: { id: ownerId, name: "Owner" } },
            site: null,
          },
          { provider: "anthropic" }
        );
      await runAsOwner("ai.keys.save", {
        provider: "anthropic",
        key: SAVED_KEY,
      });
      const before = await planOf();
      // Replaced while the removal waits for approval, within the second.
      await runAsOwner("ai.keys.save", {
        provider: "anthropic",
        key: `${SAVED_KEY}x`,
      });
      const after = await planOf();
      expect(before?.target).not.toEqual(after?.target);
      // A revision, never the key nor any part of it.
      expect(JSON.stringify(after?.target)).not.toContain(SAVED_KEY.slice(-4));
    });
  }
);
