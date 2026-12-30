/**
 * AI jobs over many entries on a started site: estimated, started, run a pass
 * at a time, steered and resumed through the package's routes, by real
 * sessions and real API keys, against a model server on this machine.
 *
 * Every case counts what the model server was asked, since that is what the
 * owner pays for. What separates a right job from a plausible wrong one: an
 * entry asked about twice after a stop, an entry burnt by a pause, a job that
 * goes on for somebody who lost the right, a result written into an entry, and
 * a field the starter isn't shown sent to a model.
 */
process.env["NEXTLY_SECRET"] =
  process.env["NEXTLY_SECRET"] ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  definePlugin,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import { isNotNull } from "@nextlyhq/plugin-sdk/db";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { spendTable, usageTable } from "../ledger/tables";
import { pipelineSiteOf } from "../pipeline/register";
import { pipelineRunner } from "../pipeline/runner";
import { aiPlugin } from "../plugin";
import { cache, suggestions } from "../schema/tables";
import {
  startScriptedModelServer,
  type ScriptedReply,
  type StubModelServer,
} from "../test-support/stub-model-server";

import { BULK_KIND } from "./job";
import { OUTAGE_FAILURES } from "./progress";

const SLOW = 180_000;
const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const PREFIX = "plugins/@nextlyhq/plugin-ai/bulk";
const OWNER = "@test/words";
/** What only some may read, which no run for the others may send. */
const NOTES = "for-the-owner-alone";

/** The stub model's price, in dollars per million tokens. */
const PRICE = { inUsdPerMillion: 1_000, outUsdPerMillion: 2_000 };
/** What the tasks say one entry takes, and what that is estimated at: 201 dollars. */
const HINT = { inputTokens: 1_000, outputTokens: 100_000 };
const ESTIMATED = 201_000_000;
/** What each answer says it used, and what that cost: 200 dollars and half a cent. */
const ANSWER = {
  answer: { alt: "From AI" },
  tokensIn: 5,
  tokensOut: 100_000,
} as const;
const COST = 200_005_000;

const RUNS_BULK = [
  "use-ai",
  "run-bulk-ai-jobs",
  "read-posts",
  "update-posts",
] as const;

type Doc = Record<string, unknown>;
type Who = { cookie: string } | { bearer: string } | null;
interface Person {
  readonly id: string;
  readonly roleId: string;
  readonly as: { cookie: string };
}

const task = (name: string, over: Doc = {}) => ({
  name,
  version: 1,
  title: `Write ${name}`,
  description: `The ${name} task.`,
  input: z.object({}),
  output: z.object({ alt: z.string() }),
  role: "fast" as const,
  instructions: "Describe the entry in one sentence.",
  reads: ["title", "notes"],
  resultGoesTo: "suggestion" as const,
  bulk: true,
  costHint: HINT,
  toResult: (output: unknown) => (output as { alt: string }).alt,
  ...over,
});

