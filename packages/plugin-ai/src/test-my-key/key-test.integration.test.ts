/**
 * Test my key on a started site, with providers on this machine: the AI
 * settings' `POST /test` and core's `nextly.ai.test()` (what `nextly ai
 * test` asks, as the local person).
 *
 * - Every configured provider's key and every mapped role's model is
 *   checked, each fallback on a line of its own, with its model, its time
 *   and its cost; the image role from the provider's list, or not tested.
 * - Each check that sent something is a row of the usage ledger as the
 *   package's `test`, and a model that passes loses its untested mark.
 * - Each failure says why in plain words with its code: an unknown model,
 *   no access, a rate limit, no credit, no structured output, an address
 *   that can't be reached, a refused key, and a saved key the site's
 *   secret no longer opens.
 * - The provider echoes the key in every error's body and headers: none of
 *   it reaches the report, the route's answer or anything logged.
 * - A used-up budget fails each check in plain words, sending nothing and
 *   recording nothing, on the route and through core alike.
 * - A person without "Manage AI settings" is refused on the route (403) and
 *   through core, with nothing sent; trusted server code tests as every
 *   trusted AI call runs.
 */
import { isNotNull } from "@nextlyhq/plugin-sdk/db";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import type { AIKeyTestCheck, AIKeyTestReport } from "nextly/ai-contract";
import { ServiceContainer } from "nextly";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ledgerOf } from "../ledger/started";
import { usageTable } from "../ledger/tables";
import { AI_PLUGIN_NAME } from "../name";
import { aiPlugin } from "../plugin";
import { pipelineSiteOf } from "../pipeline/register";
import { pipelineRunner } from "../pipeline/runner";
import type { AIRuntime } from "../runtime";
import { keys as keysTable } from "../schema/tables";

import {
  startStubProvider,
  type StubProvider,
} from "./__tests__/stub-provider";

const SLOW = 120_000;
const PREFIX = ["plugins", "@nextlyhq", "plugin-ai"];

/** The key the site's environment gives the first provider. */
const KEY = "sk-the-server-key-in-plain-words-heron";
/** The key saved in the AI settings for the second provider. */
const SAVED_KEY = "sk-the-saved-key-in-plain-words-otter";
/** A wrong key, which the first provider refuses and echoes back. */
const WRONG_KEY = "sk-a-wrong-key-in-plain-words-finch";
const FIRST_SECRET = "the-first-site-secret-written-in-plain-words";
const OTHER_SECRET = "another-site-secret-also-written-in-plain-words";

/** Every key the suite uses, none of which may reach what the test says. */
const KEYS = [KEY, SAVED_KEY, WRONG_KEY];

/** The roles as the suite maps them first: every role, the writer with a fallback. */
const ROLES = {
  fast: { provider: "stub", model: "small" },
  writer: {
    provider: "stub",
    model: "words",
    fallback: { provider: "spare", model: "backup" },
  },
  vision: { provider: "stub", model: "eyes" },
  embedding: { provider: "stub", model: "vectors" },
  image: { provider: "stub", model: "painter" },
} as const;

/** Each model priced, so a check has a cost and a budget can be held to. */
const PRICES = {
  overrides: [
    ...[
      "small",
      "words",
      "eyes",
      "vectors",
      "plain",
      "unknown",
      "locked",
      "busy",
      "broke",
      "blind",
    ].map(model => ({
      provider: "stub",
      model,
      inUsdPerMillion: 1_000,
      outUsdPerMillion: 2_000,
    })),
    {
      provider: "spare",
      model: "backup",
      inUsdPerMillion: 1_000,
      outUsdPerMillion: 2_000,
    },
    {
      provider: "idle",
      model: "words",
      inUsdPerMillion: 1_000,
      outUsdPerMillion: 2_000,
    },
  ],
};

/** A check's line, as the suite compares it: what it says, not how long it took. */
function lineOf(check: AIKeyTestCheck) {
  return {
    kind: check.kind,
    provider: check.provider,
    role: check.role,
    fallback: check.fallback,
    model: check.model,
    result: check.result,
    code: check.code,
  };
}

