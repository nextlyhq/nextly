/**
 * A booted plugin's own run kinds, against a REAL database, on every dialect
 * the integration run configures (CI covers SQLite, PostgreSQL and MySQL).
 *
 * The plugin starts, reads and steers its runs through the `ctx.services.runs`
 * it was handed, and drives their passes with `driveNow`, as a site with no
 * scheduler would. What each case holds:
 *
 * - a kind that runs as its starter runs every step as them, and stops, with
 *   no work done for the next step, once they no longer stand: the person
 *   deactivated or deleted, the API key they started it on revoked, or the
 *   permission the kind needs taken from them or from the key alone;
 * - such a run begins only for a caller authentication made, and what its
 *   steps call is held to the key it was started on;
 * - a step that pauses leaves the run paused with its reason as the stage,
 *   no pass driven, until it is resumed; a step that puts the run off leaves
 *   no pass due until then, and a cancel stops it at once;
 * - runs of another plugin's kind, or of core's, read as not there.
 *
 * What separates a correct path from a plausible broken one: a caller kept
 * from the start rather than judged again at each step (the step after a
 * deactivation still runs), a key judged on its creator's authority, a
 * standing check made after the step's work rather than before, a paused run
 * a pass still moves, a put-off pass run early, and another's run answered
 * or steered.
 */
import { afterEach, describe, expect, it } from "vitest";

