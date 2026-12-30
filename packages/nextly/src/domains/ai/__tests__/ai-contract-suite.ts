/**
 * The AI contract on a booted site, one dialect per file: core seeds no AI
 * permission, a site with no AI package reports "not configured", the
 * `NEXTLY_AI=off` lock holds for the whole boot, and `nextly.ai` judges a
 * person with the permissions the AI package declares.
 *
 * Each dialect runs in a file of its own (`ai-contract.<dialect>
 * .integration.test.ts`) so a run on one server never reads another's rows.
 * The provider is a stub plugin answering the "ai" capability, declaring its
 * own three permissions as the real package will; the tasks are recorded
 * through core's task-list seam, which the task registry fills later.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { apiKeyScopeFrom } from "../../../auth/authenticated-scope";
import { requireAuthentication } from "../../../auth/middleware/index";
import type { CollectionConfig } from "../../../collections/config/define-collection";
import { NextlyError } from "../../../errors/nextly-error";
import { capabilityProvider } from "../../../plugins/capabilities";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";
import {
  AI_LOCK_VARIABLE,
  type AIProvider,
  type AIProviderRunRequest,
  type AIRunStartedBy,
  type AITaskRef,
} from "../ai-contract";
import { recordAITasks } from "../ai-task-list";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

/** The permissions the stub provider declares, as the AI package will. */
const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
} as const;

const DECLARED_SLUGS = Object.values(DECLARED).map(
  p => `${p.action}-${p.resource}`
);

/** Writes its result onto the target, so running it needs `update` there. */
const ALT_TEXT: AITaskRef = {
  owner: "@test/ai",
  name: "alt-text",
  role: "vision",
  writesToTarget: true,
};

const POSTS: CollectionConfig = {
  slug: "posts",
  fields: [{ name: "title", type: "text" }],
  grants: { presets: ["admin", "editor", "author", "viewer"] },
};

/**
 * A stub provider whose settings are an object the test can read back.
 * `declared` is what its service names; the plugin contributes the stub's
 * own three permissions either way.
 */
function stubAI(declared: AIProvider["permissions"] = DECLARED) {
  const settings = { roles: { vision: true, writer: true } };
  const asked: AIProviderRunRequest[] = [];
  const provider: AIProvider = {
    permissions: declared,
    status: () => ({ roles: { ...settings.roles } }),
    run: async request => {
      asked.push(request);
      return {
        output: { alt: "A red bicycle" },
        usage: {
          model: "stub",
          tokensIn: 1,
          tokensOut: 1,
          estimatedCostMicroUsd: 1,
        },
      };
    },
    stream: () => Promise.reject(new Error("not used here")),
    embed: () => Promise.reject(new Error("not used here")),
  };
  const plugin = definePlugin({
    name: "@test/ai",
    version: "1.0.0",
    nextly: ">=0.0.0",
    provides: ["ai"],
    contributes: {
      services: { ai: () => provider },
      // Registered by the package, as the AI package registers its own.
      permissions: Object.values(DECLARED).map(p => ({ ...p })),
    },
  });
  return { settings, asked, plugin };
}

/** Each booted site's first account, its super admin. */
const owners = new WeakMap<TestNextly, string>();

function ownerOf(t: TestNextly): string {
  const owner = owners.get(t);
  if (owner === undefined) throw new Error("site booted without an owner");
  return owner;
}

async function boot(
  dialect: TestDialect,
  plugins: ReturnType<typeof stubAI>["plugin"][] = []
): Promise<TestNextly> {
  const t = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    collections: [POSTS],
    // The boot's own seeding: permissions, then the preset roles over them.
    seedPublic: true,
    plugins,
  });
  // The site's first account becomes its super admin, as on a real site, so
  // the people each case makes after it hold only the roles they are given.
  try {
    const made = await t.nextly.users.create({
      email: "owner@ai.test",
      password: "Password123!",
      data: { name: "owner", isActive: true },
    });
    owners.set(t, String((made.item as { id: string | number }).id));
  } catch (error) {
    await t.destroy();
    throw error;
  }
  return t;
}

/** The permission rows spelled like the AI package's, as stored. */
async function storedAIPermissions(t: TestNextly): Promise<string[]> {
  const all = (await t.nextly.permissions.find({ limit: 500 })).items;
  return all
    .map(p => String(p.slug))
    .filter(slug => DECLARED_SLUGS.includes(slug))
    .sort();
}