describe.each(getConfiguredTestDialects())(
  "AI jobs over many entries on %s",
  (dialect: TestDialect) => {
    let site: TestNextly;
    let server: StubModelServer;
    let ctx: PluginContext | undefined;
    /** What the model does with its n-th request of a case. */
    let reply: (count: number) => ScriptedReply | Promise<ScriptedReply>;
    /** Requests made before the case began. */
    let before = 0;
    let owner: Person;
    /** The one person shown the notes; read by their rule, so set apart from {@link owner}. */
    let ownerId = "";
    let runner: Person;
    let made = 0;

    const plugin = (): PluginContext => {
      if (ctx === undefined) throw new Error("the AI plugin never started");
      return ctx;
    };
    const asked = () => server.requests.length - before;

    const call = async (
      method: "GET" | "POST" | "PUT",
      path: string,
      as: Who,
      sent?: unknown
    ) => {
      const headers: Record<string, string> = { origin: ORIGIN };
      if (sent !== undefined) headers["content-type"] = "application/json";
      if (as !== null && "cookie" in as) {
        headers["cookie"] = `${as.cookie}; nextly_csrf=${CSRF}`;
        headers["x-csrf-token"] = CSRF;
      } else if (as !== null) headers["authorization"] = `Bearer ${as.bearer}`;
      const at = `${PREFIX}/${path}`.replace("bulk/../", "");
      const [pathname = ""] = at.split("?");
      const response = await createDynamicHandlers()[method](
        new Request(`${ORIGIN}/api/${at}`, {
          method,
          headers,
          ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
        }),
        { params: Promise.resolve({ params: pathname.split("/") }) }
      );
      return { status: response.status, body: (await response.json()) as Doc };
    };

    const ask = (entries: string[], name = "alt") => ({
      task: { owner: OWNER, name },
      target: { collection: "posts", field: "summary" },
      entries,
    });
    const estimate = async (as: Who, entries: string[], name = "alt") =>
      call("POST", "estimate", as, ask(entries, name));
    /** Estimates a job and starts the one estimated; answers its id. */
    const start = async (as: Who, entries: string[], name = "alt") => {
      const { body } = await estimate(as, entries, name);
      const started = await call("POST", "jobs", as, {
        ...ask(entries, name),
        confirm: body["confirm"],
      });
      expect(started.status).toBe(201);
      return String((started.body["item"] as Doc)["id"]);
    };
    const job = async (id: string, as: Who = owner.as) => {
      const { status, body } = await call("GET", `jobs/${id}`, as);
      expect(status).toBe(200);
      return body;
    };
    const steer = (id: string, verb: "cancel" | "resume", as: Who) =>
      call("POST", `jobs/${id}/${verb}`, as, {});
    const drive = (id: string) => plugin().services.runs.driveNow(id);
    /** Runs the job's passes until none is due. */
    const driveOn = async (id: string) => {
      for (let passes = 0; passes < 20; passes += 1) {
        if (!(await drive(id)).ran) return;
      }
      throw new Error("the job never came to rest");
    };
    /** Lets every pass put off until later come now. */
    const makeDue = () =>
      site.adapter.update(
        "nextly_jobs",
        { run_at: new Date(0) },
        { and: [{ column: "runAt", op: "IS NOT NULL", value: null }] }
      );

    const permissionIds = async (slugs: readonly string[]) => {
      const { items } = await site.nextly.permissions.find({
        overrideAccess: true,
        limit: 1000,
      });
      return slugs.map(slug => {
        const found = items.find(each => each.slug === slug);
        if (found === undefined) throw new Error(`no permission ${slug}`);
        return String(found.id);
      });
    };
    const roleOf = async (name: string, slugs: readonly string[]) => {
      const role = await site.nextly.roles.create({
        data: {
          name: `holds ${name}`,
          slug: `holds-${name}`,
          permissionIds: await permissionIds(slugs),
        },
      });
      return String(role.item.id);
    };
    const person = async (slugs?: readonly string[]): Promise<Person> => {
      made += 1;
      const name = `person-${made}`;
      const email = `${name}@bulk.test`;
      const created = await site.nextly.users.create({
        email,
        password: "Password123!",
        data: { name, isActive: true },
      });
      const id = String((created.item as { id: string | number }).id);
      let roleId = "";
      if (slugs !== undefined) {
        roleId = await roleOf(name, slugs);
        const given = await new ServiceContainer(
          site.adapter
        ).userRoles.assignRoleToUser(id, roleId);
        if (!given.success) throw new Error(given.message);
      }
      const token = await signAccessToken(
        buildClaims({
          userId: id,
          email,
          name,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env["NEXTLY_SECRET"] ?? ""
      );
      return { id, roleId, as: { cookie: `nextly_session=${token}` } };
    };
    const posts = async (count: number) => {
      const ids: string[] = [];
      for (let at = 0; at < count; at += 1) {
        const { item } = await site.nextly.create({
          collection: "posts",
          data: {
            title: `Post ${at}`,
            summary: "Before",
            notes: NOTES,
            status: "published",
          },
          overrideAccess: true,
        } as never);
        ids.push(String((item as { id: string | number }).id));
      }
      return ids;
    };
    const waiting = () => plugin().db.select(suggestions).all();
    const budget = async (site: number | null) => {
      const { status } = await call("PUT", "../budgets", owner.as, {
        site,
        perPerson: null,
        tasks: [],
      });
      expect(status).toBe(200);
    };

    beforeAll(async () => {
      vi.stubEnv("AI_STUB_KEY", "sk-stub-bulk");
      server = await startScriptedModelServer(count => reply(count - before));
      const ai = aiPlugin(
        {
          providers: [
            {
              kind: "openai-compatible",
              id: "stub",
              baseURL: server.baseURL,
              apiKeyEnv: "AI_STUB_KEY",
            },
          ],
          roles: { fast: { provider: "stub", model: "small" } },
        },
        runtime =>
          // No retry, so each run is one request.
          pipelineRunner(runtime, {
            site: pipelineSiteOf(runtime),
            limits: { retries: 0 },
          })
      );
      const captured: PluginDefinition = {
        ...ai,
        init: async (started: PluginContext) => {
          await ai.init?.(started);
          ctx = started;
        },
      };
      site = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        collections: [
          {
            slug: "posts",
            status: true,
            fields: [
              { name: "title", type: "text" as const },
              { name: "summary", type: "text" as const },
              {
                name: "notes",
                type: "text" as const,
                access: {
                  read: ({ user }: { user?: { id?: string } | null }) =>
                    user?.id === ownerId,
                },
              },
            ],
          } as never,
        ],
        plugins: [
          definePlugin({
            name: OWNER,
            version: "1.0.0",
            nextly: ">=0.0.0",
            contributes: {
              aiTasks: [
                task("alt"),
                task("kept", { cacheable: true }),
                task("one", { bulk: false }),
                task("fill", { resultGoesTo: "draft" }),
              ] as never,
            },
          }),
          captured,
        ],
      });
      // The site's first account is its super admin.
      owner = await person();
      ownerId = owner.id;
      runner = await person(RUNS_BULK);
      const priced = await call("PUT", "../prices", owner.as, {
        overrides: [{ provider: "stub", model: "small", ...PRICE }],
      });
      expect(priced.status).toBe(200);
    }, SLOW);

    beforeEach(async () => {
      reply = () => ANSWER;
      const { runs } = plugin().services;
      for (const run of await runs.list({
        kind: BULK_KIND,
        states: ["queued", "running", "paused"],
        limit: 100,
      })) {
        await runs.cancel(run.id);
      }
      const { db } = plugin();
      for (const table of [suggestions, usageTable, spendTable, cache]) {
        await db.delete(table).where(isNotNull(db.table(table).id));
      }
      await budget(null);
      before = server.requests.length;
    }, SLOW);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await site?.destroy();
      await server?.close();
    });

    it(
      "is estimated with nothing sent, starts only as it was confirmed, and leaves every result waiting beside its entry",
      async () => {
        const entries = await posts(3);
        const { status, body } = await estimate(runner.as, [
          ...entries,
          "no-such-entry",
        ]);
        expect(status).toBe(200);
        expect(body).toMatchObject({
          task: { owner: OWNER, name: "alt", title: "Write alt" },
          entries: 4,
          saved: 0,
          cannotRun: 1,
          toSend: 3,
          provider: "stub",
          model: "small",
          costMicroUsd: 3 * ESTIMATED,
          budgets: [
            { budget: "site", applies: false },
            { budget: "person", applies: false },
            { budget: "task", applies: false },
          ],
          overBudget: null,
        });

        // Not without the estimate's word, nor with it for other entries.
        const unconfirmed = await call("POST", "jobs", runner.as, ask(entries));
        expect(unconfirmed.status).toBe(400);
        const other = await call("POST", "jobs", runner.as, {
          ...ask(entries),
          confirm: body["confirm"],
        });
        expect(other.status).toBe(409);
        expect(
          await plugin().services.runs.list({
            kind: BULK_KIND,
            states: ["queued", "running", "paused"],
          })
        ).toEqual([]);

        const id = await start(runner.as, entries);
        expect(await job(id)).toMatchObject({
          state: "queued",
          entries: 3,
          left: 3,
        });
        expect(asked()).toBe(0);
        await driveOn(id);

        expect(asked()).toBe(3);
        expect(await job(id, runner.as)).toMatchObject({
          maySteer: true,
          managesSettings: false,
          state: "done",
          done: 3,
          failed: 0,
          left: 0,
          waitingForReview: 3,
          costMicroUsd: 3 * COST,
          startedBy: runner.id,
        });
        const run = await plugin().services.runs.get(id);
        expect(run?.result).toMatchObject({ done: 3, waitingForReview: 3 });
        expect(run?.counts).toEqual({ entries: { done: 3, total: 3 } });
        expect((await waiting()).map(row => row.entryId).sort()).toEqual(
          [...entries].sort()
        );
        for (const entry of entries) {
          expect(
            await site.nextly.findByID({
              collection: "posts",
              id: entry,
              overrideAccess: true,
            } as never)
          ).toMatchObject({ summary: "Before", status: "published" });
        }
        const rows = await plugin().db.select(usageTable).all();
        expect(rows.map(row => [row.startedBy, row.jobId])).toEqual(
          entries.map(() => ["bulk", id])
        );
        // The starter isn't shown the notes, so no model is told of them, and
        // the job itself holds no entry's text.
        const sent = JSON.stringify(server.requests.slice(before));
        expect(sent).toContain("Post 0");
        expect(sent).not.toContain(NOTES);
        expect(JSON.stringify([run, await job(id)])).not.toContain("Post 0");
        expect(JSON.stringify([run, await job(id)])).not.toContain("From AI");
      },
      SLOW
    );

    it(
      "counts saved answers in the estimate, and pays for none of them",
      async () => {
        const entries = await posts(3);
        const first = await start(runner.as, entries.slice(0, 2), "kept");
        await driveOn(first);
        expect(asked()).toBe(2);
        expect(
          (await estimate(runner.as, entries, "kept")).body
        ).toMatchObject({ saved: 2, toSend: 1, costMicroUsd: ESTIMATED });
        const id = await start(runner.as, entries, "kept");
        await driveOn(id);
        expect(asked()).toBe(3);
        expect(await job(id)).toMatchObject({
          done: 3,
          saved: 2,
          waitingForReview: 3,
          costMicroUsd: COST,
        });
      },
      SLOW
    );

    it(
      "asks no model again for an entry whose step was cut off after its result was kept",
      async () => {
        const entries = await posts(3);
        const id = await start(runner.as, entries);
        // The step as far as it got: the entry's run, and nothing saved.
        await site.nextly.ai.run({
          user: { id: runner.id },
          task: ask([]).task,
          input: {},
          target: {
            collection: "posts",
            id: entries[0] ?? "",
            field: "summary",
          },
          startedBy: "bulk",
          jobId: id,
        });
        expect(asked()).toBe(1);
        await driveOn(id);
        expect(asked()).toBe(3);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: 3,
          waitingForReview: 3,
          costMicroUsd: 3 * COST,
        });
      },
      SLOW
    );

    it(
      "counts the money of a try whose step was lost, though its entry is run again",
      async () => {
        const entries = await posts(2);
        const id = await start(runner.as, entries);
        reply = () => ({ ...ANSWER, answer: { wrong: true } });
        await expect(
          site.nextly.ai.run({
            user: { id: runner.id },
            task: ask([]).task,
            input: {},
            target: {
              collection: "posts",
              id: entries[0] ?? "",
              field: "summary",
            },
            startedBy: "bulk",
            jobId: id,
          })
        ).rejects.toBeDefined();
        reply = () => ANSWER;
        await driveOn(id);
        expect(asked()).toBe(3);
        expect(await job(id)).toMatchObject({
          done: 2,
          costMicroUsd: 3 * COST,
        });
      },
      SLOW
    );

    it(
      "says at its end what failed, why, and what that cost",
      async () => {
        const entries = await posts(3);
        const id = await start(runner.as, entries);
        await site.nextly.delete({
          collection: "posts",
          id: entries[2] ?? "",
          overrideAccess: true,
        } as never);
        reply = count =>
          count === 2 ? { ...ANSWER, answer: { wrong: true } } : ANSWER;
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: 1,
          failed: 2,
          waitingForReview: 1,
          costMicroUsd: 2 * COST,
          failures: expect.arrayContaining([
            expect.objectContaining({
              code: "AI_ANSWER_UNUSABLE",
              entries: 1,
              costMicroUsd: COST,
            }),
            expect.objectContaining({
              why: expect.stringContaining("isn't there") as unknown,
              entries: 1,
              costMicroUsd: 0,
            }),
          ]) as unknown,
        });
      },
      SLOW
    );

    it(
      "may start over a budget, pauses as the budget runs out with no entry lost, and is resumed only once there is room",
      async () => {
        const entries = await posts(4);
        await budget(450);
        expect((await estimate(runner.as, entries)).body).toMatchObject({
          overBudget: "site",
          budgets: expect.arrayContaining([
            {
              budget: "site",
              applies: true,
              limitMicroUsd: 450_000_000,
              leftMicroUsd: 450_000_000,
              over: true,
            },
          ]) as unknown,
        });
        const id = await start(runner.as, entries);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "paused",
          pause: {
            code: "site_budget_used_up",
            text: expect.stringContaining("Resume it from") as unknown,
          },
          done: 2,
          failed: 0,
          left: 2,
          costMicroUsd: 2 * COST,
        });
        expect(asked()).toBe(2);

        const refused = await steer(id, "resume", runner.as);
        expect(refused.status).toBe(429);
        expect(await job(id)).toMatchObject({ state: "paused" });
        await budget(5_000);
        // Raised, and still nobody has resumed it: it stays where it is.
        expect(await drive(id)).toEqual({ ran: false });
        expect((await steer(id, "resume", runner.as)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "done", done: 4 });
        expect(asked()).toBe(4);
      },
      SLOW
    );

    it(
      "pauses after the provider failed several times in a row, keeping what is done, and runs those entries again on a resume",
      async () => {
        const entries = await posts(OUTAGE_FAILURES + 2);
        const id = await start(runner.as, entries);
        reply = count => (count === 1 ? ANSWER : { status: 503 });
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "paused",
          pause: { code: "provider_not_answering" },
          done: 1,
          failed: 0,
          left: OUTAGE_FAILURES + 1,
          waitingForReview: 1,
        });
        expect(asked()).toBe(1 + OUTAGE_FAILURES);
        reply = () => ANSWER;
        await steer(id, "resume", runner.as);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: entries.length,
          failed: 0,
          waitingForReview: entries.length,
        });
        expect(asked()).toBe(OUTAGE_FAILURES + entries.length);
      },
      SLOW
    );

    /** How a starter comes to lose the right, while their second entry is asked about. */
    const falls: readonly [string, (who: Person) => Promise<unknown>][] = [
      [
        "deactivated",
        who =>
          site.nextly.users.update({ id: who.id, data: { isActive: false } }),
      ],
      ["deleted", who => site.nextly.users.delete({ id: who.id })],
      [
        "no longer allowed bulk jobs",
        async who =>
          site.nextly.roles.setPermissions({
            roleId: who.roleId,
            permissionIds: await permissionIds(
              RUNS_BULK.filter(slug => slug !== "run-bulk-ai-jobs")
            ),
          }),
      ],
      [
        "no longer allowed to change the collection",
        async who =>
          site.nextly.roles.setPermissions({
            roleId: who.roleId,
            permissionIds: await permissionIds(
              RUNS_BULK.filter(slug => slug !== "update-posts")
            ),
          }),
      ],
    ];
    it.each(falls)(
      "stops once its starter is %s: no model is asked for them again, whoever resumes it",
      async (_how, fall) => {
        const who = await person(RUNS_BULK);
        const entries = await posts(5);
        const id = await start(who.as, entries);
        reply = async count => {
          if (count === 2) await fall(who);
          return ANSWER;
        };
        await driveOn(id);
        const stopped = await job(id);
        expect(stopped).toMatchObject({ state: "failed" });
        expect(stopped["error"]).toEqual(expect.any(String));
        // The rest is left to do, not counted as failed one by one.
        expect(Number(stopped["left"])).toBeGreaterThanOrEqual(3);
        expect(asked()).toBe(2);
        await steer(id, "resume", owner.as);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "failed" });
        expect(asked()).toBe(2);
      },
      SLOW
    );

    it(
      "runs on the API key it was started on, and stops once the key is revoked though its owner stands",
      async () => {
        const key = await site.nextly.apiKeys.create({
          userId: owner.id,
          name: "bulk",
          tokenType: "role-based",
          roleId: await roleOf("bulk-key", RUNS_BULK),
          expiresIn: "30d",
        });
        const entries = await posts(4);
        const id = await start({ bearer: key.key }, entries);
        reply = async count => {
          if (count === 2) {
            await site.nextly.apiKeys.revoke({ id: String(key.doc.id) });
          }
          return ANSWER;
        };
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "failed" });
        expect(asked()).toBe(2);
      },
      SLOW
    );

    it(
      "is started and steered only by those allowed: its starter, or whoever manages the AI settings",
      async () => {
        const uses = await person(["use-ai", "read-posts", "update-posts"]);
        const other = await person(RUNS_BULK);
        const manager = await person([...RUNS_BULK, "manage-ai-settings"]);
        const entries = await posts(2);
        const { body } = await estimate(runner.as, entries);
        const confirmed = { ...ask(entries), confirm: body["confirm"] };
        expect((await estimate(uses.as, entries)).status).toBe(403);
        expect((await call("POST", "jobs", uses.as, confirmed)).status).toBe(
          403
        );
        expect((await estimate(null, entries)).status).toBe(401);

        const id = await start(runner.as, entries);
        // Nor told that there is one.
        for (const who of [uses, other]) {
          expect((await call("GET", `jobs/${id}`, who.as)).status).toBe(404);
          expect((await steer(id, "cancel", who.as)).status).toBe(404);
          expect((await steer(id, "resume", who.as)).status).toBe(404);
          expect((await call("GET", "jobs", who.as)).body["items"]).toEqual([]);
        }
        expect(await job(id)).toMatchObject({ state: "queued" });
        // Whoever only manages the settings follows it, and can't steer it.
        const watcher = await person(["manage-ai-settings"]);
        expect(await job(id, watcher.as)).toMatchObject({
          maySteer: false,
          managesSettings: true,
        });
        expect((await steer(id, "cancel", watcher.as)).status).toBe(403);
        expect(await job(id, manager.as)).toMatchObject({ maySteer: true });
        expect((await steer(id, "cancel", manager.as)).status).toBe(200);
        expect(await job(id)).toMatchObject({ state: "cancelled" });
        expect(asked()).toBe(0);
      },
      SLOW
    );

    it(
      "stops at the end of the entry under way when cancelled, and keeps what is done",
      async () => {
        const entries = await posts(4);
        const id = await start(runner.as, entries);
        let reached: () => void = () => undefined;
        const asking = new Promise<void>(resolve => (reached = resolve));
        let letGo: () => void = () => undefined;
        const held = new Promise<void>(resolve => (letGo = resolve));
        reply = async count => {
          if (count === 2) {
            reached();
            await held;
          }
          return ANSWER;
        };
        const driving = driveOn(id);
        await asking;
        const cancelled = await steer(id, "cancel", runner.as);
        expect(cancelled.body["item"]).toMatchObject({
          state: "running",
          stopping: true,
        });
        letGo();
        await driving;
        expect(await job(id)).toMatchObject({
          state: "cancelled",
          done: 2,
          left: 2,
          waitingForReview: 2,
          costMicroUsd: 2 * COST,
        });
        expect(asked()).toBe(2);
      },
      SLOW
    );

    it(
      "works one job of a task at a time, the next waiting for its turn",
      async () => {
        const entries = await posts(4);
        const first = await start(runner.as, entries.slice(0, 2));
        const second = await start(runner.as, entries.slice(2));
        await driveOn(second);
        expect(await job(second)).toMatchObject({
          waitsForTurn: true,
          done: 0,
        });
        expect(asked()).toBe(0);
        await driveOn(first);
        expect(await job(first)).toMatchObject({ state: "done", done: 2 });
        await makeDue();
        await driveOn(second);
        expect(await job(second)).toMatchObject({
          state: "done",
          waitsForTurn: false,
          done: 2,
        });
        expect(asked()).toBe(4);
      },
      SLOW
    );

    it(
      "starts one job for one estimate, sent several times at the same instant and again once it is over",
      async () => {
        const entries = await posts(2);
        const { body } = await estimate(runner.as, entries);
        const confirmed = { ...ask(entries), confirm: body["confirm"] };
        const press = () => call("POST", "jobs", runner.as, confirmed);
        const pressed = await Promise.all([press(), press(), press(), press()]);
        const ids = pressed.map(each => (each.body["item"] as Doc)["id"]);
        expect(new Set(ids).size).toBe(1);
        const [id = ""] = ids as string[];
        await driveOn(id);
        const late = await press();
        expect(late.status).toBe(200);
        expect(late.body["item"]).toMatchObject({ id, state: "done", done: 2 });
        expect(asked()).toBe(2);
        // The same entries again is another job, once it is estimated again.
        expect(await start(runner.as, entries)).not.toBe(id);
      },
      SLOW
    );

    it(
      "moves along for whoever watches it, and only for whoever may steer it",
      async () => {
        const entries = await posts(2);
        const id = await start(runner.as, entries);
        const other = await person(RUNS_BULK);
        const advance = (as: Who) => call("POST", `jobs/${id}/advance`, as, {});
        expect((await advance(other.as)).status).toBe(404);
        expect(asked()).toBe(0);
        const moved = await advance(runner.as);
        expect(moved.status).toBe(200);
        expect(Number((moved.body["item"] as Doc)["done"])).toBeGreaterThan(0);
        for (let calls = 0; calls < 5; calls += 1) await advance(runner.as);
        expect(await job(id)).toMatchObject({ state: "done", done: 2 });
        // Over, it is due no more: a page that goes on asking moves nothing.
        expect((await advance(runner.as)).status).toBe(200);
        expect(asked()).toBe(2);
      },
      SLOW
    );

    it(
      "does each entry once, though its start is asked for twice and two runners come at once",
      async () => {
        const entries = await posts(4);
        const [twice = ""] = entries;
        const id = await start(runner.as, entries);
        const { body } = await estimate(runner.as, [...entries, twice]);
        const again = await call("POST", "jobs", runner.as, {
          ...ask([...entries, twice]),
          confirm: body["confirm"],
        });
        expect(again.status).toBe(200);
        expect(again.body["item"]).toMatchObject({ id, entries: 4 });
        await Promise.all([driveOn(id), driveOn(id), driveOn(id)]);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "done", done: 4 });
        expect(asked()).toBe(4);
        expect(await waiting()).toHaveLength(4);
      },
      SLOW
    );

    it.each(["one", "fill"])(
      "is refused for the task %s, which may not run over many entries or keeps no suggestion",
      async name => {
        const { status } = await estimate(owner.as, await posts(1), name);
        expect(status).toBe(400);
      },
      SLOW
    );
  }
);
