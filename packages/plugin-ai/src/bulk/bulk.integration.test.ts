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

import { spendTable, usageTable } from "../ledger/tables";
import { pipelineSiteOf } from "../pipeline/register";
import { pipelineRunner } from "../pipeline/runner";
import { aiPlugin } from "../plugin";
import { cache, keys, suggestions } from "../schema/tables";
import {
  startScriptedModelServer,
  type ScriptedReply,
  type StubModelServer,
} from "../test-support/stub-model-server";

import { bulkPeople, RUNS_BULK, type Person } from "./__tests__/people";
import { OWNER, task } from "./__tests__/tasks";
import { BULK_KIND } from "./job";
import { FAILURES_IN_A_ROW } from "./progress";

const SLOW = 180_000;
const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const PREFIX = "plugins/@nextlyhq/plugin-ai/bulk";
/** The cases change the settings more often in a minute than a site lets one caller. */
const NO_LIMIT = { config: { rateLimit: { enabled: false } } } as never;
/** What only some may read, which no run for the others may send. */
const NOTES = "for-the-owner-alone";
/** The providers' key on the server, and one an owner saves beside it. */
const SERVER_KEY = "sk-on-the-server-in-plain-words-lynx";
const SAVED_KEY = "sk-saved-here-in-plain-words-wren";

/** The stub model's price, in dollars per million tokens. */
const PRICE = { inUsdPerMillion: 1_000, outUsdPerMillion: 2_000 };
/** What one entry of the tasks is estimated at: 201 dollars. */
const ESTIMATED = 201_000_000;
/** What each answer says it used, and what that cost: 200 dollars and half a cent. */
const ANSWER = {
  answer: { alt: "From AI" },
  tokensIn: 5,
  tokensOut: 100_000,
} as const;
const COST = 200_005_000;