/** Permission ids by slug, for the roles a test makes. */
async function permissionIds(t: TestNextly, slugs: readonly string[]) {
  const all = (await t.nextly.permissions.find({ limit: 500 })).items;
  return slugs.map(slug => {
    const found = all.find(p => p.slug === slug);
    if (found === undefined) throw new Error(`no permission ${slug}`);
    return String(found.id);
  });
}

/** A person holding a new role made of exactly these permissions. */
async function personWith(
  t: TestNextly,
  name: string,
  slugs: readonly string[]
) {
  const services = new ServiceContainer(t.adapter);
  const role = await t.nextly.roles.create({
    data: { name, slug: name, permissionIds: await permissionIds(t, slugs) },
  });
  return personInRole(t, name, String(role.item.id), services);
}

/** A person holding one existing role, by its id. */
async function personInRole(
  t: TestNextly,
  name: string,
  roleId: string,
  services = new ServiceContainer(t.adapter)
): Promise<string> {
  const made = await t.nextly.users.create({
    email: `${name}@ai.test`,
    password: "Password123!",
    data: { name, isActive: true },
  });
  const id = String((made.item as { id: string | number }).id);
  await services.userRoles.assignRoleToUser(id, roleId);
  return id;
}

async function roleId(t: TestNextly, slug: string): Promise<string> {
  const role = (await t.nextly.roles.find({ limit: 200 })).items.find(
    r => r.slug === slug
  );
  if (role === undefined) throw new Error(`no role ${slug}`);
  return String(role.id);
}

async function refusal(promise: Promise<unknown>): Promise<NextlyError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!NextlyError.is(error)) {
    throw new Error(`expected a NextlyError, got ${String(error)}`);
  }
  return error;
}

const altText = (userId: string) => ({
  user: { id: userId },
  task: { owner: "@test/ai", name: "alt-text" },
  input: { image: "m1" },
  target: { collection: "posts" },
});

/**
 * A real API key of the site's owner, made with a role of exactly `slugs`,
 * as a Direct API call made for it names it: its scope, as authentication
 * made it, and its id.
 */
async function keyCall(t: TestNextly, name: string, slugs: readonly string[]) {
  const role = await t.nextly.roles.create({
    data: { name, slug: name, permissionIds: await permissionIds(t, slugs) },
  });
  const made = await t.getService("apiKeyService").createApiKey(ownerOf(t), {
    name,
    tokenType: "role-based",
    roleId: String(role.item.id),
    expiresIn: "unlimited",
  });
  const auth = await requireAuthentication(
    new Request("http://localhost/api/me", {
      headers: { authorization: `Bearer ${made.key}` },
    })
  );
  if (auth instanceof Response || !("userId" in auth)) {
    throw new Error("the key did not authenticate");
  }
  return { actor: apiKeyScopeFrom(auth), apiKeyId: String(made.meta.id) };
}

/** How the run the provider was last handed says it started. */
function startedOf(asked: readonly AIProviderRunRequest[]) {
  const last = asked.at(-1);
  if (last === undefined) throw new Error("the provider was handed no run");
  return { startedBy: last.startedBy, jobId: last.jobId };
}