import { readCaller } from "../../../api/authenticated-read";
import { runWithAccessMemo } from "../../../auth/access/request-memo";
import { defineCollection, text } from "../../../config";
import { AGENT_KEY_AGENT } from "../../../domains/agent-access/caller/agent-key";
import { forgetAILock, recordAILock } from "../../../domains/ai/ai-switch";
import { AI_ACCESS_META_KEY } from "../../../domains/command-door/ai-access-level";
import type { DataRuns } from "../../../domains/data/runs/data-runs";
import { RUN_STARTER_NO_LONGER_STANDS } from "../../../domains/data/runs/starter-fell";
import {
  defineRunKind,
  type RunAsCaller,
} from "../../../domains/data/runs/run-kinds";
import { JOBS_TABLE } from "../../../domains/jobs/jobs-table";
import {
  giveRole,
  person,
  role,
} from "../../../domains/workflows/__tests__/helpers/step-harness";
import { NextlyError } from "../../../errors/nextly-error";
import {
  currentRequest,
  runWithRequestScope,
} from "../../../hooks/request-scope";
import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import { definePlugin, type PluginContext } from "../../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../test-nextly";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** Each step a kind took: its run, who it acted as, and the request it ran in. */
interface Taken {
  run: string;
  as: RunAsCaller | undefined;
  input: unknown;
  request?: Request;
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * The plugin under test, with five kinds, and another plugin with one. Each
 * step of `test-runs.count` ends its pass (it puts the next one off until
 * now), so one `driveNow` takes one step.
 */
function plugins(taken: Taken[]) {
  const contexts: { own?: PluginContext; other?: PluginContext } = {};
  const own = definePlugin({
    name: "@test/runs",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      runKinds: [
        defineRunKind<{ total: number }, { i: number }>({
          kind: "test-runs.count",
          runAs: { permissions: ["read-posts"] },
          start: async () => ({
            position: { i: 0 },
            stage: "counting",
            counts: {},
          }),
          step: async context => {
            taken.push({
              run: context.runId,
              as: context.runAs,
              input: context.input,
            });
            const i = context.position.i + 1;
            return {
              position: { i },
              stage: "counting",
              counts: { items: { done: i, total: context.input.total } },
              ...(i === context.input.total
                ? { finished: { result: { counted: i } } }
                : { retryAt: context.now }),
            };
          },
        }),
        // Its step reads as its starter, naming only the person.
        defineRunKind<Record<string, never>, { i: number }>({
          kind: "test-runs.reading",
          runAs: { permissions: ["read-posts"], withoutClaims: true },
          start: async () => ({
            position: { i: 0 },
            stage: "reading",
            counts: {},
          }),
          step: async ({ runAs }) => {
            const found = await contexts.own?.services.collections
              .count("secrets", {}, { as: "user", user: runAs?.user as never })
              .then(String, (error: unknown) =>
                NextlyError.is(error) ? error.code : "?"
              );
            return {
              position: { i: 1 },
              stage: "done",
              counts: {},
              finished: { result: { found: found ?? "?" } },
            };
          },
        }),
        // Its step writes as its starter, naming only the person.
        defineRunKind<Record<string, never>, { i: number }>({
          kind: "test-runs.writing",
          runAs: { permissions: ["create-posts"] },
          start: async () => ({
            position: { i: 0 },
            stage: "writing",
            counts: {},
          }),
          step: async ({ runAs }) => {
            const made = await contexts.own?.services.collections.createEntry(
              "posts",
              { title: "written by a step" },
              { as: "user", user: runAs?.user as never }
            );
            return {
              position: { i: 1 },
              stage: "done",
              counts: {},
              finished: {
                result: { id: String((made?.item as { id: string }).id) },
              },
            };
          },
        }),
        defineRunKind<Record<string, never>, { i: number }>({
          kind: "test-runs.pausing",
          start: async () => ({
            position: { i: 0 },
            stage: "waiting",
            counts: {},
          }),
          step: async context => {
            taken.push({
              run: context.runId,
              as: context.runAs,
              input: context.input,
              request: currentRequest(),
            });
            const i = context.position.i + 1;
            return i === 1
              ? {
                  position: { i },
                  stage: "working",
                  counts: {},
                  pause: {
                    reason: {
                      code: "waiting_on_test",
                      text: "Waiting for the test to let it go.",
                    },
                  },
                }
              : {
                  position: { i },
                  stage: "done",
                  counts: {},
                  finished: { result: { steps: i } },
                };
          },
        }),
        defineRunKind<Record<string, never>, { i: number }>({
          kind: "test-runs.later",
          start: async () => ({
            position: { i: 0 },
            stage: "waiting",
            counts: {},
          }),
          step: async context => {
            taken.push({
              run: context.runId,
              as: context.runAs,
              input: context.input,
            });
            return {
              position: { i: context.position.i + 1 },
              stage: "waiting an hour",
              counts: {},
              retryAt: new Date(context.now.getTime() + HOUR_MS),
            };
          },
        }),
      ],
    },
    init(ctx) {
      contexts.own = ctx;
    },
  });
  const other = definePlugin({
    name: "@test/other",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      runKinds: [
        defineRunKind({
          kind: "test-other.sync",
          start: async () => ({ position: {}, stage: "s", counts: {} }),
          step: async () => ({
            position: {},
            stage: "s",
            counts: {},
            finished: { result: {} },
          }),
        }),
      ],
    },
    init(ctx) {
      contexts.other = ctx;
    },
  });
  return { list: [own, other], contexts };
}

interface Direct {
  users: {
    create(a: {
      email: string;
      password: string;
      data: Record<string, unknown>;
    }): Promise<{ item: { id: string } }>;
    update(a: { id: string; data: Record<string, unknown> }): Promise<unknown>;
    delete(a: { id: string }): Promise<unknown>;
  };
  roles: {
    setPermissions(a: {
      roleId: string;
      permissionIds: string[];
    }): Promise<unknown>;
  };
}

