/**
 * Suggestions on a started site: a task's run keeps one beside its field, and
 * the package's routes answer it, through core's handler, to real sessions and
 * real API keys. The runs go through the package's own pipeline to a model
 * server on this machine.
 *
 * What separates a right answer from one that only looks right: a list that
 * counts what it left out, a refusal that differs from "not there", a state
 * kept from the last read, and a run left waiting on a suggestion that is gone.
 */
process.env["NEXTLY_SECRET"] =
  process.env["NEXTLY_SECRET"] ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin } from "@nextlyhq/plugin-sdk";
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

import { usageTable } from "../ledger/tables";
import { pipelineSiteOf } from "../pipeline/register";
import { pipelineRunner } from "../pipeline/runner";
import { aiPlugin } from "../plugin";
import type { AIRuntime } from "../runtime";
import { cache, suggestions } from "../schema/tables";
import {
  startStubModelServer,
  type StubModelServer,
} from "../test-support/stub-model-server";

import {
  ACCEPTED_KEEP_DAYS,
  SUGGESTION_KEEP_DAYS,
  suggestionsPass,
} from "./cleanup";
import { suggestionsOf, type SuggestionSite } from "./started";
import { settleRun } from "./store";

const SLOW = 180_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const PREFIX = "plugins/@nextlyhq/plugin-ai/suggestions";

type Doc = Record<string, unknown>;
/** Who asks: a session's cookie, an API key, or nobody. */
type Who = { cookie: string } | { bearer: string } | null;

const task = (name: string, reads: string[]) => ({
  name,
  version: 2,
  title: name,
  description: `The ${name} task.`,
  input: z.object({}),
  output: z.object({ alt: z.string() }),
  role: "fast" as const,
  instructions: "Describe the entry in one sentence.",
  reads,
  resultGoesTo: "suggestion" as const,
  cacheable: name === "kept",
  toResult: (output: unknown) => (output as { alt: string }).alt,
});