export function describeAIContract(dialect: TestDialect): void {
  const configured = getConfiguredTestDialects().includes(dialect);
  (configured ? describe : describe.skip)(
    `the AI contract (${dialect})`,
    () => {
      describe("on a site with no AI package", () => {
        let t: TestNextly;
        beforeAll(async () => {
          t = await boot(dialect);
          recordAITasks([ALT_TEXT]);
        }, 120_000);
        afterAll(async () => {
          recordAITasks([]);
          await t?.destroy();
        });

        it("seeds no AI permission", async () => {
          expect(await storedAIPermissions(t)).toEqual([]);
        });

        it("reports not configured, with nothing held, and refuses a run with how to set AI up", async () => {
          const admin = await personInRole(
            t,
            "nopkg-admin",
            await roleId(t, "admin")
          );
          expect(
            await t.nextly.ai.status({ user: { id: admin } })
          ).toMatchObject({
            configured: false,
            reason: "no-ai-package",
            permissions: { use: false, bulk: false, manage: false },
            tasks: [
              { name: "alt-text", available: false, reason: "not-configured" },
            ],
          });
          const error = await refusal(t.nextly.ai.run(altText(admin)));
          expect(error.code).toBe("SERVICE_UNAVAILABLE");
          expect(error.publicMessage).toContain("@nextlyhq/plugin-ai");
        });
      });

      describe(`with ${AI_LOCK_VARIABLE}=off where the site is deployed`, () => {
        afterEach(() => {
          delete process.env[AI_LOCK_VARIABLE];
          recordAITasks([]);
        });

        it("starts with the AI provider quiet, reports turned off for the whole boot, and keeps every setting for the next start", async () => {
          const ai = stubAI();
          const before = structuredClone(ai.settings);
          process.env[AI_LOCK_VARIABLE] = "off";
          // With the provider in the config, the site starts and the provider
          // stays quiet: it is never asked anything.
          const quiet = await boot(dialect, [ai.plugin]);
          try {
            expect(
              await quiet.nextly.ai.status({ user: { id: ownerOf(quiet) } })
            ).toMatchObject({
              configured: false,
              reason: "turned-off",
              quietPlugins: ["@test/ai"],
            });
            // The boot's record, not the environment now: lifting the
            // variable while the site runs names the same plugin.
            delete process.env[AI_LOCK_VARIABLE];
            expect(
              (await quiet.nextly.ai.status({ user: { id: ownerOf(quiet) } }))
                .quietPlugins
            ).toEqual(["@test/ai"]);
            process.env[AI_LOCK_VARIABLE] = "off";
            expect(ai.asked).toEqual([]);
            // The provider did not start: nothing provides AI on this site,
            // where the start with AI on below has it.
            expect(capabilityProvider("ai")).toBeUndefined();
          } finally {
            await quiet.destroy();
          }

          // Without it, the site starts with AI turned off for the whole boot.
          const locked = await boot(dialect, []);
          try {
            recordAITasks([ALT_TEXT]);
            const owner = ownerOf(locked);
            expect(
              await locked.nextly.ai.status({ user: { id: owner } })
            ).toMatchObject({
              configured: false,
              reason: "turned-off",
            });
            const error = await refusal(locked.nextly.ai.run(altText(owner)));
            expect(error.publicMessage).toContain(`${AI_LOCK_VARIABLE}=off`);

            // Lifting the variable while the site runs lifts nothing: the
            // lock is this boot's.
            delete process.env[AI_LOCK_VARIABLE];
            expect(
              (await locked.nextly.ai.status({ user: { id: owner } })).reason
            ).toBe("turned-off");
            expect(ai.asked).toEqual([]);
          } finally {
            await locked.destroy();
          }

          const open = await boot(dialect, [ai.plugin]);
          try {
            recordAITasks([ALT_TEXT]);
            expect(ai.settings).toEqual(before);
            expect(
              await open.nextly.ai.status({ user: { id: ownerOf(open) } })
            ).toMatchObject({ configured: true });
            expect(
              await open.nextly.ai.status({ user: { id: ownerOf(open) } })
            ).not.toHaveProperty("quietPlugins");
            expect(capabilityProvider("ai")).toBe("@test/ai");
          } finally {
            await open.destroy();
          }
        }, 240_000);
      });

      describe("with a provider whose service names a permission it does not contribute", () => {
        afterEach(() => recordAITasks([]));

        it("is refused, so no one holding core's permission is let use AI", async () => {
          // "Use AI" pointed at core's own `read-posts`: allowed, everyone who
          // may read posts could run AI.
          const ai = stubAI({
            ...DECLARED,
            use: { action: "read", resource: "posts" },
          });
          const site = await boot(dialect, [ai.plugin]);
          try {
            recordAITasks([ALT_TEXT]);
            const owner = ownerOf(site);
            const status = await refusal(
              site.nextly.ai.status({ user: { id: owner } })
            );
            expect(status.code).toBe("INTERNAL_ERROR");
            const run = await refusal(site.nextly.ai.run(altText(owner)));
            expect(run.code).toBe("INTERNAL_ERROR");
            expect(ai.asked).toEqual([]);
          } finally {
            await site.destroy();
          }
        }, 240_000);
      });

      describe("with an AI provider", () => {
        let t: TestNextly;
        let ai: ReturnType<typeof stubAI>;
        beforeAll(async () => {
          ai = stubAI();
          t = await boot(dialect, [ai.plugin]);
          recordAITasks([ALT_TEXT]);
        }, 120_000);
        afterEach(() => {
          ai.asked.length = 0;
        });
        afterAll(async () => {
          recordAITasks([]);
          await t?.destroy();
        });

        it("judges a person by the permissions the package declares", async () => {
          expect(await storedAIPermissions(t)).toEqual(
            [...DECLARED_SLUGS].sort()
          );
          const user = await personWith(t, "ai-user", ["use-ai", "read-posts"]);
          expect(
            (await t.nextly.ai.status({ user: { id: user } })).permissions
          ).toEqual({ use: true, bulk: false, manage: false });
        });

        it("refuses a person who may use AI and read the target but not edit it", async () => {
          const reader = await personWith(t, "ai-reader", [
            "use-ai",
            "read-posts",
          ]);
          const error = await refusal(t.nextly.ai.run(altText(reader)));
          expect(error.code).toBe("FORBIDDEN");
          expect(ai.asked).toEqual([]);

          // The same person given the edit runs it: the refusal was the edit.
          const writer = await personWith(t, "ai-writer", [
            "use-ai",
            "read-posts",
            "update-posts",
          ]);
          await expect(t.nextly.ai.run(altText(writer))).resolves.toMatchObject(
            {
              output: { alt: "A red bicycle" },
            }
          );
          expect(ai.asked.map(r => r.personId)).toEqual([writer]);
        });

        it("shows a task unavailable on content the person may read but not edit", async () => {
          const reader = await personWith(t, "ai-status-reader", [
            "use-ai",
            "read-posts",
          ]);
          const onPosts = await t.nextly.ai.status({
            user: { id: reader },
            target: { collection: "posts" },
          });
          expect(onPosts.tasks).toEqual([
            {
              owner: "@test/ai",
              name: "alt-text",
              role: "vision",
              bulk: false,
              available: false,
              reason: "missing-permission",
              permission: "update-posts",
            },
          ]);
          const anywhere = await t.nextly.ai.status({ user: { id: reader } });
          expect(anywhere.tasks[0]?.available).toBe(true);
        });

        it("refuses a person without the package's use permission, naming it in the status", async () => {
          const viewer = await personInRole(
            t,
            "ai-viewer",
            await roleId(t, "viewer")
          );
          const status = await t.nextly.ai.status({ user: { id: viewer } });
          expect(status.tasks[0]).toMatchObject({
            available: false,
            reason: "missing-permission",
            permission: "use-ai",
          });
          const error = await refusal(t.nextly.ai.run(altText(viewer)));
          expect(error.code).toBe("FORBIDDEN");
          expect(ai.asked).toEqual([]);
        });

        it("judges a call made through an API key on the key's own grants, not its owner's", async () => {
          // The owner is the site's super admin; the key may only read posts.
          const keyScope = {
            actorType: "apiKey" as const,
            permissions: ["read-posts"],
            grants: grantsNamed(["read-posts"]),
            roles: [],
          };
          // A run with a key scope names its key, so one naming none is
          // refused before anything is judged; the status below is judged on
          // the key's own grants.
          const error = await refusal(
            t.nextly.ai.run({ ...altText(ownerOf(t)), actor: keyScope })
          );
          expect(error.code).toBe("VALIDATION_ERROR");
          expect(error.publicData).toMatchObject({
            errors: [{ path: "apiKeyId", code: "API_KEY_ID_REQUIRED" }],
          });
          const status = await t.nextly.ai.status({
            user: { id: ownerOf(t) },
            actor: keyScope,
          });
          expect(status.permissions).toEqual({
            use: false,
            bulk: false,
            manage: false,
          });
          expect(ai.asked).toEqual([]);
        });

        it("judges a run made for a real key, named by its id, on that key's own grants: no use of AI, though its owner may", async () => {
          // The owner is the site's super admin; the key's role may only read
          // posts.
          const role = await t.nextly.roles.create({
            data: {
              name: "ai-key-reader",
              slug: "ai-key-reader",
              permissionIds: await permissionIds(t, ["read-posts"]),
            },
          });
          const made = await t
            .getService("apiKeyService")
            .createApiKey(ownerOf(t), {
              name: "reads posts only",
              tokenType: "role-based",
              roleId: String(role.item.id),
              expiresIn: "unlimited",
            });
          const auth = await requireAuthentication(
            new Request("http://localhost/api/me", {
              headers: { authorization: `Bearer ${made.key}` },
            })
          );
          if (auth instanceof Response || !("userId" in auth)) {
            throw new Error("the key did not authenticate");
          }
          const error = await refusal(
            t.nextly.ai.run({
              ...altText(ownerOf(t)),
              actor: apiKeyScopeFrom(auth),
              apiKeyId: String(made.meta.id),
            })
          );
          expect(error.code).toBe("FORBIDDEN");
          expect(ai.asked).toEqual([]);
        });

        it("refuses an agent starting a bulk job for a person who may use AI but not run bulk jobs", async () => {
          const user = await personWith(t, "ai-bulkless", ["use-ai"]);
          const error = await refusal(
            t.nextly.ai.checkBulkJob({
              user: { id: user },
              agent: { id: "agent-1", name: "Agent" },
            })
          );
          expect(error.code).toBe("FORBIDDEN");

          const bulk = await personWith(t, "ai-bulk", [
            "use-ai",
            "run-bulk-ai-jobs",
          ]);
          await expect(
            t.nextly.ai.checkBulkJob({
              user: { id: bulk },
              agent: { id: "agent-1", name: "Agent" },
            })
          ).resolves.toBeUndefined();
        });

        it("hands back the stop function for a usage listener, and tells it about each run", async () => {
          const heard: string[] = [];
          const stop = t.nextly.ai.onUsage(event => {
            heard.push(event.result);
          });
          expect(typeof stop).toBe("function");
          const writer = await personWith(t, "ai-listened", [
            "use-ai",
            "read-posts",
            "update-posts",
          ]);
          await t.nextly.ai.run(altText(writer));
          stop();
          await t.nextly.ai.run(altText(writer));
          expect(heard).toEqual(["succeeded"]);
        });

        describe("records how a run started, as attribution only", () => {
          // Who may run alt-text on posts; each case's own person or key.
          const WRITES = ["use-ai", "read-posts", "update-posts"] as const;

          it("records a run that claims nothing as started through the API", async () => {
            const writer = await personWith(t, "ai-started-none", WRITES);
            await t.nextly.ai.run(altText(writer));
            expect(startedOf(ai.asked)).toEqual({
              startedBy: "api",
              jobId: null,
            });
          });

          it("keeps a signed-in person's claim that the admin started it", async () => {
            const writer = await personWith(t, "ai-started-admin", WRITES);
            await t.nextly.ai.run({ ...altText(writer), startedBy: "admin" });
            expect(startedOf(ai.asked)).toEqual({
              startedBy: "admin",
              jobId: null,
            });
          });

          it("records an agent's run as the agent's, whatever was claimed", async () => {
            const writer = await personWith(t, "ai-started-agent", WRITES);
            const agent = { id: "agent-1", name: "Agent" };
            await t.nextly.ai.run({
              ...altText(writer),
              agent,
              startedBy: "admin",
            });
            expect(startedOf(ai.asked)).toEqual({
              startedBy: "agent",
              jobId: null,
            });
            // A bulk claim's job goes with the claim it came on.
            await t.nextly.ai.run({
              ...altText(writer),
              agent,
              startedBy: "bulk",
              jobId: "job_1",
            });
            expect(startedOf(ai.asked)).toEqual({
              startedBy: "agent",
              jobId: null,
            });
          });

          it("takes neither admin nor agent nor the CLI from an API key's claim, and bulk only with a job", async () => {
            const key = await keyCall(t, "ai-started-key", WRITES);
            const asKey = { ...altText(ownerOf(t)), ...key };
            for (const claim of ["admin", "agent", "cli", "bulk"] as const) {
              await t.nextly.ai.run({ ...asKey, startedBy: claim });
              expect(startedOf(ai.asked)).toEqual({
                startedBy: "api",
                jobId: null,
              });
            }
            await t.nextly.ai.run({
              ...asKey,
              startedBy: "bulk",
              jobId: "job-key-1",
            });
            expect(startedOf(ai.asked)).toEqual({
              startedBy: "bulk",
              jobId: "job-key-1",
            });
          });

          it("takes no admin claim from trusted server code, which names no person", async () => {
            await t.nextly.ai.run({
              task: { owner: "@test/ai", name: "alt-text" },
              input: { image: "m1" },
              overrideAccess: true,
              startedBy: "admin",
            });
            expect(startedOf(ai.asked)).toEqual({
              startedBy: "api",
              jobId: null,
            });
            // What it may claim, it keeps.
            await t.nextly.ai.run({
              task: { owner: "@test/ai", name: "alt-text" },
              input: { image: "m1" },
              overrideAccess: true,
              startedBy: "cli",
            });
            expect(startedOf(ai.asked)).toEqual({
              startedBy: "cli",
              jobId: null,
            });
            await t.nextly.ai.run({
              task: { owner: "@test/ai", name: "alt-text" },
              input: { image: "m1" },
              overrideAccess: true,
              startedBy: "bulk",
              jobId: "job-server-1",
            });
            expect(startedOf(ai.asked)).toEqual({
              startedBy: "bulk",
              jobId: "job-server-1",
            });
          });

          it("passes a request for a new result on to the provider as asked, and nothing when not asked", async () => {
            const writer = await personWith(t, "ai-fresh", WRITES);
            await t.nextly.ai.run({ ...altText(writer), fresh: true });
            expect(ai.asked.at(-1)?.fresh).toBe(true);
            await t.nextly.ai.run(altText(writer));
            expect(ai.asked.at(-1)).not.toHaveProperty("fresh");
            await t.nextly.ai.run({ ...altText(writer), fresh: false });
            expect(ai.asked.at(-1)).not.toHaveProperty("fresh");
          });

          it("keeps a person's bulk claim with its job id", async () => {
            const writer = await personWith(t, "ai-started-bulk", WRITES);
            const longest = "j".repeat(64);
            await t.nextly.ai.run({
              ...altText(writer),
              startedBy: "bulk",
              jobId: longest,
            });
            expect(startedOf(ai.asked)).toEqual({
              startedBy: "bulk",
              jobId: longest,
            });
          });

          it("refuses a job id given without a bulk claim, asking the provider nothing", async () => {
            const writer = await personWith(t, "ai-started-lonejob", WRITES);
            // How each refused run ends, as its usage event records it.
            const heard: string[] = [];
            const stop = t.nextly.ai.onUsage(event => {
              heard.push(event.result);
            });
            try {
              for (const startedBy of [undefined, "admin", "api"] as const) {
                const error = await refusal(
                  t.nextly.ai.run({
                    ...altText(writer),
                    startedBy,
                    jobId: "j1",
                  })
                );
                expect(error.code).toBe("VALIDATION_ERROR");
                expect(error.publicMessage).toBe("Validation failed.");
                expect(error.publicData).toMatchObject({
                  errors: [{ path: "jobId" }],
                });
              }
            } finally {
              stop();
            }
            expect(ai.asked).toEqual([]);
            // Core's own answer, so each run ends refused, not failed.
            expect(heard).toEqual(["refused", "refused", "refused"]);
          });

          it("refuses a job id outside its safe characters or longer than the ledger keeps, and a claim that is none of the five", async () => {
            const writer = await personWith(t, "ai-started-badjob", WRITES);
            for (const jobId of ["", "job 1", "job;drop", "j".repeat(65)]) {
              const error = await refusal(
                t.nextly.ai.run({
                  ...altText(writer),
                  startedBy: "bulk",
                  jobId,
                })
              );
              expect(error.code).toBe("VALIDATION_ERROR");
              expect(error.publicData).toMatchObject({
                errors: [{ path: "jobId" }],
              });
            }
            // As outside input arrives: a value the compiler never saw.
            const robot: unknown = "robot";
            const error = await refusal(
              t.nextly.ai.run({
                ...altText(writer),
                startedBy: robot as AIRunStartedBy,
              })
            );
            expect(error.code).toBe("VALIDATION_ERROR");
            expect(error.publicData).toMatchObject({
              errors: [{ path: "startedBy" }],
            });
            expect(ai.asked).toEqual([]);
          });
        });

        it("refuses a checked call that names nobody", async () => {
          const error = await refusal(
            t.nextly.ai.run({
              task: { owner: "@test/ai", name: "alt-text" },
              input: {},
            })
          );
          expect(error.code).toBe("AUTH_REQUIRED");
          expect(ai.asked).toEqual([]);
        });
      });
    }
  );
}