describe.each(getConfiguredTestDialects())(
  "Test my key on %s",
  (dialect: TestDialect) => {
    let site: TestNextly;
    let stub: StubProvider;
    let spare: StubProvider;
    let runtime: AIRuntime | undefined;
    let ownerId = "";
    let ownerKey = "";
    let editorId = "";
    let editorKey = "";

    const route = async (
      method: "GET" | "PUT" | "POST",
      path: string,
      bearer: string,
      body?: unknown
    ): Promise<{ status: number; text: string; json: unknown }> => {
      const params = [...PREFIX, ...path.split("/").filter(Boolean)];
      const response = await createDynamicHandlers()[method](
        new Request(`http://localhost/api/${params.join("/")}`, {
          method,
          headers: {
            authorization: `Bearer ${bearer}`,
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ params }) }
      );
      const text = await response.text();
      return { status: response.status, text, json: JSON.parse(text) };
    };

    /** The test through the AI settings' route, as `bearer`: its report and its answer's text. */
    const routeTest = async (bearer: string) => {
      const answered = await route("POST", "test", bearer);
      expect(answered.status, answered.text).toBe(200);
      return {
        text: answered.text,
        report: (answered.json as { report: AIKeyTestReport }).report,
      };
    };

    const db = () => {
      const ledger = runtime === undefined ? undefined : ledgerOf(runtime);
      if (ledger === undefined) throw new Error("the AI plugin never started");
      return ledger.db;
    };

    /** The ledger's rows of key tests. */
    const testRows = async () =>
      (await db().select(usageTable).all()).filter(
        row => row.taskOwner === AI_PLUGIN_NAME && row.taskName === "test"
      );

    const clearRows = async () => {
      await db()
        .delete(usageTable)
        .where(isNotNull(db().table(usageTable).id));
    };

    const setRoles = async (roles: Record<string, unknown>) => {
      for (const [role, mapping] of Object.entries(roles)) {
        const saved = await route("PUT", `roles/${role}`, ownerKey, mapping);
        expect(saved.status, saved.text).toBe(200);
      }
    };

    /** Every line logged while `work` runs, to the console or the standard streams. */
    const logged = async <T>(work: () => Promise<T>) => {
      const lines: string[] = [];
      const keep = (...args: unknown[]) => {
        lines.push(args.map(arg => String(arg)).join(" "));
      };
      const spies = [
        vi.spyOn(console, "log").mockImplementation(keep),
        vi.spyOn(console, "info").mockImplementation(keep),
        vi.spyOn(console, "warn").mockImplementation(keep),
        vi.spyOn(console, "error").mockImplementation(keep),
        vi.spyOn(console, "debug").mockImplementation(keep),
      ];
      const writes = [process.stdout, process.stderr].map(stream => {
        const write = stream.write.bind(stream);
        return vi
          .spyOn(stream, "write")
          .mockImplementation((chunk: unknown, ...rest: unknown[]) => {
            lines.push(String(chunk));
            return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
          });
      });
      try {
        return { value: await work(), lines: lines.join("\n") };
      } finally {
        for (const spy of [...spies, ...writes]) spy.mockRestore();
      }
    };

    /**
     * Starts the site, under whatever `NEXTLY_SECRET` the environment then
     * holds: its owner (the first account, so its super admin) and a person
     * who may use AI and no more, each with a key; the second provider's key
     * saved in the AI settings, or `sealedRow` put in its place as another
     * start sealed it; each model priced; the roles mapped. The package makes
     * its runner at the first run, so an embedding then hands over the
     * runtime the ledger is reached through.
     */
    async function startSite(sealedRow?: {
      readonly provider: string;
      readonly sealedKey: string;
      readonly lastFour: string;
      readonly setAt: Date;
    }): Promise<void> {
      runtime = undefined;
      site = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        plugins: [
          aiPlugin(
            {
              providers: [
                {
                  kind: "openai-compatible",
                  id: "stub",
                  baseURL: stub.baseURL,
                  apiKeyEnv: "AI_STUB_KEY",
                },
                // Its key is the one saved in the AI settings: its variable
                // is never set.
                {
                  kind: "openai-compatible",
                  id: "spare",
                  baseURL: spare.baseURL,
                  apiKeyEnv: "AI_SPARE_KEY",
                },
                // Nothing listens here.
                {
                  kind: "openai-compatible",
                  id: "idle",
                  baseURL: "http://localhost:9/v1",
                },
              ],
            },
            started => {
              runtime = started;
              return pipelineRunner(started, {
                site: pipelineSiteOf(started),
              });
            }
          ),
        ],
      });
      // The site's first account is its super admin.
      const owner = await site.nextly.users.create({
        email: "owner@key-test.test",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      ownerId = String((owner.item as { id: string | number }).id);
      ownerKey = (
        await site.nextly.apiKeys.create({
          userId: ownerId,
          name: "owner",
          tokenType: "full-access",
          expiresIn: "unlimited",
        })
      ).key;
      // A person who may use AI and no more.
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
        email: "editor@key-test.test",
        password: "Password123!",
        data: { name: "Editor", isActive: true },
      });
      editorId = String((editor.item as { id: string | number }).id);
      const assigned = await new ServiceContainer(
        site.adapter
      ).userRoles.assignRoleToUser(editorId, String(role.item.id));
      if (!assigned.success) throw new Error(assigned.message);
      editorKey = (
        await site.nextly.apiKeys.create({
          userId: editorId,
          name: "editor",
          tokenType: "full-access",
          expiresIn: "unlimited",
        })
      ).key;
      const priced = await route("PUT", "prices", ownerKey, PRICES);
      expect(priced.status, priced.text).toBe(200);
      await setRoles(ROLES);
      await site.nextly.ai.embed({ overrideAccess: true, texts: ["warm"] });
      if (sealedRow === undefined) {
        const saved = await route("PUT", "keys/spare", ownerKey, {
          key: SAVED_KEY,
        });
        expect(saved.status, saved.text).toBe(200);
      } else {
        await db().insert(keysTable, {
          provider: sealedRow.provider,
          sealedKey: sealedRow.sealedKey,
          lastFour: sealedRow.lastFour,
          setBy: null,
          setAt: sealedRow.setAt,
        });
      }
    }

    beforeAll(async () => {
      vi.stubEnv("NEXTLY_SECRET", FIRST_SECRET);
      vi.stubEnv("AI_STUB_KEY", KEY);
      stub = await startStubProvider(() => KEY);
      spare = await startStubProvider(() => SAVED_KEY);
      await startSite();
    }, SLOW);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await site?.destroy();
      await Promise.allSettled([stub?.close(), spare?.close()]);
    });

    it(
      "checks every provider and role with its model, time and cost, records each as the package's test, and drops a passed model's untested mark",
      async () => {
        const before = await route("GET", "settings", ownerKey);
        expect(
          (before.json as { roles: { fast: { tested: string } } }).roles.fast
            .tested
        ).toBe("untested");
        await clearRows();

        const { report } = await routeTest(ownerKey);
        expect(report.checks.map(lineOf)).toEqual([
          {
            kind: "provider",
            provider: "stub",
            role: null,
            fallback: false,
            model: null,
            result: "passed",
            code: null,
          },
          {
            kind: "provider",
            provider: "spare",
            role: null,
            fallback: false,
            model: null,
            result: "passed",
            code: null,
          },
          {
            kind: "provider",
            provider: "idle",
            role: null,
            fallback: false,
            model: null,
            result: "not-tested",
            code: null,
          },
          {
            kind: "role",
            provider: "stub",
            role: "fast",
            fallback: false,
            model: "small",
            result: "passed",
            code: null,
          },
          {
            kind: "role",
            provider: "stub",
            role: "writer",
            fallback: false,
            model: "words",
            result: "passed",
            code: null,
          },
          {
            kind: "role",
            provider: "spare",
            role: "writer",
            fallback: true,
            model: "backup",
            result: "passed",
            code: null,
          },
          {
            kind: "role",
            provider: "stub",
            role: "vision",
            fallback: false,
            model: "eyes",
            result: "passed",
            code: null,
          },
          {
            kind: "role",
            provider: "stub",
            role: "embedding",
            fallback: false,
            model: "vectors",
            result: "passed",
            code: null,
          },
          // An OpenAI-compatible service lists no models: no image is made.
          {
            kind: "role",
            provider: "stub",
            role: "image",
            fallback: false,
            model: "painter",
            result: "not-tested",
            code: null,
          },
        ]);
        for (const check of report.checks) {
          const asked = check.kind === "role" && check.role !== "image";
          expect(check.ms === null, `${check.role} ms`).toBe(!asked);
          if (asked) {
            // 5 tokens in at $1,000 and 3 out at $2,000 a million: 11,000;
            // an embedding's 6 in: 6,000.
            expect(check.costMicroUsd).toBe(
              check.role === "embedding" ? 6_000 : 11_000
            );
          }
        }
        // The vision role is sent the tiny image.
        const vision = stub.requests.find(request => request.model === "eyes");
        expect(vision?.body).toContain("data:image/png;base64,iVBORw0KGgo");
        // The structured roles are asked for the shape.
        const fast = stub.requests.find(request => request.model === "small");
        expect(fast?.body).toContain("json");

        const rows = await testRows();
        expect(
          rows
            .map(row => [
              row.role,
              row.provider,
              row.model,
              row.result,
              row.startedBy,
              row.personId,
            ])
            .sort()
        ).toEqual(
          [
            ["embedding", "stub", "vectors", "kept", "api", ownerId],
            ["fast", "stub", "small", "kept", "api", ownerId],
            ["vision", "stub", "eyes", "kept", "api", ownerId],
            ["writer", "spare", "backup", "kept", "api", ownerId],
            ["writer", "stub", "words", "kept", "api", ownerId],
          ].sort()
        );
        expect(
          rows.map(row => row.costMicroUsd ?? 0).sort((a, b) => a - b)
        ).toEqual([6_000, 11_000, 11_000, 11_000, 11_000]);

        // Through core, as `nextly ai test` asks as its person.
        await clearRows();
        const viaCore = await site.nextly.ai.test({
          user: { id: ownerId },
          startedBy: "cli",
        });
        expect(viaCore.checks.map(lineOf)).toEqual(report.checks.map(lineOf));
        expect((await testRows()).map(row => row.startedBy)).toEqual([
          "cli",
          "cli",
          "cli",
          "cli",
          "cli",
        ]);

        const after = await route("GET", "settings", ownerKey);
        expect(
          (after.json as { roles: { fast: { tested: string } } }).roles.fast
            .tested
        ).toBe("tested");
      },
      SLOW
    );

    it(
      "says why each check failed, with its code, and keeps the echoed key out of the report, the answer and the logs",
      async () => {
        try {
          await clearRows();
          await setRoles({
            fast: { provider: "stub", model: "unknown" },
            writer: { provider: "stub", model: "locked" },
            vision: { provider: "stub", model: "busy" },
            embedding: { provider: "stub", model: "broke" },
          });
          const first = await logged(() => routeTest(ownerKey));
          const byRole = (report: AIKeyTestReport) =>
            Object.fromEntries(
              report.checks
                .filter(check => check.kind === "role" && !check.fallback)
                .map(check => [check.role, check])
            );
          const roles = byRole(first.value.report);
          expect(roles["fast"]).toMatchObject({
            result: "failed",
            code: "AI_MODEL_UNKNOWN",
            message:
              '"stub" doesn\'t know the model "unknown" the "fast" role names. Check the model\'s name in Settings › AI or in ai({ roles }).',
            docs: "https://nextlyhq.com/docs/cli/errors/ai-model-unknown",
          });
          expect(roles["writer"]).toMatchObject({ code: "AI_MODEL_NO_ACCESS" });
          expect(roles["vision"]).toMatchObject({ code: "AI_RATE_LIMITED" });
          expect(roles["embedding"]).toMatchObject({
            code: "AI_PROVIDER_QUOTA_USED_UP",
            message:
              "The provider says the account has no credit left. Check its billing.",
          });
          // The provider took the key each time.
          expect(first.value.report.checks[0]).toMatchObject({
            provider: "stub",
            result: "passed",
          });
          // Each sent something, so each is recorded, as failed.
          expect(
            (await testRows())
              .filter(row => row.provider === "stub")
              .map(row => row.result)
          ).toEqual(["failed", "failed", "failed", "failed"]);

          await setRoles({
            fast: { provider: "stub", model: "plain" },
            writer: { provider: "idle", model: "words" },
            // Takes the image in and answers without naming its colour.
            vision: { provider: "stub", model: "blind" },
          });
          const second = await logged(() => routeTest(ownerKey));
          const again = byRole(second.value.report);
          expect(again["fast"]).toMatchObject({
            code: "AI_STRUCTURED_OUTPUT_UNSUPPORTED",
          });
          expect(again["vision"]).toMatchObject({
            result: "failed",
            code: "AI_VISION_UNSUPPORTED",
            model: "blind",
          });
          expect(again["writer"]).toMatchObject({
            code: "AI_PROVIDER_UNREACHABLE",
            message: expect.stringContaining('"idle" at http://localhost:9'),
          });
          expect(
            second.value.report.checks.find(check => check.provider === "idle")
          ).toMatchObject({ kind: "provider", result: "not-tested" });

          // A provider that serves only the vision role, whose model answers
          // without naming the colour: the model was asked and answered, so
          // its key was accepted, even though the role failed.
          await setRoles({
            fast: { provider: "idle", model: "words" },
            writer: { provider: "idle", model: "words" },
            embedding: { provider: "idle", model: "words" },
            vision: { provider: "stub", model: "blind" },
          });
          const onlyVision = await logged(() => routeTest(ownerKey));
          expect(byRole(onlyVision.value.report)["vision"]).toMatchObject({
            result: "failed",
            code: "AI_VISION_UNSUPPORTED",
          });
          expect(
            onlyVision.value.report.checks.find(
              check => check.kind === "provider" && check.provider === "stub"
            )
          ).toMatchObject({
            result: "passed",
            message: "The key was accepted.",
          });

          // The wrong key: refused, and echoed back by the provider.
          vi.stubEnv("AI_STUB_KEY", WRONG_KEY);
          let third: Awaited<
            ReturnType<typeof logged<{ text: string; report: AIKeyTestReport }>>
          >;
          try {
            third = await logged(() => routeTest(ownerKey));
          } finally {
            vi.stubEnv("AI_STUB_KEY", KEY);
          }
          expect(third.value.report.checks[0]).toMatchObject({
            kind: "provider",
            provider: "stub",
            result: "failed",
            code: "AI_KEY_REFUSED",
            message: "The key was refused. Check AI_STUB_KEY.",
          });
          // The provider did echo it: in its body and its header.
          expect(stub.requests.length).toBeGreaterThan(0);

          for (const ran of [first, second, third]) {
            for (const key of KEYS) {
              expect(ran.value.text).not.toContain(key);
              expect(JSON.stringify(ran.value.report)).not.toContain(key);
              expect(ran.lines).not.toContain(key);
            }
          }
        } finally {
          // Mapped back for the cases after, however this one ends.
          await setRoles(ROLES);
        }
      },
      SLOW
    );

    it(
      "fails each check in plain words over a used-up budget, sending nothing and recording nothing, on the route and through core",
      async () => {
        await clearRows();
        const set = await route("PUT", "budgets", ownerKey, {
          site: "0.000001",
          perPerson: null,
          tasks: [],
        });
        expect(set.status, set.text).toBe(200);
        try {
          const sentBefore = stub.requests.length + spare.requests.length;
          const viaRoute = (await routeTest(ownerKey)).report;
          const viaCore = await site.nextly.ai.test({
            user: { id: ownerId },
            startedBy: "cli",
          });
          for (const report of [viaRoute, viaCore]) {
            const asked = report.checks.filter(
              check => check.kind === "role" && check.role !== "image"
            );
            expect(asked).toHaveLength(5);
            for (const check of asked) {
              expect(check).toMatchObject({
                result: "failed",
                code: "AI_BUDGET_USED_UP",
                ms: null,
                costMicroUsd: null,
              });
              expect(check.message).toContain(
                "it would take the site's monthly AI budget past its limit"
              );
              expect(check.message).toContain("Nothing was sent to a model.");
            }
            // No provider was asked anything, so none is judged.
            expect(
              report.checks
                .filter(check => check.kind === "provider")
                .map(check => check.result)
            ).toEqual(["not-tested", "not-tested", "not-tested"]);
          }
          expect(stub.requests.length + spare.requests.length).toBe(sentBefore);
          expect(await testRows()).toEqual([]);
        } finally {
          const cleared = await route("PUT", "budgets", ownerKey, {
            site: null,
            perPerson: null,
            tasks: [],
          });
          expect(cleared.status).toBe(200);
        }
      },
      SLOW
    );

    it(
      "refuses a person without Manage AI settings on the route and through core, sending nothing; trusted code tests",
      async () => {
        await clearRows();
        const sentBefore = stub.requests.length + spare.requests.length;
        const refused = await route("POST", "test", editorKey);
        expect(refused.status).toBe(403);
        const viaCore = await site.nextly.ai
          .test({ user: { id: editorId } })
          .then(
            () => undefined,
            (error: unknown) => error
          );
        expect(viaCore).toMatchObject({
          code: "FORBIDDEN",
          publicData: {
            reason: "no-permission",
            permission: "manage-ai-settings",
          },
        });
        expect(stub.requests.length + spare.requests.length).toBe(sentBefore);
        expect(await testRows()).toEqual([]);

        // Trusted server code, as every trusted AI call: no person, let through.
        const trusted = await site.nextly.ai.test({ overrideAccess: true });
        expect(trusted.checks.length).toBeGreaterThan(0);
        expect(new Set((await testRows()).map(row => row.personId))).toEqual(
          new Set([null])
        );
      },
      SLOW
    );
    // Last: it starts the site again, under another secret.
    it(
      "says a saved key the site's secret no longer opens needs entering again, and sends nothing with it",
      async () => {
        // The key as this start sealed it, for a start under another secret
        // to hold: what a changed NEXTLY_SECRET leaves.
        const [row] = (await db().select(keysTable).all()).filter(
          each => each.provider === "spare"
        );
        if (row === undefined) throw new Error("the key wasn't saved");
        await site.destroy();
        vi.stubEnv("NEXTLY_SECRET", OTHER_SECRET);
        await startSite(row);
        const sentBefore = spare.requests.length;
        const ran = await routeTest(ownerKey);
        const unreadable = {
          result: "failed",
          code: "AI_KEY_UNREADABLE",
          message:
            'The stored key for "spare" can\'t be read since the site secret changed. Enter it again in Settings › AI.',
        };
        expect(
          ran.report.checks.find(
            check => check.kind === "provider" && check.provider === "spare"
          )
        ).toMatchObject(unreadable);
        expect(
          ran.report.checks.find(
            check => check.role === "writer" && check.fallback
          )
        ).toMatchObject({ ...unreadable, ms: null, costMicroUsd: null });
        // The other provider's checks go on as before.
        expect(
          ran.report.checks.find(
            check => check.kind === "provider" && check.provider === "stub"
          )
        ).toMatchObject({ result: "passed" });
        expect(spare.requests.length).toBe(sentBefore);
        for (const key of KEYS) expect(ran.text).not.toContain(key);
      },
      SLOW
    );
  }
);