/** A site with the plugins, two collections, and Ed, who may read both. */
async function install(dialect: string) {
  const taken: Taken[] = [];
  const { list, contexts } = plugins(taken);
  current = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect: dialect as never }),
    collections: [
      defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
      defineCollection({ slug: "secrets", fields: [text({ name: "title" })] }),
    ],
    plugins: list,
  });
  const t = current;
  const direct = t.nextly as unknown as Direct;
  // The install's first account holds super-admin; Ed is another.
  await direct.users.create({
    email: "root@example.com",
    password: "Str0ng-P@ssw0rd!",
    data: { name: "Root", isActive: true },
  });
  await person(t, "ed", [
    ["read", "posts"],
    ["read", "secrets"],
  ]);
  const { own, other } = contexts;
  if (own === undefined || other === undefined) {
    throw new Error("the plugins were not set up");
  }
  return {
    t,
    direct,
    taken,
    runs: own.services.runs,
    otherRuns: other.services.runs,
    record: t.getService("dataRuns") as unknown as DataRuns,
  };
}

/** A signed-in person as a route hands them on. */
const signedIn = (userId: string): Promise<ReadCaller> =>
  readCaller({
    userId,
    authMethod: "session",
    sessionEpoch: 0,
    permissions: [],
    roles: [],
  });

/** An API key Ed makes on a role of its own, and the caller a route hands on for it. */
async function edsKey(
  t: TestNextly,
  {
    may = [["read", "posts"]],
    forAgent = false,
  }: { may?: readonly [string, string][]; forAgent?: boolean } = {}
): Promise<{ id: string; as: ReadCaller }> {
  const keys = t.getService("apiKeyService");
  const roleId = await role(t, `ed-key-role-${String(forAgent)}`, may);
  const made = await keys.createApiKey("ed", {
    name: "ed's run key",
    tokenType: "role-based",
    roleId,
    expiresIn: "30d",
    ...(forAgent ? { forAgent } : {}),
  });
  const id = String(made.meta.id);
  const standing = await keys.keyStandingById(id);
  if (standing.verdict !== "active") throw new Error("the key does not stand");
  return {
    id,
    as: await readCaller({
      userId: "ed",
      authMethod: "api-key",
      apiKeyId: id,
      permissions: standing.grants.map(({ slug }) => slug),
      grants: [...standing.grants],
      roles: [...standing.roles],
    }),
  };
}

/** Takes every permission from the role `slug`, as an admin's save of it would. */
async function emptyRole(
  site: { t: TestNextly; direct: Direct },
  slug: string
): Promise<void> {
  const roles = await site.t.nextly.roles.find({ limit: 100 });
  const found = (roles.items as Array<{ id: string; slug: string }>).find(
    each => each.slug === slug
  );
  if (found === undefined) throw new Error(`no role "${slug}"`);
  await site.direct.roles.setPermissions({
    roleId: found.id,
    permissionIds: [],
  });
}

async function codeOf(work: Promise<unknown>): Promise<unknown> {
  const error = await work.then(
    () => undefined,
    (e: unknown) => e
  );
  return NextlyError.is(error) ? error.code : error;
}

