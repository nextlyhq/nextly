/**
 * AI tasks run as operations on a started site, on every configured dialect,
 * against a model server on this machine: an estimate first, a run held to the
 * budgets, a job that starts only once its estimate is agreed to, and a
 * suggestion only a person accepts. Each operation's own code is called as the
 * run path calls it; the last cases go the whole way, through the site's
 * command door, on a real API key, sign-in and agent pass.
 *
 * Every case counts what the model server was asked, since that is what the
 * owner pays for. What separates a right operation from a plausible wrong one:
 * a dry run that asks a model, a budget asked after the request, an estimate
 * taken for the cost, a job started by whoever was told no price, an accept by
 * whoever acts for a person, and a job that goes on, or starts, once what it was
 * asked with was taken away, its person still standing.
 */
process.env["NEXTLY_SECRET"] =
  process.env["NEXTLY_SECRET"] ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  definePlugin,
  type OperationAICaller,
  type OperationDefinition,
  type PluginContext,
  type PluginDefinition,
  type PluginRouteIdentity,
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

import { BULK_KIND } from "../../bulk/job";
import { spendTable, usageTable } from "../../ledger/tables";
import { pipelineSiteOf } from "../../pipeline/register";
import { pipelineRunner } from "../../pipeline/runner";
import { aiPlugin } from "../../plugin";
import { cache, suggestions } from "../../schema/tables";
import {
  startScriptedModelServer,
  type StubModelServer,
} from "../../test-support/stub-model-server";

const SLOW = 180_000;
const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const OWNER = "@test/words";
const WORDS = "test-words";

/** The stub model's price in dollars per million tokens, and what a run is estimated at and costs. */
const PRICE = { inUsdPerMillion: 1_000, outUsdPerMillion: 2_000 };
const HINT = { inputTokens: 1_000, outputTokens: 100_000 };
const ESTIMATED = 201_000_000;
const ANSWER = {
  answer: { alt: "From AI" },
  tokensIn: 5,
  tokensOut: 100_000,
} as const;
const COST = 200_005_000;

type Doc = Record<string, unknown>;
type Who = { cookie: string } | { bearer: string };
interface Person {
  readonly id: string;
  readonly roleId: string;
  readonly holds: readonly string[];
  readonly cookie: string;
}

const EDITS = ["use-ai", "read-posts", "update-posts"] as const;
const AGENT = { id: "pass-1", name: "Docs agent" };

const task = (name: string, over: Doc = {}) => ({
  name,
  version: 1,
  title: `Write ${name}`,
  description: `The ${name} task.`,
  input: z.object({}),
  output: z.object({ alt: z.string() }),
  role: "fast" as const,
  instructions: "Describe the entry in one sentence.",
  reads: ["title"],
  resultGoesTo: "suggestion" as const,
  bulk: true,
  costHint: HINT,
  toResult: (output: unknown) => (output as { alt: string }).alt,
  ...over,
});