describe.each(getConfiguredTestDialects())(
  "AI suggestions on %s",
  (dialect: TestDialect) => {
    let site: TestNextly;
    let server: StubModelServer;
    let runtime: AIRuntime | undefined;
    const ids: Record<string, string> = {};
    const who: Record<string, Exclude<Who, null>> = {};
    let post = "";
    /** Who the slogan's own rule keeps from changing it, by name. */
    let lockedFor: string | undefined;
    let hookPublishes = false;

    const db = (): SuggestionSite["db"] => {
      const started =
        runtime === undefined ? undefined : suggestionsOf(runtime);
      if (started === undefined) throw new Error("the plugin never started");
      return started.db;
    };
    const kept = () => db().select(suggestions).all();
    const results = async () =>
      (await db().select(usageTable).all()).map(row => row.result).sort();

    const call = async (
      method: "GET" | "DELETE" | "POST",
      path: string,
      as: Who,
      sent?: Doc
    ) => {
      const headers: Record<string, string> = { origin: ORIGIN };
      if (sent !== undefined) headers["content-type"] = "application/json";
      if (as !== null && "cookie" in as) {
        headers["cookie"] = `${as.cookie}; nextly_csrf=${CSRF}`;
        headers["x-csrf-token"] = CSRF;
      } else if (as !== null) headers["authorization"] = `Bearer ${as.bearer}`;
      const [pathname = ""] = `${PREFIX}${path}`.split("?");
      const response = await createDynamicHandlers()[method](
        new Request(`${ORIGIN}/api/${PREFIX}${path}`, {
          method,
          headers,
          ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
        }),
        { params: Promise.resolve({ params: pathname.split("/") }) }
      );
      const body = (await response.json()) as Doc;
      const cached = response.headers.get("cache-control");
      return { status: response.status, body, cached };
    };
    const list = async (as: Who, entry = post) =>
      call("GET", `?collection=posts&entry=${entry}`, as);
    const listed = async (as: Who) =>
      ((await list(as)).body["items"] ?? []) as Doc[];

    const run = (name = "suggest", over: Doc = {}, field = "summary") =>
      site.nextly.ai.run({
        user: { id: ids["editor"] },
        task: { owner: "@test/words", name },
        input: {},
        target: { collection: "posts", id: post, field },
        ...over,
      } as never) as Promise<{ suggestion?: { id: string } }>;
    /** The newest activity line of a kind of the package's, its facts read. */
    const lineOf = async (kind: string) => {
      const rows = await site.adapter.select<Doc>("audit_log", {});
      const line = rows.findLast(
        row => row["kind"] === `nextlyhq-plugin-ai.${kind}`
      );
      const metadata = line?.["metadata"];
      return {
        ...line,
        metadata: (typeof metadata === "string"
          ? JSON.parse(metadata)
          : metadata) as Doc,
      };
    };
    /** `work` while one of the package's tables isn't there, so a write to it fails. */
    const whileMissing = async (table: string, work: () => Promise<void>) => {
      const rename = (from: string, to: string) =>
        site.adapter.executeQuery(`ALTER TABLE ${from} RENAME TO ${to}`);
      await rename(table, `${table}_away`);
      try {
        await work();
      } finally {
        await rename(`${table}_away`, table);
      }
    };
    const edit = (data: Doc) =>
      site.nextly.update({
        collection: "posts",
        id: post,
        data: { ...data, _overwrite: true },
        overrideAccess: true,
      } as never);

    beforeAll(async () => {
      vi.stubEnv("AI_STUB_KEY", "sk-stub-suggestions");
      server = await startStubModelServer({ alt: "From AI" });
      site = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        collections: [
          {
            slug: "posts",
            status: true,
            hooks: {
              beforeChange: [
                ({ data }: { data?: Doc }) =>
                  hookPublishes ? { ...data, status: "published" } : data,
              ],
            },
            fields: [
              { name: "title", type: "text" as const },
              { name: "summary", type: "text" as const },
              // What only the owner may change.
              {
                name: "slogan",
                type: "text" as const,
                access: {
                  update: ({ user }: { user?: { id?: string } | null }) =>
                    lockedFor === undefined || user?.id !== ids[lockedFor],
                },
              },
              {
                name: "notes",
                type: "text" as const,
                access: {
                  read: ({ user }: { user?: { id?: string } | null }) =>
                    user?.id !== ids["narrow"],
                },
              },
            ],
          } as never,
        ],
        plugins: [
          definePlugin({
            name: "@test/words",
            version: "1.0.0",
            nextly: ">=0.0.0",
            contributes: {
              aiTasks: [
                task("suggest", ["title"]),
                task("from-notes", ["title", "notes"]),
                task("kept", ["title"]),
              ],
            },
          }),
          aiPlugin(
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
            each => {
              runtime = each;
              return pipelineRunner(each, { site: pipelineSiteOf(each) });
            }
          ),
        ],
      });
      const permissions = (
        await site.nextly.permissions.find({
          overrideAccess: true,
          limit: 1000,
        })
      ).items;
      const roleOf = async (name: string, slugs: readonly string[]) => {
        const role = await site.nextly.roles.create({
          data: {
            name: `holds ${name}`,
            slug: `holds-${name}`,
            permissionIds: slugs.map(slug => {
              const found = permissions.find(each => each.slug === slug);
              if (found === undefined) throw new Error(`no permission ${slug}`);
              return String(found.id);
            }),
          },
        });
        return String(role.item.id);
      };
      const account = async (name: string, slugs?: readonly string[]) => {
        const made = await site.nextly.users.create({
          email: `${name}@suggestions.test`,
          password: "Password123!",
          data: { name, isActive: true },
        });
        const id = String((made.item as { id: string | number }).id);
        ids[name] = id;
        if (slugs !== undefined) {
          const assigned = await new ServiceContainer(
            site.adapter
          ).userRoles.assignRoleToUser(id, await roleOf(name, slugs));
          if (!assigned.success) throw new Error(assigned.message);
        }
        const token = await signAccessToken(
          buildClaims({
            userId: id,
            email: `${name}@suggestions.test`,
            name,
            image: null,
            roleIds: [],
            sessionEpoch: 0,
          }),
          process.env["NEXTLY_SECRET"] ?? ""
        );
        who[name] = { cookie: `nextly_session=${token}` };
      };
      // The site's first account is its super admin.
      await account("owner");
      const edits = ["use-ai", "read-posts", "update-posts"];
      await account("editor", edits);
      await account("narrow", edits);
      await account("reader", ["use-ai", "read-posts"]);
      for (const name of ["editor", "owner"]) {
        const { key } = await site.nextly.apiKeys.create({
          userId: ids[name] ?? "",
          name: `${name}'s key`,
          tokenType: "role-based",
          roleId: await roleOf(`${name}-key`, edits),
          expiresIn: "30d",
        });
        who[`${name}Key`] = { bearer: key };
      }
    }, SLOW);

    beforeEach(async () => {
      lockedFor = undefined;
      hookPublishes = false;
      const { item } = await site.nextly.create({
        collection: "posts",
        data: { title: "A heron", summary: "Before", notes: "for editors" },
        overrideAccess: true,
      });
      post = String((item as { id: string | number }).id);
      // The package makes its runner at the first run, so one is made.
      if (runtime === undefined) await run();
      const kept = db();
      await kept
        .delete(suggestions)
        .where(isNotNull(kept.table(suggestions).id));
      await kept.delete(usageTable).where(isNotNull(kept.table(usageTable).id));
      await kept.delete(cache).where(isNotNull(kept.table(cache).id));
    }, SLOW);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await site?.destroy();
      await server?.close();
    });

    it(
      "keeps a run's result beside its field, writing nothing to the entry, and says what made it",
      async () => {
        const { suggestion } = await run("suggest", {
          agent: { id: "agent-1", name: "Docs Agent" },
        });
        const { status, body, cached } = await list(who["editor"] ?? null);
        expect(status).toBe(200);
        expect(cached).toBe("private, no-store");
        expect(body["meta"]).toMatchObject({ total: 1, totalPages: 1 });
        const [row] = await kept();
        expect(body["items"]).toEqual([
          {
            id: suggestion?.id,
            collection: "posts",
            entryId: post,
            field: "summary",
            proposed: "From AI",
            current: "Before",
            currentHash: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
            state: "waiting",
            goesLive: false,
            madeBy: {
              task: { owner: "@test/words", name: "suggest", version: 2 },
              provider: "stub",
              model: "small",
              personId: ids["editor"],
              agent: { id: "agent-1", name: "Docs Agent" },
              runId: row?.runId,
            },
            createdAt: expect.any(String) as unknown,
          },
        ]);
        const one = await call(
          "GET",
          `/${suggestion?.id ?? ""}`,
          who["editor"] ?? null
        );
        expect(one.body).toMatchObject({
          id: suggestion?.id,
          current: "Before",
        });
        expect(one.cached).toBe("private, no-store");
        // The run waits with it, under the id the suggestion names.
        const [spent] = await db().select(usageTable).all();
        expect(spent).toMatchObject({ id: row?.runId, result: "waiting" });
        const entry = await site.nextly.findByID({
          collection: "posts",
          id: post,
          status: "all",
          overrideAccess: true,
        } as never);
        expect(entry).toMatchObject({ summary: "Before" });
        const line = await lineOf("suggestion-made");
        expect(line).toMatchObject({ actorUserId: ids["editor"] });
        expect(line.metadata).toMatchObject({
          madeBy: "Docs Agent, using the site's AI",
          task: "@test/words/suggest",
          entryId: post,
          field: "summary",
        });
        expect(JSON.stringify(line)).not.toContain("From AI");
      },
      SLOW
    );

    it(
      "is outdated once its field changes, by an edit made while the model answered too, and waits again once it is back",
      async () => {
        await run();
        const state = async () => (await listed(who["editor"] ?? null))[0];
        await edit({ title: "Another field" });
        expect(await state()).toMatchObject({ state: "waiting" });
        await edit({ summary: "By a person" });
        expect(await state()).toMatchObject({
          state: "outdated",
          current: "By a person",
        });
        await edit({ summary: "Before" });
        expect(await state()).toMatchObject({ state: "waiting" });
      },
      SLOW
    );

    it(
      "gives way to a newer one for its field, one alone however many come at once, each run it replaced discarded",
      async () => {
        const first = (await run()).suggestion?.id;
        const { suggestion } = await run("suggest", {
          user: { id: ids["owner"] },
        });
        expect((await kept()).map(row => row.id)).toEqual([suggestion?.id]);
        expect(await results()).toEqual(["discarded", "waiting"]);
        // Told in the log, as whose run took its place.
        const line = await lineOf("suggestion-replaced");
        expect(line).toMatchObject({ actorUserId: ids["owner"] });
        expect(line.metadata).toMatchObject({ suggestionId: first });
        await Promise.all([run(), run(), run()]);
        expect(await kept()).toHaveLength(1);
        expect(
          (await results()).filter(each => each === "waiting")
        ).toHaveLength(1);
        await run("suggest", {}, "title");
        expect(await kept()).toHaveLength(2);
      },
      SLOW
    );

    it(
      "keeps one from an answer used again, whose run stays one that cost nothing",
      async () => {
        await run("kept");
        await run("kept");
        expect(await kept()).toHaveLength(1);
        expect(await results()).toEqual(["cached", "discarded"]);
      },
      SLOW
    );

    it(
      "is there only for whoever may change its field and is shown what it was made from: elsewhere a list says nothing of it, and its id is one that isn't there",
      async () => {
        const { suggestion } = await run("from-notes");
        const id = suggestion?.id ?? "";
        const missing = await call(
          "GET",
          "/0198f000-0000-7000-8000-000000000000",
          who["reader"] ?? null
        );
        const without = async (as: Who, entry?: string) =>
          (await list(as, entry)).body;
        const nothing = await without(who["editor"] ?? null, "no-such-entry");
        expect(nothing["items"]).toEqual([]);
        expect(missing.status).toBe(404);
        for (const name of ["reader", "narrow"]) {
          const as = who[name] ?? null;
          expect(await without(as)).toEqual(nothing);
          for (const method of ["GET", "DELETE"] as const) {
            const answer = await call(method, `/${id}`, as);
            expect(sayingNoId(answer)).toEqual(sayingNoId(missing));
          }
        }
        expect(await listed(who["editor"] ?? null)).toHaveLength(1);
        expect((await list(null)).status).toBe(401);
        expect((await call("DELETE", `/${id}`, null)).status).toBe(401);
        expect(await kept()).toHaveLength(1);
      },
      SLOW
    );

    it(
      "is there only for the person it was made for while a field it was made from holds another value",
      async () => {
        await run();
        const told = async () => ({
          narrow: (await listed(who["narrow"] ?? null)).length,
          editor: (await listed(who["editor"] ?? null)).length,
          editorKey: (await listed(who["editorKey"] ?? null)).length,
        });
        const everybody = { narrow: 1, editor: 1, editorKey: 1 };
        expect(await told()).toEqual(everybody);
        await edit({ title: "Another heron" });
        expect(await told()).toEqual({ narrow: 0, editor: 1, editorKey: 0 });
        await edit({ title: "A heron" });
        expect(await told()).toEqual(everybody);
        // What is kept of the value is a mark of it.
        expect(JSON.stringify(await kept())).not.toContain("A heron");
      },
      SLOW
    );

    it(
      "is dismissed by a person who is shown it, taken away at once with its run discarded, and dismissed once",
      async () => {
        const id = (await run()).suggestion?.id ?? "";
        const first = await call("DELETE", `/${id}`, who["narrow"] ?? null);
        expect(first.status).toBe(200);
        expect(await kept()).toEqual([]);
        expect(await results()).toEqual(["discarded"]);
        const line = await lineOf("suggestion-dismissed");
        expect(line).toMatchObject({ actorUserId: ids["narrow"] });
        expect(line.metadata).toMatchObject({
          madeBy: "AI (suggest, small)",
          suggestionId: id,
        });
        const again = await call("DELETE", `/${id}`, who["narrow"] ?? null);
        expect(again.status).toBe(404);
      },
      SLOW
    );

    it(
      "is dismissed by an API key only where it was made for the key's owner",
      async () => {
        const id = (await run()).suggestion?.id ?? "";
        const others = await call("DELETE", `/${id}`, who["ownerKey"] ?? null);
        expect(others.status).toBe(403);
        expect(await kept()).toHaveLength(1);
        const own = await call("DELETE", `/${id}`, who["editorKey"] ?? null);
        expect(own.status).toBe(200);
        expect(await kept()).toEqual([]);
      },
      SLOW
    );

    describe("a person's accept", () => {
      const stored = async (): Promise<Doc> =>
        (await site.nextly.findByID({
          collection: "posts",
          id: post,
          status: "all",
          draft: true,
          overrideAccess: true,
        } as never)) as Doc;
      /** The suggestion as the editor is shown it, and an accept of it. */
      const waiting = async (field = "summary") => {
        const id = (await run("suggest", {}, field)).suggestion?.id ?? "";
        const shown = await call("GET", `/${id}`, who["editor"] ?? null);
        const seenHash = String(shown.body["currentHash"]);
        const accept = (as: Who, sent: Doc = { seenHash }) =>
          call("POST", `/${id}/accept`, as, sent);
        return { id, seenHash, accept };
      };

      it(
        "puts the value in its field as their draft, once, and says who accepted it and when",
        async () => {
          const { id, accept } = await waiting();
          const answers = await Promise.all([
            accept(who["narrow"] ?? null),
            accept(who["narrow"] ?? null),
          ]);
          expect(answers.map(({ status }) => status).sort()).toEqual([
            200, 404,
          ]);
          expect(
            answers.find(({ status }) => status === 200)?.body
          ).toMatchObject({ item: { id, keptBack: [], live: false } });
          expect(await stored()).toMatchObject({
            summary: "From AI",
            status: "draft",
          });
          const [row] = await kept();
          expect(row).toMatchObject({
            state: "accepted",
            reviewerId: ids["narrow"],
            openKey: null,
          });
          expect(row?.reviewedAt).toBeInstanceOf(Date);
          // The record says who and when. What was proposed is in the entry now.
          expect(row?.proposedValue).toEqual({ value: null });
          expect(await results()).toEqual(["kept"]);
          expect(await listed(who["editor"] ?? null)).toEqual([]);
          const line = await lineOf("suggestion-accepted");
          expect(line).toMatchObject({ actorUserId: ids["narrow"] });
          expect(line.metadata).toMatchObject({ suggestionId: id });
          // Its field is free for another.
          await run();
          expect(await kept()).toHaveLength(2);
        },
        SLOW
      );

      it(
        "leaves its run kept, where the run's own line is written after it too",
        async () => {
          const { id, accept } = await waiting();
          const runId = (await kept())[0]?.runId ?? "";
          expect((await accept(who["editor"] ?? null)).status).toBe(200);
          // As it stands where the accept came first: written since, as waiting.
          const table = db().table(usageTable);
          await db()
            .update(usageTable, { result: "waiting" })
            .where(isNotNull(table.id));
          await settleRun(db(), { id, runId });
          expect(await results()).toEqual(["kept"]);
        },
        SLOW
      );

      it(
        "stands or falls with its run's line: where that can't be written the field stays as it was and the suggestion waits",
        async () => {
          const { accept } = await waiting();
          await whileMissing("ai__usage", async () => {
            const answer = await accept(who["editor"] ?? null);
            expect(answer.status).toBeGreaterThanOrEqual(500);
          });
          expect(await stored()).toMatchObject({ summary: "Before" });
          expect((await kept()).map(row => row.state)).toEqual(["waiting"]);
          expect((await accept(who["editor"] ?? null)).status).toBe(200);
          expect(await results()).toEqual(["kept"]);
        },
        SLOW
      );

      it(
        "is refused to an API key, though it may change the field as its owner may, before the suggestion or what it sent is looked at",
        async () => {
          const { accept } = await waiting();
          const key = who["editorKey"] ?? null;
          const missing = "/0198f000-0000-7000-8000-000000000000/accept";
          expect((await call("POST", missing, key, {})).status).toBe(403);
          const answer = await accept(key);
          expect(answer.status).toBe(403);
          expect(JSON.stringify(answer.body)).toContain(
            "Only a signed-in person can accept an AI suggestion."
          );
          expect(await stored()).toMatchObject({ summary: "Before" });
          expect((await kept())[0]?.state).toBe("waiting");
          expect((await accept(who["editor"] ?? null)).status).toBe(200);
        },
        SLOW
      );

      it(
        "says the value they were shown: another now, or none, is refused, and the answer doesn't say it",
        async () => {
          const { accept } = await waiting();
          await edit({ summary: "By a person" });
          const now = await listed(who["editor"] ?? null);
          const currentHash = String(now[0]?.["currentHash"]);
          const stale = await accept(who["editor"] ?? null);
          expect(stale.status).toBe(409);
          expect(JSON.stringify(stale.body)).not.toContain(currentHash);
          const silent = await accept(who["editor"] ?? null, {});
          expect(silent.status).toBe(400);
          expect(await stored()).toMatchObject({ summary: "By a person" });
          const seen = await accept(who["editor"] ?? null, {
            seenHash: currentHash,
          });
          expect(seen.status).toBe(200);
          expect(await stored()).toMatchObject({ summary: "From AI" });
        },
        SLOW
      );

      it(
        "is refused, and the suggestion still waits, where they may no longer change the field, or a hook would publish the draft",
        async () => {
          const { accept } = await waiting("slogan");
          lockedFor = "editor";
          expect((await accept(who["editor"] ?? null)).status).toBe(404);
          lockedFor = undefined;
          hookPublishes = true;
          expect((await accept(who["editor"] ?? null)).status).toBe(409);
          expect((await stored())["slogan"] ?? null).toBeNull();
          expect((await kept()).map(row => row.state)).toEqual(["waiting"]);
          expect(await results()).toEqual(["waiting"]);
        },
        SLOW
      );

      it(
        "is live at once on a live entry that keeps no drafts, once it says they were told so, and never for an API key",
        async () => {
          await edit({ status: "published" });
          const { id, seenHash, accept } = await waiting();
          const [shown] = await listed(who["editor"] ?? null);
          expect(shown).toMatchObject({ id, goesLive: true });

          const unsaid = await accept(who["editor"] ?? null);
          expect(unsaid.status).toBe(409);
          const said = { seenHash, goesLive: true };
          const byKey = await accept(who["editorKey"] ?? null, said);
          expect(byKey.status).toBe(403);
          expect(await stored()).toMatchObject({ summary: "Before" });
          expect(await results()).toEqual(["waiting"]);

          const accepted = await accept(who["editor"] ?? null, said);
          expect(accepted.status).toBe(200);
          expect(accepted.body).toMatchObject({ item: { id, live: true } });
          expect(await stored()).toMatchObject({
            summary: "From AI",
            status: "published",
          });
          expect(await results()).toEqual(["kept"]);
        },
        SLOW
      );

      it(
        "is kept thirteen months as the record of it, then goes",
        async () => {
          const { accept } = await waiting();
          await accept(who["editor"] ?? null);
          const pass = (days: number) => {
            const now = new Date(Date.now() + days * DAY_MS);
            return suggestionsPass(db(), now, new Date(now.getTime() + 60_000));
          };
          await pass(ACCEPTED_KEEP_DAYS - 1);
          expect(await kept()).toHaveLength(1);
          await pass(ACCEPTED_KEEP_DAYS + 1);
          expect(await kept()).toEqual([]);
          expect(await results()).toEqual(["kept"]);
        },
        SLOW
      );
    });

    it(
      "is taken away once it has waited its days, with its run discarded, and not before",
      async () => {
        await run();
        const pass = (days: number) => {
          const now = new Date(Date.now() + days * DAY_MS);
          return suggestionsPass(db(), now, new Date(now.getTime() + 60_000));
        };
        await pass(SUGGESTION_KEEP_DAYS - 1);
        expect(await kept()).toHaveLength(1);
        expect(await pass(SUGGESTION_KEEP_DAYS + 1)).toBe("done");
        expect(await kept()).toEqual([]);
        expect(await results()).toEqual(["discarded"]);
      },
      SLOW
    );

    it(
      "goes with its entry once that is deleted for good, however new, and waits while it is in the trash",
      async () => {
        await run();
        const pass = () => {
          const now = new Date();
          return suggestionsPass(db(), now, new Date(now.getTime() + 60_000));
        };
        await site.nextly.delete({
          collection: "posts",
          id: post,
          overrideAccess: true,
        });
        expect(await pass()).toBe("done");
        expect(await kept()).toHaveLength(1);
        await site.nextly.trash.empty({ overrideAccess: true });
        expect(await pass()).toBe("done");
        expect(await kept()).toEqual([]);
        expect(await results()).toEqual(["discarded"]);
      },
      SLOW
    );

    it(
      "is looked at by a pass that goes on where the one before ran out of time",
      async () => {
        await run();
        await run("suggest", {}, "title");
        await run("suggest", {}, "notes");
        const looked = (await kept()).map(({ id }) => id).sort();
        await site.nextly.delete({
          collection: "posts",
          id: post,
          overrideAccess: true,
        });
        await site.nextly.trash.empty({ overrideAccess: true });
        const now = new Date();
        let from: string | null = null;
        for (const id of looked) {
          const pass = await suggestionsPass(db(), now, now, from, 1);
          expect(pass).toEqual({ after: id });
          from = id;
        }
        expect(await suggestionsPass(db(), now, now, from, 1)).toBe("done");
        expect(await kept()).toEqual([]);
      },
      SLOW
    );
  }
);

/** An answer without what names the one request it was given to. */
function sayingNoId({ status, body }: { status: number; body: Doc }) {
  const { requestId: _id, ...error } = (body["error"] ?? {}) as Doc;
  return { status, error };
}