describe.each(getConfiguredTestDialects())(
  "a plugin's own run kinds (%s)",
  dialect => {
    describe("a kind that runs as its starter", () => {
      it("runs each step as the person who started it, and stops before the next step once they are deactivated", async () => {
        const site = await install(dialect);
        const run = await site.runs.start({
          kind: "test-runs.count",
          input: { total: 5 },
          as: await signedIn("ed"),
        });
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
        expect(site.taken).toHaveLength(1);
        expect(site.taken[0]?.as?.user.id).toBe("ed");
        expect(site.taken[0]?.as?.authenticatedScope).toBeUndefined();

        await site.direct.users.update({
          id: "ed",
          data: { isActive: false },
        });
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });

        // No work for the step after: it failed before it began.
        expect(site.taken).toHaveLength(1);
        const after = await site.runs.get(run.id);
        expect(after).toMatchObject({ state: "failed", position: { i: 1 } });
        expect(after?.error?.startsWith(RUN_STARTER_NO_LONGER_STANDS)).toBe(
          true
        );
      });

      it("runs each step on the API key it was started on, and stops before the next step once the key is revoked", async () => {
        const site = await install(dialect);
        const key = await edsKey(site.t);
        const run = await site.runs.start({
          kind: "test-runs.count",
          input: { total: 5 },
          as: key.as,
        });
        // The run keeps the key's id apart; the plugin sees its own input.
        expect(run.input).toEqual({ total: 5 });
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
        expect(site.taken).toHaveLength(1);
        const first = site.taken[0]?.as;
        expect(first?.apiKeyId).toBe(key.id);
        expect(first?.authenticatedScope?.permissions).toContain("read-posts");

        await site.t.getService("apiKeyService").revokeApiKey(key.id, "ed");
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });

        expect(site.taken).toHaveLength(1);
        const after = await site.runs.get(run.id);
        expect(after?.state).toBe("failed");
        expect(after?.error?.startsWith(RUN_STARTER_NO_LONGER_STANDS)).toBe(
          true
        );
      });

      it("stops before the next step once the permission the kind needs is taken away", async () => {
        const site = await install(dialect);
        const run = await site.runs.start({
          kind: "test-runs.count",
          input: { total: 5 },
          as: await signedIn("ed"),
        });
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
        expect(site.taken).toHaveLength(1);

        // Ed's own role, made by the harness, loses its one permission.
        await emptyRole(site, "holds-ed");
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });

        expect(site.taken).toHaveLength(1);
        const after = await site.runs.get(run.id);
        expect(after?.state).toBe("failed");
        expect(after?.error?.startsWith(RUN_STARTER_NO_LONGER_STANDS)).toBe(
          true
        );
      });

      it("stops before the next step once the key it was started on loses the permission, though its person holds it", async () => {
        const site = await install(dialect);
        const run = await site.runs.start({
          kind: "test-runs.count",
          input: { total: 5 },
          as: (await edsKey(site.t)).as,
        });
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
        expect(site.taken).toHaveLength(1);

        // The key's own role; Ed's still reads the posts.
        await emptyRole(site, "ed-key-role-false");
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });

        expect(site.taken).toHaveLength(1);
        const after = await site.runs.get(run.id);
        expect(after?.state).toBe("failed");
        expect(after?.error?.startsWith(RUN_STARTER_NO_LONGER_STANDS)).toBe(
          true
        );
      });

      it("stops before the next step once the person is deleted, and stays stopped when it is resumed", async () => {
        const site = await install(dialect);
        const run = await site.runs.start({
          kind: "test-runs.count",
          input: { total: 5 },
          as: await signedIn("ed"),
        });
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
        expect(site.taken).toHaveLength(1);

        await site.direct.users.delete({ id: "ed" });
        for (const again of [false, true]) {
          if (again) await site.runs.resume(run.id);
          expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
          expect(site.taken).toHaveLength(1);
          const after = await site.runs.get(run.id);
          expect(after?.state).toBe("failed");
          expect(after?.error?.startsWith(RUN_STARTER_NO_LONGER_STANDS)).toBe(
            true
          );
        }
      });

      it("goes on to the end while the starter stands (control)", async () => {
        const site = await install(dialect);
        const run = await site.runs.start({
          kind: "test-runs.count",
          input: { total: 3 },
          as: await signedIn("ed"),
        });
        for (let pass = 0; pass < 3; pass += 1) {
          expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
        }
        expect(site.taken).toHaveLength(3);
        expect(await site.runs.get(run.id)).toMatchObject({
          state: "done",
          result: { counted: 3 },
        });
      });

      it("is not started without a starter, nor by one who lacks what it needs, and records nothing then", async () => {
        const site = await install(dialect);
        expect(
          await codeOf(
            site.runs.start({ kind: "test-runs.count", input: { total: 1 } })
          )
        ).toBe("INVALID_INPUT");
        await person(site.t, "carol", []);
        expect(
          await codeOf(
            site.runs.start({
              kind: "test-runs.count",
              input: { total: 1 },
              as: await signedIn("carol"),
            })
          )
        ).toBe("FORBIDDEN");
        expect(await site.runs.list()).toEqual([]);
      });

      it("holds what a step calls to the key it was started on, also where the call names only the person", async () => {
        const site = await install(dialect);
        const key = await edsKey(site.t);
        const found = async (as: ReadCaller) => {
          const { id } = await site.runs.start({
            kind: "test-runs.reading",
            input: {},
            as,
          });
          await site.runs.driveNow(id);
          return (await site.runs.get(id))?.result;
        };
        // Ed may read them, and his key may not.
        expect(await found(await signedIn("ed"))).toEqual({ found: "0" });
        expect(await found(key.as)).toEqual({ found: "FORBIDDEN" });
      });

      it("runs a pass driven from a request outside it, and judges the starter as they stand by then", async () => {
        const site = await install(dialect);
        const own = await site.runs.start({
          kind: "test-runs.count",
          input: { total: 5 },
          as: await signedIn("ed"),
        });
        const nobodys = await site.runs.start({
          kind: "test-runs.pausing",
          input: {},
        });
        const request = new Request("https://site.example/admin/api/progress");
        // As a route serves a request: with the request in force, and what it
        // looked up about its callers kept for the rest of it.
        await runWithRequestScope(request, () =>
          runWithAccessMemo(async () => {
            expect(currentRequest()).toBe(request);
            await site.runs.driveNow(nobodys.id);
            await site.runs.driveNow(own.id);
            expect(site.taken).toHaveLength(2);
            expect(site.taken[0]).toMatchObject({
              run: nobodys.id,
              request: undefined,
            });

            await emptyRole(site, "holds-ed");
            await site.runs.driveNow(own.id);
          })
        );
        expect(site.taken).toHaveLength(2);
        expect((await site.runs.get(own.id))?.state).toBe("failed");
      });

      it("records what a step writes under the person, or the key it was started on, with the agent behind an agent's key", async () => {
        const site = await install(dialect);
        // An agent's key stands only while AI access is on.
        recordAILock({ environment: {} });
        try {
          await site.t.getService("metaService").upsert(AI_ACCESS_META_KEY, {
            changeId: "a-run-of-an-agents-key",
            level: "full",
            changedAt: new Date().toISOString(),
            changedBy: null,
            via: "settings",
          });
          await giveRole(
            site.t,
            "ed",
            await role(site.t, "ed-writes", [["create", "posts"]])
          );
          const may: [string, string][] = [
            ["read", "posts"],
            ["create", "posts"],
          ];
          const key = await edsKey(site.t, { may });
          const agents = await edsKey(site.t, { may, forAgent: true });

          const writtenBy = async (as: ReadCaller) => {
            const { id } = await site.runs.start({
              kind: "test-runs.writing",
              input: {},
              as,
            });
            await site.runs.driveNow(id);
            const run = await site.runs.get(id);
            expect(run?.error ?? null).toBeNull();
            const entry = (run?.result as { id: string }).id;
            const [row] = await site.t.adapter.select<Record<string, unknown>>(
              "dc_posts",
              { where: { and: [{ column: "id", op: "=", value: entry }] } }
            );
            const [event] = await site.t.adapter.select<
              Record<string, unknown>
            >("nextly_content_events", {
              where: {
                and: [{ column: "subjectId", op: "=", value: entry }],
              },
            });
            return {
              row: [row?._changed_by_kind, row?._changed_by_id],
              event: [event?.actorKind, event?.actorId],
              agent: event?.actorAgentName ?? null,
            };
          };

          expect(await writtenBy(await signedIn("ed"))).toEqual({
            row: ["person", "ed"],
            event: ["person", "ed"],
            agent: null,
          });
          expect(await writtenBy(key.as)).toEqual({
            row: ["apiKey", key.id],
            event: ["apiKey", key.id],
            agent: null,
          });
          expect(await writtenBy(agents.as)).toEqual({
            row: ["apiKey", agents.id],
            event: ["apiKey", agents.id],
            agent: AGENT_KEY_AGENT.name,
          });
        } finally {
          forgetAILock();
        }
      });

      it("is not started for a person who isn't signed in to ask for it, however well they are known", async () => {
        const site = await install(dialect);
        const key = await edsKey(site.t);
        for (const as of [
          { user: { id: "ed" } },
          { ...(await signedIn("ed")) },
          { user: key.as.user },
        ]) {
          expect(
            await codeOf(
              site.runs.start({
                kind: "test-runs.count",
                input: { total: 1 },
                as,
              })
            )
          ).toBe("INVALID_INPUT");
        }
        expect(await site.runs.list()).toEqual([]);
      });

      it("is not started by somebody whose sign-in carries claims, unless the kind takes them without", async () => {
        const site = await install(dialect);
        const claimed = () =>
          readCaller({
            userId: "ed",
            authMethod: "session",
            sessionEpoch: 0,
            permissions: [],
            roles: [],
            claims: { tenant: "acme" },
          });
        // Taken off the caller afterwards, the claims were carried all the same.
        const replaced = await claimed();
        replaced.user = { id: replaced.user.id };
        const deleted = await claimed();
        delete deleted.user.tenant;
        for (const as of [await claimed(), replaced, deleted]) {
          expect(
            await codeOf(
              site.runs.start({
                kind: "test-runs.count",
                input: { total: 1 },
                as,
              })
            )
          ).toBe("INVALID_INPUT");
        }
        expect(await site.runs.list()).toEqual([]);

        const taken = await site.runs.start({
          kind: "test-runs.reading",
          input: {},
          as: await claimed(),
        });
        await site.runs.driveNow(taken.id);
        expect((await site.runs.get(taken.id))?.state).toBe("done");
      });

      it("keeps what a run was started with apart from its input, by id or epoch and never a token, and shows the plugin none of it", async () => {
        const site = await install(dialect);
        const key = await edsKey(site.t);
        const keptOf = async (kind: string, as: ReadCaller) => {
          const run = await site.runs.start({
            kind,
            input: kind === "test-runs.count" ? { total: 1 } : {},
            as,
          });
          expect(run).not.toHaveProperty("startedWith");
          const stored = await site.record.get(run.id);
          expect(stored?.startedBy).toBe("ed");
          expect(stored?.input).toEqual(run.input);
          return stored?.startedWith;
        };
        expect(await keptOf("test-runs.count", key.as)).toEqual({
          credential: { kind: "api-key", id: key.id },
          needs: [],
          actsAs: true,
        });
        expect(await keptOf("test-runs.count", await signedIn("ed"))).toEqual({
          credential: { kind: "session", sessionEpoch: 0 },
          needs: [],
          actsAs: true,
        });
        // A kind that runs as nobody is held to its starter all the same.
        expect(await keptOf("test-runs.pausing", key.as)).toEqual({
          credential: { kind: "api-key", id: key.id },
          needs: [],
          actsAs: false,
        });
      });
    });

    describe("a kind that runs as nobody, started by somebody", () => {
      it("stops at its next pass once the key it was started on is revoked, and goes on while it stands (control)", async () => {
        const site = await install(dialect);
        const key = await edsKey(site.t);
        for (const revoked of [false, true]) {
          site.taken.length = 0;
          const run = await site.runs.start({
            kind: "test-runs.pausing",
            input: {},
            as: key.as,
          });
          expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
          expect((await site.runs.get(run.id))?.state).toBe("paused");
          if (revoked) {
            await site.t.getService("apiKeyService").revokeApiKey(key.id, "ed");
          }
          await site.runs.resume(run.id);
          expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
          const after = await site.runs.get(run.id);
          expect(after?.state).toBe(revoked ? "failed" : "done");
          expect(site.taken).toHaveLength(revoked ? 1 : 2);
        }
      });
    });

    describe("a start known by what it was asked with", () => {
      it("makes one run, however many ask at the same instant, and answers it again once it is over", async () => {
        const site = await install(dialect);
        const as = await signedIn("ed");
        const start = (once: string) =>
          site.runs.start({
            kind: "test-runs.count",
            input: { total: 1 },
            as,
            once,
          });
        const asked = await Promise.all(
          ["a", "a", "a", "a"].map(once => start(once))
        );
        expect(new Set(asked.map(run => run.id)).size).toBe(1);
        expect(await site.runs.list()).toHaveLength(1);
        // One pass was queued with it: none of the others left its own.
        const passes = await site.t.adapter.select<{ input: unknown }>(
          JOBS_TABLE,
          {}
        );
        const id = asked[0]?.id ?? "";
        expect(
          passes.filter(pass => JSON.stringify(pass.input).includes(id))
        ).toHaveLength(1);

        expect(await site.runs.driveNow(id)).toEqual({ ran: true });
        expect(await start("a")).toMatchObject({ id, state: "done" });
        expect(site.taken).toHaveLength(1);
        expect((await start("b")).id).not.toBe(id);
      });

      it("answers the one run on another credential too, held to the first alone, and never started again once that is gone", async () => {
        const site = await install(dialect);
        const key = await edsKey(site.t);
        const start = (as: ReadCaller, once = "a") =>
          site.runs.start({
            kind: "test-runs.count",
            input: { total: 5 },
            as,
            once,
          });
        const { id } = await start(key.as);
        expect(await site.runs.driveNow(id)).toEqual({ ran: true });

        // Ed himself, signed in: his start finds the run, and takes nothing over.
        const signed = await signedIn("ed");
        expect((await start(signed)).id).toBe(id);
        expect((await site.record.get(id))?.startedWith).toMatchObject({
          credential: { kind: "api-key", id: key.id },
        });

        // The key gone, the run stops, though Ed stands and asked for it too.
        await site.t.getService("apiKeyService").revokeApiKey(key.id, "ed");
        expect(await site.runs.driveNow(id)).toEqual({ ran: true });
        expect(site.taken).toHaveLength(1);
        expect(await start(signed)).toMatchObject({ id, state: "failed" });
        expect(await site.runs.list()).toHaveLength(1);

        // Another word starts it anew, held to his own session.
        const anew = await start(signed, "b");
        expect(anew.id).not.toBe(id);
        expect(await site.runs.driveNow(anew.id)).toEqual({ ran: true });
        expect(site.taken).toHaveLength(2);
      });

      it("is held to the one that made it where two credentials ask at the same instant", async () => {
        const site = await install(dialect);
        const key = await edsKey(site.t);
        const callers = [key.as, await signedIn("ed")];
        const asked = await Promise.all(
          callers.map(as =>
            site.runs.start({
              kind: "test-runs.count",
              // Which start's input was kept tells which start made the run.
              input: { total: as === key.as ? 2 : 3 },
              as,
              once: "a",
            })
          )
        );
        expect(new Set(asked.map(run => run.id)).size).toBe(1);
        const kept = await site.record.get(asked[0]?.id ?? "");
        expect(kept?.startedWith).toMatchObject({
          credential:
            kept?.input?.total === 2
              ? { kind: "api-key", id: key.id }
              : { kind: "session", sessionEpoch: 0 },
        });
      });

      it("is one person's: the same word from another starts a run of theirs", async () => {
        const site = await install(dialect);
        await person(site.t, "flo", [["read", "posts"]]);
        const start = async (who: string) =>
          site.runs.start({
            kind: "test-runs.count",
            input: { total: 1 },
            as: await signedIn(who),
            once: "a",
          });
        const [eds, flos] = [await start("ed"), await start("flo")];
        expect(flos.id).not.toBe(eds.id);
        expect(flos.startedBy).toBe("flo");
      });
    });

    describe("a step that pauses or puts off its run", () => {
      it("pauses the run with its reason, moves it by no pass, and goes on once resumed", async () => {
        const site = await install(dialect);
        const run = await site.runs.start({
          kind: "test-runs.pausing",
          input: {},
        });
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
        expect(await site.runs.get(run.id)).toMatchObject({
          state: "paused",
          stage: "waiting_on_test: Waiting for the test to let it go.",
          position: { i: 1 },
        });
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: false });
        expect(site.taken).toHaveLength(1);

        // Asked for the run as it stood before it paused, it isn't resumed.
        expect(await codeOf(site.runs.resume(run.id, { step: run.step }))).toBe(
          "CONFLICT"
        );
        const paused = await site.runs.get(run.id);
        expect(paused?.state).toBe("paused");

        const { state } = await site.runs.resume(run.id, {
          step: paused?.step,
        });
        expect(state).toBe("queued");
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
        expect(await site.runs.get(run.id)).toMatchObject({
          state: "done",
          result: { steps: 2 },
        });
        expect(site.taken).toHaveLength(2);
      });

      it("leaves no pass due until the time a step put it off to, its runner not taken for stopped, and stops it at once on a cancel", async () => {
        const site = await install(dialect);
        const run = await site.runs.start({
          kind: "test-runs.later",
          input: {},
        });
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: true });
        expect(site.taken).toHaveLength(1);

        const waiting = await site.record.get(run.id);
        expect(waiting).toMatchObject({
          state: "running",
          runnerStopped: false,
          cancelsAtOnce: true,
        });
        // Its next pass is queued for an hour from now.
        const [pass] = await site.t.adapter.select<{ runAt: Date | string }>(
          JOBS_TABLE,
          {
            where: {
              and: [{ column: "id", op: "=", value: waiting?.runnerId ?? "" }],
            },
          }
        );
        expect(new Date(pass?.runAt ?? 0).getTime()).toBeGreaterThan(
          Date.now() + HOUR_MS - 5 * 60_000
        );
        // Not run early.
        expect(await site.runs.driveNow(run.id)).toEqual({ ran: false });
        expect(site.taken).toHaveLength(1);

        expect((await site.runs.cancel(run.id)).state).toBe("cancelled");
      });
    });

    describe("whose runs a plugin sees", () => {
      it("reads another plugin's run and core's as not there, and steers neither", async () => {
        const site = await install(dialect);
        const theirs = await site.otherRuns.start({
          kind: "test-other.sync",
          input: {},
        });
        const cores = await site.record.start({
          kind: "approvals.run",
          input: { requestId: "r1" },
          waitForApproval: true,
        });
        const mine = await site.runs.start({
          kind: "test-runs.pausing",
          input: {},
        });

        for (const id of [theirs.id, cores.id]) {
          expect(await site.runs.get(id)).toBeNull();
          expect(await codeOf(site.runs.cancel(id))).toBe("NOT_FOUND");
          expect(await codeOf(site.runs.resume(id))).toBe("NOT_FOUND");
          expect(await codeOf(site.runs.driveNow(id))).toBe("NOT_FOUND");
        }
        expect((await site.runs.list()).map(run => run.id)).toEqual([mine.id]);
        expect(
          await codeOf(site.runs.start({ kind: "test-other.sync", input: {} }))
        ).toBe("FORBIDDEN");
        // Untouched by any of it.
        expect(
          (await site.record.get(theirs.id))?.cancelRequestedAt
        ).toBeNull();
        expect((await site.record.get(cores.id))?.state).toBe(
          "waiting_for_approval"
        );
        // And the other plugin sees its own.
        expect((await site.otherRuns.get(theirs.id))?.id).toBe(theirs.id);
      });
    });
  }
);