describe.each(getConfiguredTestDialects())(
  "AI tasks as operations on %s",
  (dialect: TestDialect) => {
    let site: TestNextly;
    let server: StubModelServer;
    let ctx: PluginContext | undefined;
    let operations: ReadonlyMap<string, OperationDefinition>;
    let before = 0;
    /** Who last asked the words plugin's own route who they are. */
    let me: PluginRouteIdentity | undefined;
    let owner: Person;
    let editor: Person;
    let bulkEditor: Person;
    let reader: Person;
    let made = 0;

    const plugin = (): PluginContext => {
      if (ctx === undefined) throw new Error("the AI plugin never started");
      return ctx;
    };
    const asked = () => server.requests.length - before;
    const ledger = () => plugin().db.select(usageTable).all();
    const waiting = () => plugin().db.select(suggestions).all();
    /** The jobs that aren't over. */
    const jobs = () =>
      plugin().services.runs.list({
        kind: BULK_KIND,
        states: ["queued", "running", "paused"],
      });

    const call = async (
      method: "GET" | "PUT" | "PATCH" | "POST" | "DELETE",
      path: string,
      as: Who,
      sent?: unknown,
      more: Record<string, string> = {}
    ) => {
      const headers: Record<string, string> = { origin: ORIGIN, ...more };
      if (sent !== undefined) headers["content-type"] = "application/json";
      if ("cookie" in as) {
        headers["cookie"] = `${as.cookie}; nextly_csrf=${CSRF}`;
        headers["x-csrf-token"] = CSRF;
      } else headers["authorization"] = `Bearer ${as.bearer}`;
      const response = await createDynamicHandlers()[method](
        new Request(`${ORIGIN}/api/${path}`, {
          method,
          headers,
          ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
        }),
        { params: Promise.resolve({ params: path.split("/") }) }
      );
      return { status: response.status, body: (await response.json()) as Doc };
    };
    const settings = async (path: string, sent: unknown) => {
      const { status } = await call(
        "PUT",
        `plugins/@nextlyhq/plugin-ai/${path}`,
        owner,
        sent
      );
      expect(status).toBe(200);
    };
    const budget = (usd: number | null) =>
      settings("budgets", { site: usd, perPerson: null, tasks: [] });

    /** The context the run path hands an operation of the AI plugin's, run as `who`. */
    const contextOf = (
      who: Person,
      agent: OperationAICaller["agent"] = null
    ) => ({
      door: "site" as const,
      access: {
        kind: "person" as const,
        person: { id: who.id, name: "Somebody" },
      },
      site: null,
      aiCaller: {
        // As authentication made it: a job goes on only as somebody who was
        // signed in to ask for it.
        identity: async () => {
          const { status } = await call("POST", `plugins/${OWNER}/me`, who, {});
          if (status !== 200 || me === undefined) {
            throw new Error("nobody was signed in");
          }
          return me;
        },
        agent,
        holds: (permission: string) =>
          Promise.resolve(who.holds.includes(permission)),
      },
    });
    type Context = ReturnType<typeof contextOf>;

    const operation = (id: string): OperationDefinition => {
      const found = operations.get(id);
      if (found === undefined) throw new Error(`no operation ${id}`);
      return found;
    };
    /** What a dry run of `id` answers. */
    const dryRun = async (id: string, input: Doc, context: Context) => {
      const op = operation(id);
      const parsed = await op.input["~standard"].validate(input);
      if (parsed.issues !== undefined) {
        throw new Error(JSON.stringify(parsed.issues));
      }
      if (op.plan === undefined) throw new Error("it has no plan");
      return op.plan({ ...context, dryRun: true }, parsed.value);
    };
    /** A run of `id`: planned, then run, as the run path does it. */
    const run = async (id: string, input: Doc, context: Context) => {
      const op = operation(id);
      const parsed = await op.input["~standard"].validate(input);
      if (parsed.issues !== undefined) {
        throw new Error(JSON.stringify(parsed.issues));
      }
      const plan = (await op.plan?.(context, parsed.value)) ?? null;
      return (await op.run(
        { ...context, plan: plan as never },
        parsed.value
      )) as Doc;
    };
    const taskId = (name: string) => `ai.tasks.${WORDS}.${name}`;
    const jobId = (name: string) => `ai.jobs.${WORDS}.${name}`;
    const on = (id: string) => ({ collection: "posts", id, field: "summary" });
    const over = (entries: string[], confirm?: string) => ({
      collection: "posts",
      field: "summary",
      entries,
      ...(confirm === undefined ? {} : { confirm }),
    });
    /** What a job's dry run says to agree to. */
    const confirmOf = async (entries: string[], context: Context) => {
      const plan = await dryRun(jobId("alt"), over(entries), context);
      return String((plan.target["planned"] as Doc)["confirm"]);
    };

    const person = async (slugs?: readonly string[]): Promise<Person> => {
      made += 1;
      const name = `person-${made}`;
      const email = `${name}@operations.test`;
      const created = await site.nextly.users.create({
        email,
        password: "Password123!",
        data: { name, isActive: true },
      });
      const id = String((created.item as { id: string | number }).id);
      let roleId = "";
      if (slugs !== undefined) {
        const { items } = await site.nextly.permissions.find({
          overrideAccess: true,
          limit: 1000,
        });
        const role = await site.nextly.roles.create({
          data: {
            name: `holds ${name}`,
            slug: `holds-${name}`,
            permissionIds: slugs.map(slug => {
              const found = items.find(each => each.slug === slug);
              if (found === undefined) throw new Error(`no permission ${slug}`);
              return String(found.id);
            }),
          },
        });
        roleId = String(role.item.id);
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
      return {
        id,
        roleId,
        holds: slugs ?? [],
        cookie: `nextly_session=${token}`,
      };
    };
    const posts = async (count: number, more: Doc = {}) => {
      const ids: string[] = [];
      for (let at = 0; at < count; at += 1) {
        const { item } = await site.nextly.create({
          collection: "posts",
          data: { title: `Post ${at}`, summary: "Before", ...more },
          overrideAccess: true,
        } as never);
        ids.push(String((item as { id: string | number }).id));
      }
      return ids;
    };
    const post = async () => String((await posts(1))[0]);
    const summaryOf = async (id: string) =>
      (
        (await site.nextly.findByID({
          collection: "posts",
          id,
          overrideAccess: true,
          draft: true,
        } as never)) as Doc
      )["summary"];

    beforeAll(async () => {
      vi.stubEnv("AI_STUB_KEY", "sk-stub-operations");
      server = await startScriptedModelServer(() => ANSWER);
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
          pipelineRunner(runtime, {
            site: pipelineSiteOf(runtime),
            limits: { retries: 0 },
          })
      );
      const words = definePlugin({
        name: OWNER,
        version: "1.0.0",
        nextly: ">=0.0.0",
        contributes: {
          aiTasks: [
            task("alt"),
            task("kept", { cacheable: true }),
            task("fill", { resultGoesTo: "draft" }),
            task("answer", { resultGoesTo: "caller", toResult: undefined }),
          ] as never,
          routes: [
            {
              method: "POST",
              path: "/me",
              checksAccess: true,
              handler: async (_req, { caller }) => {
                me = await caller?.identity();
                return Response.json({});
              },
            },
          ],
        },
      });
      operations = new Map(
        [
          ...(ai.contributes?.operations ?? []),
          ...(ai.contributes?.aiTaskOperations?.(
            (words.contributes?.aiTasks ?? []).map(each => ({
              ...each,
              owner: OWNER,
            }))
          ) ?? []),
        ].map(op => [op.id, op])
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
            versions: { drafts: true },
            fields: [
              { name: "title", type: "text" as const },
              { name: "summary", type: "text" as const },
            ],
          } as never,
        ],
        plugins: [words, captured],
      });
      // The site's first account is its super admin.
      owner = await person();
      editor = await person(EDITS);
      bulkEditor = await person([...EDITS, "run-bulk-ai-jobs"]);
      reader = await person(["use-ai", "read-posts"]);
      await settings("prices", {
        overrides: [{ provider: "stub", model: "small", ...PRICE }],
      });
    }, SLOW);

    beforeEach(async () => {
      for (const each of await jobs()) {
        await plugin().services.runs.cancel(each.id);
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
      "say what a run would cost with nothing sent, then run once and say what it cost",
      async () => {
        const entry = await post();
        const as = contextOf(editor);
        const plan = await dryRun(taskId("alt"), on(entry), as);
        expect(plan.steps.join("\n")).toContain("$201 of the site's AI budget");
        expect(asked()).toBe(0);
        expect(await ledger()).toEqual([]);

        const answer = await run(taskId("alt"), on(entry), as);
        expect(asked()).toBe(1);
        expect(answer).toMatchObject({
          result: { alt: "From AI" },
          draft: null,
          estimate: {
            provider: "stub",
            model: "small",
            costMicroUsd: ESTIMATED,
            saved: false,
          },
          cost: { tokensIn: 5, tokensOut: 100_000, costMicroUsd: COST },
        });
        const [kept] = await waiting();
        expect(answer["suggestion"]).toEqual({ id: kept?.id });
        expect(await summaryOf(entry)).toBe("Before");
        expect((await ledger()).map(row => row.startedBy)).toEqual(["cli"]);
        expect(
          operation(taskId("alt")).text?.(answer, { color: false, again: [] })
        ).toEqual([
          expect.stringContaining(String(kept?.id)),
          expect.stringContaining("Cost: $200.005, estimated at $201"),
        ]);
      },
      SLOW
    );

    it(
      "keep a draft where the task's result is one, and answer what only answers",
      async () => {
        const entry = await post();
        const as = contextOf(editor);
        const filled = await run(taskId("fill"), on(entry), as);
        expect(filled).toMatchObject({
          suggestion: null,
          draft: { keptBack: [] },
        });
        expect(await summaryOf(entry)).toBe("From AI");
        // Somebody who may only read is shown what is published.
        const [live] = await posts(1, { status: "published" });
        const answered = await run(
          taskId("answer"),
          { collection: "posts", id: live },
          contextOf(reader)
        );
        expect(answered).toMatchObject({
          result: { alt: "From AI" },
          suggestion: null,
          draft: null,
        });
      },
      SLOW
    );

    it(
      "are refused before anything is sent where a budget has no room, and use a saved answer all the same",
      async () => {
        const [first = "", second = ""] = await posts(2);
        const as = contextOf(editor);
        await run(taskId("kept"), on(first), as);
        expect(asked()).toBe(1);
        await budget(100);
        for (const ask of [dryRun, run]) {
          await expect(
            ask(taskId("kept"), on(second), as)
          ).rejects.toMatchObject({ code: "AI_BUDGET_USED_UP" });
        }
        expect(asked()).toBe(1);
        const again = await run(taskId("kept"), on(first), as);
        expect(again).toMatchObject({
          estimate: { saved: true, costMicroUsd: 0 },
        });
        expect(asked()).toBe(1);
      },
      SLOW
    );

    it(
      "are refused to whoever may not have the result, and record the agent that ran one",
      async () => {
        const entry = await post();
        for (const ask of [dryRun, run]) {
          await expect(
            ask(taskId("alt"), on(entry), contextOf(reader))
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
        }
        expect(asked()).toBe(0);
        await run(taskId("alt"), on(entry), contextOf(editor, AGENT));
        expect(await ledger()).toMatchObject([
          { startedBy: "agent", agentId: AGENT.id },
        ]);
      },
      SLOW
    );

    it(
      "start a job only once its estimate is agreed to, and that one once",
      async () => {
        const entries = await posts(3);
        const as = contextOf(bulkEditor, AGENT);
        const unasked = run(jobId("alt"), over(entries), as);
        await expect(unasked).rejects.toMatchObject({
          code: "INVALID_INPUT",
          publicMessage: expect.stringMatching(
            /3 entries .*\$603.*--confirm [0-9a-f]{64}\.[0-9a-f]{32}/
          ) as string,
        });
        expect(await jobs()).toEqual([]);

        const confirm = await confirmOf(entries, as);
        await expect(
          run(jobId("alt"), over(entries.slice(1), confirm), as)
        ).rejects.toMatchObject({ code: "CONFLICT" });
        expect(await jobs()).toEqual([]);

        const started = await run(jobId("alt"), over(entries, confirm), as);
        expect(started).toMatchObject({
          started: true,
          entries: 3,
          estimate: { costMicroUsd: 3 * ESTIMATED },
          costMicroUsd: 0,
        });
        expect(
          await run(jobId("alt"), over(entries, confirm), as)
        ).toMatchObject({ job: started["job"], started: false });
        expect((await jobs()).map(each => each.id)).toEqual([started["job"]]);
        expect(asked()).toBe(0);
      },
      SLOW
    );

    it(
      "answer a confirm that comes again once its job is done, by the route's start too, and start anew for an estimate made since",
      async () => {
        const entries = await posts(1);
        const as = contextOf(bulkEditor);
        const start = (confirm: string) =>
          run(jobId("alt"), over(entries, confirm), as);
        const one = await confirmOf(entries, as);
        const other = await confirmOf(entries, as);
        const { job, started } = await start(one);
        expect(started).toBe(true);
        expect(await start(other)).toMatchObject({ job, started: false });
        await plugin().services.runs.driveNow(String(job));
        for (const again of [one, other]) {
          expect(await start(again)).toMatchObject({
            job,
            started: false,
            state: "done",
          });
        }
        // The confirm a dry run gives is the one the package's route takes.
        const routed = await call(
          "POST",
          "plugins/@nextlyhq/plugin-ai/bulk/jobs",
          bulkEditor,
          {
            task: { owner: OWNER, name: "alt" },
            target: { collection: "posts", field: "summary" },
            entries,
            confirm: other,
          }
        );
        expect(routed.status).toBe(200);
        expect((routed.body["item"] as Doc)["id"]).toBe(job);

        // Of the second it ended in, an estimate is still taken for its own.
        await new Promise(done => setTimeout(done, 1_100));
        const anew = await start(await confirmOf(entries, as));
        expect(anew["started"]).toBe(true);
        expect(anew["job"]).not.toBe(job);
        expect(asked()).toBe(1);
      },
      SLOW
    );

    it(
      "start a person's job and their key's own, though both send one confirm",
      async () => {
        const entries = await posts(1);
        const person = contextOf(bulkEditor);
        const onKey = {
          ...person,
          aiCaller: { ...person.aiCaller, apiKeyId: "key-1" },
        };
        const confirm = await confirmOf(entries, person);
        const ids = new Set<unknown>();
        for (const as of [person, onKey]) {
          const begun = await run(jobId("alt"), over(entries, confirm), as);
          expect(begun["started"]).toBe(true);
          expect(
            await run(jobId("alt"), over(entries, confirm), as)
          ).toMatchObject({ job: begun["job"], started: false });
          ids.add(begun["job"]);
        }
        expect(ids.size).toBe(2);
      },
      SLOW
    );

    it(
      "start no job for somebody who may not run bulk jobs",
      async () => {
        await expect(
          dryRun(jobId("alt"), over([await post()]), contextOf(editor))
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await jobs()).toEqual([]);
      },
      SLOW
    );

    it(
      "let a person alone accept what they made, as they were shown it",
      async () => {
        const entry = await post();
        const person = contextOf(editor);
        await run(taskId("alt"), on(entry), person);
        const list = await run(
          "ai.suggestions.list",
          { collection: "posts", id: entry },
          person
        );
        const [shown] = list["items"] as Doc[];
        const said = { id: shown?.["id"], seenHash: shown?.["currentHash"] };
        const onKey = {
          ...person,
          aiCaller: { ...person.aiCaller, apiKeyId: "key-1" },
        };
        for (const as of [contextOf(editor, AGENT), onKey]) {
          for (const ask of [dryRun, run]) {
            await expect(
              ask("ai.suggestions.accept", said, as)
            ).rejects.toMatchObject({ code: "FORBIDDEN" });
          }
        }
        expect(await waiting()).toHaveLength(1);
        await expect(
          run(
            "ai.suggestions.accept",
            { ...said, seenHash: "0".repeat(64) },
            person
          )
        ).rejects.toMatchObject({ code: "CONFLICT" });
        expect(await summaryOf(entry)).toBe("Before");

        expect(await run("ai.suggestions.accept", said, person)).toMatchObject({
          live: false,
          keptBack: [],
        });
        expect(await waiting()).toEqual([]);
        expect(await summaryOf(entry)).toBe("From AI");
      },
      SLOW
    );

    it(
      "let an agent dismiss only what was made for its own person",
      async () => {
        const entry = await post();
        await run(taskId("alt"), on(entry), contextOf(editor));
        const id = (await waiting())[0]?.id;
        await expect(
          run("ai.suggestions.dismiss", { id }, contextOf(bulkEditor, AGENT))
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await waiting()).toHaveLength(1);
        await run("ai.suggestions.dismiss", { id }, contextOf(editor, AGENT));
        expect(await waiting()).toEqual([]);
        expect(await summaryOf(entry)).toBe("Before");
      },
      SLOW
    );

    it(
      "run through the site's command door on an API key, on its own grants, and an accept is refused there",
      async () => {
        const entry = await post();
        const { key } = await site.nextly.apiKeys.create({
          userId: editor.id,
          name: "operations",
          tokenType: "role-based",
          roleId: editor.roleId,
          expiresIn: "30d",
        });
        const { body: access } = await call("GET", "ai-access", owner);
        if (access["level"] !== "drafts") {
          const { status } = await call("PATCH", "ai-access", owner, {
            from: access["level"],
            to: "drafts",
          });
          expect(status).toBe(200);
        }
        const ask = (operationId: string, input: Doc) =>
          call(
            "POST",
            "command",
            { bearer: key },
            { operation: operationId, input },
            { "nextly-protocol-version": "1" }
          );
        const ran = await ask(taskId("alt"), on(entry));
        expect(ran.status, JSON.stringify(ran.body)).toBe(200);
        expect(ran.body["result"]).toMatchObject({
          estimate: { costMicroUsd: ESTIMATED },
          cost: { costMicroUsd: COST },
        });
        expect(asked()).toBe(1);

        const [kept] = await waiting();
        const accepted = await ask("ai.suggestions.accept", {
          id: kept?.id,
          seenHash: "0".repeat(64),
        });
        expect(accepted.status).toBe(403);
        expect(await waiting()).toHaveLength(1);

        await budget(100);
        const refused = await ask(taskId("alt"), on(entry));
        expect(refused.status).toBe(429);
        expect(refused.body["error"]).toMatchObject({
          code: "AI_BUDGET_USED_UP",
        });
        expect(asked()).toBe(1);
      },
      SLOW
    );

    /** Sets the site's AI access as its owner does. */
    const aiAccess = async (to: "drafts" | "off") => {
      const { body } = await call("GET", "ai-access", owner);
      if (body["level"] === to) return;
      const { status } = await call("PATCH", "ai-access", owner, {
        from: body["level"],
        to,
      });
      expect(status).toBe(200);
    };
    /** A command-line sign-in of `who`'s, approved from their admin session. */
    const signInOf = async (who: Person) => {
      const begun = await call("POST", "cli-sign-in/phone", who, {});
      expect(begun.status, JSON.stringify(begun.body)).toBe(201);
      const approved = await call("POST", "cli-sign-in/phone/approve", who, {
        code: begun.body["userCode"],
      });
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
      const { body } = await call("POST", "cli-sign-in/phone/token", who, {
        pollToken: begun.body["pollToken"],
      });
      expect(body["status"]).toBe("signed-in");
      return { bearer: String(body["accessToken"]) };
    };
    /** An agent's pass made from a sign-in of `who`'s. */
    const passOf = async (who: Person) => {
      const signIn = await signInOf(who);
      const { status, body } = await call(
        "POST",
        "cli-sign-in/agent-pass",
        signIn,
        { agentName: AGENT.name }
      );
      expect(status, JSON.stringify(body)).toBe(201);
      const item = body["item"] as Doc;
      return {
        signIn,
        id: String(item["credentialId"]),
        bearer: String(item["accessToken"]),
      };
    };
    const signOut = (as: Who) => call("POST", "cli-sign-in/sign-out", as, {});

    /** What a job is started with, and what then stops it. */
    interface Started {
      readonly bearer: string;
      readonly end: () => Promise<unknown>;
    }
    const starters: readonly [string, (who: Person) => Promise<Started>][] = [
      [
        "an agent's pass, revoked",
        async who => {
          const pass = await passOf(who);
          return {
            bearer: pass.bearer,
            end: () => call("DELETE", `cli-sign-ins/${pass.id}`, who),
          };
        },
      ],
      [
        "an agent's pass, the sign-in it came from signed out",
        async who => {
          const { signIn, bearer } = await passOf(who);
          return { bearer, end: () => signOut(signIn) };
        },
      ],
      [
        "an agent's pass, AI access turned off",
        async who => ({
          bearer: (await passOf(who)).bearer,
          end: () => aiAccess("off"),
        }),
      ],
      [
        "a person's sign-in, signed out",
        async who => {
          const signIn = await signInOf(who);
          return { ...signIn, end: () => signOut(signIn) };
        },
      ],
      [
        "a person's sign-in, one AI permission it needs taken from them",
        async who => ({
          ...(await signInOf(who)),
          end: async () => {
            const { items } = await site.nextly.permissions.find({
              overrideAccess: true,
              limit: 1000,
            });
            return site.nextly.roles.setPermissions({
              roleId: who.roleId,
              permissionIds: items
                .filter(
                  ({ slug }) => slug !== "use-ai" && who.holds.includes(slug)
                )
                .map(({ id }) => String(id)),
            });
          },
        }),
      ],
      [
        "an API key, revoked",
        async who => {
          const made = await site.nextly.apiKeys.create({
            userId: who.id,
            name: "jobs",
            tokenType: "role-based",
            roleId: who.roleId,
            expiresIn: "30d",
          });
          return {
            bearer: made.key,
            end: () => site.nextly.apiKeys.revoke({ id: String(made.doc.id) }),
          };
        },
      ],
    ];
    it.each(starters)(
      "start a job through the command door that stops with what it was started with: %s",
      async (_what, startedWith) => {
        await aiAccess("drafts");
        const who = await person([...EDITS, "run-bulk-ai-jobs"]);
        const ask = async (bearer: string, body: Doc) => {
          const answer = await call("POST", "command", { bearer }, body, {
            "nextly-protocol-version": "1",
          });
          expect(answer.status, JSON.stringify(answer.body)).toBe(200);
          return answer.body;
        };
        /** Estimates a job over `count` entries and starts it, on `bearer`; its id. */
        const start = async (bearer: string, count: number) => {
          const entries = await posts(count);
          const { plan } = await ask(bearer, {
            operation: jobId("alt"),
            input: over(entries),
            dryRun: true,
          });
          const [, confirm] =
            /--confirm (\S+)/.exec(
              ((plan as Doc)["steps"] as string[]).join("\n")
            ) ?? [];
          const { result } = await ask(bearer, {
            operation: jobId("alt"),
            input: over(entries, confirm),
          });
          expect(result).toMatchObject({ started: true, entries: count });
          return String((result as Doc)["job"]);
        };
        const { runs } = plugin().services;

        // While it stands, its job runs to the end (the control). On one of its
        // own: a job's start takes all that one agent may change in 10 minutes.
        const first = await start((await startedWith(who)).bearer, 1);
        await runs.driveNow(first);
        expect(await runs.get(first)).toMatchObject({
          state: "done",
          startedBy: who.id,
        });
        expect(asked()).toBe(1);

        const { bearer, end } = await startedWith(who);
        const second = await start(bearer, 2);
        await end();
        expect(await runs.driveNow(second)).toEqual({ ran: true });
        const stopped = await runs.get(second);
        expect(stopped?.state).toBe("failed");
        expect(stopped?.error).toContain("RUN_STARTER_NO_LONGER_STANDS");
        // Nothing of it was sent, so nothing of it is paid for.
        expect(asked()).toBe(1);

        // Nor does another start with it: the door itself refuses.
        const refused = await call(
          "POST",
          "command",
          { bearer },
          { operation: jobId("alt"), input: over(await posts(1)) },
          { "nextly-protocol-version": "1" }
        );
        expect([401, 403, 404]).toContain(refused.status);
        expect(await jobs()).toEqual([]);
      },
      SLOW
    );
  }
);