type Doc = Record<string, unknown>;
type Who = { cookie: string } | { bearer: string } | null;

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
    /** Called as a start is about to record its job, past its look for another. */
    let recording: () => Promise<void> = () => Promise.resolve();
    /** Called before each step, with where its job stands. */
    let stepping: (position: unknown) => Promise<void> = () =>
      Promise.resolve();
    let owner: Person;
    /** The one person shown the notes; read by their rule, so set apart from {@link owner}. */
    let ownerId = "";
    let runner: Person;

    const plugin = (): PluginContext => {
      if (ctx === undefined) throw new Error("the AI plugin never started");
      return ctx;
    };
    const asked = () => server.requests.length - before;
    const { keyOf, permissionIds, person, roleOf } = bulkPeople(() => site);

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
      const response = await createDynamicHandlers(NO_LIMIT)[method](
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
    const steer = (
      id: string,
      verb: "cancel" | "resume" | "advance",
      as: Who,
      body: Doc = {}
    ) => call("POST", `jobs/${id}/${verb}`, as, body);
    /** The jobs that aren't over. */
    const open = () =>
      plugin().services.runs.list({
        kind: BULK_KIND,
        states: ["queued", "running", "paused"],
      });
    /** The model the tasks' role is mapped to, saved as an owner does. */
    const model = async (name: string, fallback?: string) => {
      const { status } = await call("PUT", "../roles/fast", owner.as, {
        provider: "stub",
        model: name,
        ...(fallback === undefined
          ? {}
          : { fallback: { provider: "backup", model: fallback } }),
      });
      expect(status).toBe(200);
    };
    /** Every model's price, `times` the usual; none with 0. */
    const price = async (times = 1) => {
      const one = {
        inUsdPerMillion: times * PRICE.inUsdPerMillion,
        outUsdPerMillion: times * PRICE.outUsdPerMillion,
      };
      const { status } = await call("PUT", "../prices", owner.as, {
        overrides:
          times === 0
            ? []
            : [
                { provider: "stub", model: "small", ...one },
                { provider: "stub", model: "large", ...one },
                { provider: "backup", model: "small", ...one },
              ],
      });
      expect(status).toBe(200);
    };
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

    const posts = async (count: number, body = "") => {
      const ids: string[] = [];
      for (let at = 0; at < count; at += 1) {
        const { item } = await site.nextly.create({
          collection: "posts",
          data: {
            title: `Post ${at}`,
            summary: "Before",
            body,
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
    /** Holds each start until `count` of them have looked and found no job. */
    const holdStarts = (count: number) => {
      let come = 0;
      let letGo: () => void = () => undefined;
      const all = new Promise<void>(resolve => (letGo = resolve));
      recording = () => {
        come += 1;
        if (come === count) letGo();
        return all;
      };
      return () => come;
    };
    /** Whether the model was just asked about an entry that holds `text`. */
    const askedOf = (text: string) =>
      JSON.stringify(server.requests.at(-1)?.body).includes(text);
    const budget = async (site: number | null) => {
      const { status } = await call("PUT", "../budgets", owner.as, {
        site,
        perPerson: null,
        tasks: [],
      });
      expect(status).toBe(200);
    };

    beforeAll(async () => {
      vi.stubEnv("AI_STUB_KEY", SERVER_KEY);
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
            {
              kind: "openai-compatible",
              id: "backup",
              baseURL: server.baseURL,
              apiKeyEnv: "AI_STUB_KEY",
            },
          ],
          // The role's model is saved in the settings, so a case can change it.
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
        contributes: {
          ...ai.contributes,
          runKinds: ai.contributes?.runKinds?.map(kind => ({
            ...kind,
            start: async (input, context) => {
              await recording();
              return kind.start(input, context);
            },
            step: async context => {
              await stepping(context.position);
              return kind.step(context);
            },
          })),
        },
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
            versions: { drafts: true },
            fields: [
              { name: "title", type: "text" as const },
              { name: "summary", type: "text" as const },
              { name: "body", type: "textarea" as const },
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
    }, SLOW);

    beforeEach(async () => {
      reply = () => ANSWER;
      recording = () => Promise.resolve();
      stepping = () => Promise.resolve();
      const { runs } = plugin().services;
      for (const run of await runs.list({
        kind: BULK_KIND,
        states: ["queued", "running", "paused"],
        limit: 100,
      })) {
        await runs.cancel(run.id);
      }
      const { db } = plugin();
      for (const table of [suggestions, usageTable, spendTable, cache, keys]) {
        await db.delete(table).where(isNotNull(db.table(table).id));
      }
      await budget(null);
      await model("small");
      await price();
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
        expect(await open()).toEqual([]);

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
        expect((await estimate(runner.as, entries, "kept")).body).toMatchObject(
          { saved: 2, toSend: 1, costMicroUsd: ESTIMATED }
        );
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
        const siteBudget = async (as: Who) => {
          const { body } = await estimate(as, entries);
          expect(body["overBudget"]).toBe("site");
          return (body["budgets"] as Doc[])[0];
        };
        const over = { budget: "site", applies: true, over: true };
        // Its amounts are for whoever manages the settings.
        expect(await siteBudget(owner.as)).toEqual({
          ...over,
          limitMicroUsd: 450_000_000,
          leftMicroUsd: 450_000_000,
        });
        expect(await siteBudget(runner.as)).toEqual({
          ...over,
          limitMicroUsd: null,
          leftMicroUsd: null,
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
        const entries = await posts(FAILURES_IN_A_ROW + 2);
        const id = await start(runner.as, entries);
        reply = count => (count === 1 ? ANSWER : { status: 503 });
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "paused",
          pause: { code: "provider_not_answering" },
          done: 1,
          failed: 0,
          left: FAILURES_IN_A_ROW + 1,
          waitingForReview: 1,
        });
        expect(asked()).toBe(1 + FAILURES_IN_A_ROW);
        reply = () => ANSWER;
        expect((await steer(id, "resume", runner.as)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: entries.length,
          failed: 0,
          waitingForReview: entries.length,
        });
        expect(asked()).toBe(FAILURES_IN_A_ROW + entries.length);
      },
      SLOW
    );

    it(
      "ends though five entries fail every time: the others are done first, and those five are failures once they failed again",
      async () => {
        const bad = await posts(FAILURES_IN_A_ROW, "always fails");
        const good = await posts(2);
        const id = await start(runner.as, [...bad, ...good]);
        reply = () => (askedOf("always fails") ? { status: 503 } : ANSWER);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "paused", done: 0 });
        expect(asked()).toBe(FAILURES_IN_A_ROW);
        expect((await steer(id, "resume", runner.as)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: good.length,
          failed: bad.length,
          left: 0,
          failures: [{ code: "AI_PROVIDER_FAILED", entries: bad.length }],
        });
        expect(asked()).toBe(2 * bad.length + good.length);
      },
      SLOW
    );

    it(
      "says that entries are too long for what a budget has left, not that it is used up, and fails those still too long",
      async () => {
        const long = await posts(FAILURES_IN_A_ROW, "x".repeat(8_000));
        const [usual = ""] = await posts(1);
        // Room for an entry of the usual length, and no longer one.
        const room = ESTIMATED + 500_000;
        await budget(room / 1_000_000);
        const id = await start(runner.as, [...long, usual]);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "paused",
          pause: { code: "entries_too_long" },
          failed: 0,
          left: 6,
        });
        expect(asked()).toBe(0);
        // The same room again, once the usual one is paid for.
        reply = async () => {
          await budget((COST + room) / 1_000_000);
          return ANSWER;
        };
        expect((await steer(id, "resume", runner.as)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: 1,
          failures: [{ code: "TOO_LONG_FOR_BUDGET", entries: long.length }],
        });
        expect(asked()).toBe(1);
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
        // In words that say what happened, not those a sign-in is refused with.
        expect(stopped["error"]).toEqual(
          expect.stringContaining("person who started")
        );
        // The rest is left to do, not counted as failed one by one.
        expect(Number(stopped["left"])).toBeGreaterThanOrEqual(3);
        expect(asked()).toBe(2);
        expect((await steer(id, "resume", owner.as)).status).toBe(200);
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
        // Said from the start, before it has had a step to find out.
        const listed = async () =>
          Object.fromEntries(
            ((await call("GET", "jobs", runner.as)).body["items"] as Doc[]).map(
              each => [each["id"], each["waitsForTurn"]]
            )
          );
        expect(await listed()).toMatchObject({
          [first]: false,
          [second]: true,
        });
        expect(await job(first)).toMatchObject({ waitsForTurn: false });
        expect(await job(second)).toMatchObject({
          state: "queued",
          waitsForTurn: true,
        });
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
      "goes on as one job when two estimates of it are confirmed at the same instant",
      async () => {
        const entries = await posts(2);
        const confirmed = async () => ({
          ...ask(entries),
          confirm: (await estimate(runner.as, entries)).body["confirm"],
        });
        const windows = [await confirmed(), await confirmed()];
        expect(windows[0]?.confirm).not.toBe(windows[1]?.confirm);
        // Neither records its job until both have looked for one.
        const come = holdStarts(2);
        const started = await Promise.all(
          windows.map(body => call("POST", "jobs", runner.as, body))
        );
        expect(come()).toBe(2);
        for (const { status } of started) expect([200, 201]).toContain(status);
        const left = await open();
        expect(left).toHaveLength(1);
        const id = left[0]?.id ?? "";
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "done", done: 2 });
        expect(asked()).toBe(2);
      },
      SLOW
    );

    it(
      "starts one job for one estimate though both starts looked and found none",
      async () => {
        const entries = await posts(2);
        const { body } = await estimate(runner.as, entries);
        const come = holdStarts(2);
        const press = () =>
          call("POST", "jobs", runner.as, {
            ...ask(entries),
            confirm: body["confirm"],
          });
        const pressed = await Promise.all([press(), press()]);
        expect(come()).toBe(2);
        expect(pressed.map(each => each.status).sort()).toEqual([200, 201]);
        const left = await open();
        expect(left).toHaveLength(1);
        expect(left[0]?.cancelRequested).toBe(false);
      },
      SLOW
    );

    it(
      "keeps a job started on a key and the person's own of the same entries, started at the same instant or one after the other",
      async () => {
        const mine = await keyOf(runner, "beside its person");
        const entries = await posts(1);
        const confirmed = async (as: Who) => ({
          ...ask(entries),
          confirm: (await estimate(as, entries)).body["confirm"],
        });
        const both = [runner.as, mine] as const;
        const bodies = [await confirmed(both[0]), await confirmed(both[1])];
        const come = holdStarts(2);
        const started = await Promise.all(
          both.map((as, at) => call("POST", "jobs", as, bodies[at]))
        );
        expect(come()).toBe(2);
        expect(started.map(each => each.status)).toEqual([201, 201]);
        const left = await open();
        expect(left).toHaveLength(2);
        expect(left.some(run => run.cancelRequested)).toBe(false);

        // Asked for again, each finds its own.
        for (const [at, as] of both.entries()) {
          const again = await call("POST", "jobs", as, await confirmed(as));
          expect(again.status).toBe(200);
          expect((again.body["item"] as Doc)["id"]).toBe(
            (started[at]?.body["item"] as Doc)["id"]
          );
        }
      },
      SLOW
    );

    it(
      "starts the same job again while the one before it still stops",
      async () => {
        const entries = await posts(2);
        const id = await start(runner.as, entries);
        let next = "";
        reply = async count => {
          if (count === 1) {
            const { body } = await steer(id, "cancel", runner.as);
            expect(body["item"]).toMatchObject({ stopping: true });
            next = await start(runner.as, entries);
            expect(await job(next)).toMatchObject({ waitsForTurn: true });
          }
          return ANSWER;
        };
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "cancelled", done: 1 });
        expect(next).not.toBe(id);
        await driveOn(next);
        expect(await job(next)).toMatchObject({ state: "done", done: 2 });
      },
      SLOW
    );

    it(
      "is refused at its start once the model, its fallback or the price is another than was estimated",
      async () => {
        const entries = await posts(1);
        const changes: readonly (() => Promise<void>)[] = [
          () => model("large"),
          () => model("small", "small"),
          () => price(2),
        ];
        for (const change of changes) {
          const { body } = await estimate(runner.as, entries);
          await change();
          const late = await call("POST", "jobs", runner.as, {
            ...ask(entries),
            confirm: body["confirm"],
          });
          expect(late.status).toBe(409);
          await model("small");
          await price();
        }
        expect(await open()).toEqual([]);
        expect(asked()).toBe(0);
      },
      SLOW
    );

    it(
      "is refused at its start with no price while a budget applies, and runs without a budget at a cost nobody knows",
      async () => {
        const entries = await posts(1);
        await price(0);
        await budget(1_000);
        const { body } = await estimate(runner.as, entries);
        expect(body["costMicroUsd"]).toBeNull();
        const refused = await call("POST", "jobs", runner.as, {
          ...ask(entries),
          confirm: body["confirm"],
        });
        expect(refused.status).toBe(503);
        expect(await open()).toEqual([]);

        await budget(null);
        const id = await start(runner.as, entries);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: 1,
          unpriced: true,
          costMicroUsd: 0,
        });
      },
      SLOW
    );

    it(
      "asks before it goes on once an entry costs more than was confirmed, and is resumed only at the price it shows",
      async () => {
        const entries = await posts(3);
        const id = await start(runner.as, entries);
        reply = async count => {
          if (count === 1) await price(2);
          return ANSWER;
        };
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "paused",
          pause: { code: "price_changed" },
          done: 1,
          failed: 0,
          left: 2,
          newPrice: {
            entryMicroUsd: 2 * ESTIMATED,
            wasMicroUsd: ESTIMATED,
            leftMicroUsd: 4 * ESTIMATED,
          },
        });
        expect(asked()).toBe(1);

        for (const said of [{}, { entryMicroUsd: ESTIMATED }]) {
          expect((await steer(id, "resume", runner.as, said)).status).toBe(409);
        }
        expect(await job(id)).toMatchObject({ state: "paused" });
        const twice = { entryMicroUsd: 2 * ESTIMATED };
        expect((await steer(id, "resume", runner.as, twice)).status).toBe(200);
        // It rose again before the job went on: that was shown to nobody.
        await price(3);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "paused",
          newPrice: {
            entryMicroUsd: 3 * ESTIMATED,
            wasMicroUsd: 2 * ESTIMATED,
          },
        });
        expect(asked()).toBe(1);
        const thrice = { entryMicroUsd: 3 * ESTIMATED };
        expect((await steer(id, "resume", runner.as, thrice)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "done", done: 3 });
        expect(asked()).toBe(3);
      },
      SLOW
    );

    it(
      "asks once a price is known, where it was started at a cost nobody knew",
      async () => {
        await price(0);
        const id = await start(runner.as, await posts(3));
        reply = async count => {
          if (count === 1) await price();
          return ANSWER;
        };
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "paused",
          pause: { code: "price_changed" },
          done: 1,
          newPrice: {
            entryMicroUsd: ESTIMATED,
            wasMicroUsd: null,
            leftMicroUsd: 2 * ESTIMATED,
          },
        });
        expect(asked()).toBe(1);
        expect((await steer(id, "resume", runner.as)).status).toBe(409);
        const known = { entryMicroUsd: ESTIMATED };
        expect((await steer(id, "resume", runner.as, known)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "done", done: 3 });
      },
      SLOW
    );

    it(
      "fails an entry too long for what a budget has left, alone, and goes on with those that fit",
      async () => {
        const [first = "", last = ""] = await posts(2);
        const [long = ""] = await posts(1, "x".repeat(8_000));
        // After the first, room for an entry of the usual length and no longer.
        await budget((COST + ESTIMATED + 500_000) / 1_000_000);
        const id = await start(runner.as, [first, long, last]);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: 2,
          failed: 1,
          failures: [
            { code: "TOO_LONG_FOR_BUDGET", entries: 1, costMicroUsd: 0 },
          ],
        });
        expect(asked()).toBe(2);
      },
      SLOW
    );

    it(
      "uses the saved answers behind an entry a used-up budget has no room for, then pauses with only the paid ones left",
      async () => {
        const entries = await posts(4);
        const saved = entries.filter((_, at) => at % 2 === 1);
        await driveOn(await start(runner.as, saved, "kept"));
        expect(asked()).toBe(2);
        await budget(1);
        const id = await start(runner.as, entries, "kept");
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "paused",
          pause: { code: "site_budget_used_up" },
          done: 2,
          saved: 2,
          failed: 0,
          left: 2,
        });
        expect(asked()).toBe(2);
        await budget(5_000);
        expect((await steer(id, "resume", runner.as)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "done", done: 4 });
        expect(asked()).toBe(4);
      },
      SLOW
    );

    it(
      "goes on with the entries it passed over, nobody resuming it, where the budget has room by the time they are all that is left",
      async () => {
        const entries = await posts(4);
        const saved = entries.filter((_, at) => at % 2 === 1);
        await driveOn(await start(runner.as, saved, "kept"));
        await budget(1);
        const id = await start(runner.as, entries, "kept");
        let passedOver = 0;
        stepping = async position => {
          const { held } = position as { held: readonly unknown[] };
          passedOver = Math.max(passedOver, held.length);
          // Before the last saved answer, with both paid ones passed over.
          if (held.length === 2) await budget(5_000);
        };
        await driveOn(id);
        expect(passedOver).toBe(2);
        expect(await job(id)).toMatchObject({
          state: "done",
          done: 4,
          saved: 2,
          failed: 0,
        });
        expect(asked()).toBe(4);
      },
      SLOW
    );

    it(
      "is steered on an API key only where it was started on that key; the person steers it either way",
      async () => {
        const mine = await keyOf(runner, "one key");
        const another = await keyOf(runner, "another key");
        const verbs = ["advance", "resume", "cancel"] as const;

        const signedIn = await start(runner.as, await posts(1));
        expect(await job(signedIn, mine)).toMatchObject({ maySteer: false });
        for (const verb of verbs) {
          expect((await steer(signedIn, verb, mine)).status).toBe(403);
        }
        expect(await job(signedIn)).toMatchObject({ state: "queued" });
        expect((await steer(signedIn, "cancel", runner.as)).status).toBe(200);

        const onKey = await start(mine, await posts(1));
        for (const verb of verbs) {
          expect((await steer(onKey, verb, another)).status).toBe(403);
        }
        expect(asked()).toBe(0);
        expect((await steer(onKey, "advance", mine)).status).toBe(200);
        const second = await start(mine, await posts(1));
        expect((await steer(second, "cancel", runner.as)).status).toBe(200);
      },
      SLOW
    );

    it(
      "says neither the server's key nor a saved one in an estimate or a job's detail, though the model echoes one",
      async () => {
        const key = { key: SAVED_KEY };
        const saved = await call("PUT", "../keys/stub", owner.as, key);
        expect(saved.status).toBe(200);
        // Of its two entries, one gets an answer of the wrong shape that holds the key.
        reply = count =>
          count === 1 ? { ...ANSWER, answer: { told: SERVER_KEY } } : ANSWER;
        const entries = await posts(2);
        const estimated = await estimate(owner.as, entries);
        expect(estimated.body).toMatchObject({ provider: "stub", toSend: 2 });
        const id = await start(owner.as, entries);
        const queued = await job(id);
        await driveOn(id);
        const ended = await job(id);
        expect(ended).toMatchObject({ state: "done", done: 1, failed: 1 });
        // The controls: both keys are in place, and the model was sent one.
        const shown = JSON.stringify(
          await call("GET", "../settings", owner.as)
        );
        expect(shown).toContain('"lastFour":"lynx"');
        expect(shown).toContain('"lastFour":"wren"');
        expect(server.requests.at(-1)?.authorization).toContain(SERVER_KEY);
        const told = JSON.stringify([estimated.body, queued, ended]);
        expect(told).not.toContain(SERVER_KEY);
        expect(told).not.toContain(SAVED_KEY);
      },
      SLOW
    );

    it(
      "is resumed by a signed-in person alone: a key's own paused job stays paused for the key, which may still cancel it",
      async () => {
        const mine = await keyOf(runner, "resumes nothing");
        const manages = await person([...RUNS_BULK, "manage-ai-settings"]);
        const managing = await keyOf(manages, "manages, and resumes nothing");
        await budget(1);
        const id = await start(mine, await posts(1));
        await driveOn(id);
        expect(await job(id, mine)).toMatchObject({ state: "paused" });
        await budget(null);
        for (const key of [mine, managing]) {
          const { status, body } = await steer(id, "resume", key);
          expect(status).toBe(403);
          expect(body["error"]).toMatchObject({
            code: "FORBIDDEN",
            message: "Only a signed-in person can resume an AI job.",
          });
          // Nor does moving it along start it again.
          expect((await steer(id, "advance", key)).status).toBe(200);
          expect(await job(id)).toMatchObject({ state: "paused" });
        }
        expect(asked()).toBe(0);
        expect((await steer(id, "resume", runner.as)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({ state: "done", done: 1 });
        expect(asked()).toBe(1);

        await budget(1);
        const other = await start(mine, await posts(1));
        await driveOn(other);
        expect(await job(other)).toMatchObject({ state: "paused" });
        expect((await steer(other, "cancel", mine)).status).toBe(200);
        expect(await job(other)).toMatchObject({ state: "cancelled" });
      },
      SLOW
    );

    it(
      "says that its runner stopped, and goes on once it is resumed",
      async () => {
        const id = await start(runner.as, await posts(2));
        // As a process that ended part-way leaves it, its hold long lapsed.
        await site.adapter.update(
          "nextly_data_runs",
          {
            state: "running",
            runner_id: "a-pass-that-ended#0.1",
            held_until: new Date(0),
          },
          { and: [{ column: "id", op: "=", value: id }] }
        );
        expect(await job(id)).toMatchObject({
          state: "running",
          runnerStopped: true,
        });
        expect((await steer(id, "resume", runner.as)).status).toBe(200);
        await driveOn(id);
        expect(await job(id)).toMatchObject({
          state: "done",
          runnerStopped: false,
          done: 2,
        });
        expect(asked()).toBe(2);
      },
      SLOW
    );

    it(
      "leaves a person's waiting draft as it was, and what visitors see",
      async () => {
        const [entry = ""] = await posts(1);
        // Beside a live entry whose collection keeps drafts, a change waits.
        await site.nextly.update({
          collection: "posts",
          id: entry,
          data: { title: "A person's draft", _overwrite: true },
          overrideAccess: true,
        } as never);
        const draft = () =>
          site.nextly.findByID({
            collection: "posts",
            id: entry,
            status: "all",
            draft: true,
            overrideAccess: true,
          } as never);
        const live = () =>
          site.nextly.findByID({
            collection: "posts",
            id: entry,
            overrideAccess: true,
          } as never);
        const was = [await draft(), await live()];
        expect(was).toMatchObject([
          { title: "A person's draft" },
          { title: "Post 0" },
        ]);
        await driveOn(await start(runner.as, [entry]));
        expect(asked()).toBe(1);
        expect([await draft(), await live()]).toEqual(was);
        expect(await waiting()).toHaveLength(1);
      },
      SLOW
    );

    it(
      "says in plain words that a job of more than 1,000 entries is too large",
      async () => {
        const entries = Array.from({ length: 1_001 }, (_, at) => `e${at}`);
        const { status, body } = await estimate(runner.as, entries);
        expect(status).toBe(400);
        expect(JSON.stringify(body)).toContain(
          "A job takes at most 1,000 entries, and this one has 1,001."
        );
      },
      SLOW
    );

    it(
      "moves along for whoever watches it, and only for whoever may steer it",
      async () => {
        const entries = await posts(2);
        const id = await start(runner.as, entries);
        const other = await person(RUNS_BULK);
        const advance = (as: Who) => steer(id, "advance", as);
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
