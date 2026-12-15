/**
 * What an AI run reads, on a booted site, one dialect per file: the reader a
 * provider is handed answers exactly what the run's caller's own REST read
 * answers, with the same session or the same API key, at the collection, the
 * entry (row rules and token claims) and the field, for entries and Singles.
 *
 * Every caller is real: people and roles in the database, a signed session
 * cookie carrying a token claim, and an API key minted by the key service,
 * each authenticated as a REST request is. The run goes through core's AI
 * service to a stub provider, which reads through the reader it is handed;
 * the same caller's REST request is sent beside it. A Direct API run is
 * compared with the Direct API's own reads for the same person the same way.
 *
 * Tenants are kept apart by read hooks on a claim rather than by a
 * code-defined `access.read` rule: such a rule is handed no token claims
 * through any door yet, so a rule on a claim refuses everywhere alike.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  apiKeyScope,
  apiKeyScopeFrom,
  scopeKeyId,
} from "../../../auth/authenticated-scope";
import { runWithCallerScope } from "../../../auth/caller-scope";
import {
  type AuthContext,
  requireAuthentication,
} from "../../../auth/middleware/index";
import {
  defineCollection,
  defineSingle,
  relationship,
  text,
} from "../../../config";
import { getDialectTables } from "../../../database/index";
import { NextlyError } from "../../../errors/nextly-error";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { encodeSelectParam } from "../../../query/select-param";
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";
import type {
  AIProvider,
  AIProviderRunRequest,
  AIRunContentReader,
  AITaskRef,
} from "../ai-contract";
import { captureAICaller } from "../ai-service";
import { aiService } from "../ai-wiring";
import { recordAITasks } from "../ai-task-list";

const ORIGIN = "http://localhost";

const DECLARED = {
  use: { action: "use", resource: "ai" },
  bulk: { action: "run", resource: "bulk-ai-jobs" },
  manage: { action: "manage", resource: "ai-settings" },
} as const;

/** A task whose result goes back to the caller, so it needs only to read. */
const READ: AITaskRef = {
  owner: "@test/aiw",
  name: "read",
  role: "fast",
  writesToTarget: false,
};

/** Shown only to a caller who may update the entry: a field rule. */
const updaterOnly =
  (slug: string) =>
  ({ permissions }: { permissions?: readonly string[] }) =>
    (permissions ?? []).includes(`update-${slug}`);

const NOTES = defineCollection({
  slug: "aiw_notes",
  fields: [
    text({ name: "title" }),
    text({ name: "secret", access: { read: updaterOnly("aiw_notes") } }),
  ],
});

const PRIVATE = defineCollection({
  slug: "aiw_private",
  fields: [text({ name: "title" })],
});

/** The tenant a caller's token names, or none. */
function tenantOf(user: unknown): string | undefined {
  const tenant = (user as { tenant?: unknown } | undefined)?.tenant;
  return typeof tenant === "string" ? tenant : undefined;
}

/**
 * Each tenant reads its own rows, kept apart by a read hook on the caller's
 * token claim, as a site keeps tenants apart: another tenant's entry is
 * answered as missing, and a list holds only the caller's own.
 */
const TENANTED = defineCollection({
  slug: "aiw_tenanted",
  hooks: {
    afterRead: [
      ({ data, user }: { data?: unknown; user?: unknown }) => {
        const tenant = tenantOf(user);
        const mine = (doc: unknown) =>
          tenant !== undefined &&
          (doc as { tenant?: unknown } | null)?.tenant === tenant;
        if (Array.isArray(data)) return data.filter(mine);
        if (!mine(data)) throw NextlyError.notFound();
        return data;
      },
    ],
  },
  fields: [text({ name: "title" }), text({ name: "tenant" })],
});

/**
 * Closed to a suspended plan by a read hook that admits a caller whose token
 * names no plan: the check a caller judged without their claims would pass.
 * A read hook, as the tenants' is: a `beforeOperation` hook is handed the
 * caller without their claims through every door alike.
 */
const PLANS = defineCollection({
  slug: "aiw_plans",
  hooks: {
    afterRead: [
      ({ data, user }: { data?: unknown; user?: unknown }) => {
        if ((user as { plan?: unknown } | undefined)?.plan === "suspended") {
          throw NextlyError.forbidden();
        }
        return data;
      },
    ],
  },
  fields: [text({ name: "title" })],
});

/** A Single nobody writes, so a read of it answers its default document. */
const BLANK = defineSingle({
  slug: "aiw_blank",
  fields: [text({ name: "motto", defaultValue: "hello" })],
});

const SITE = defineSingle({
  slug: "aiw_site",
  fields: [
    text({ name: "motto" }),
    text({ name: "internal", access: { read: updaterOnly("aiw_site") } }),
    // A related entry, expanded by default and an id at depth 0.
    relationship({ name: "featured", relationTo: "aiw_notes" }),
  ],
});

/**
 * The provider: its run does whatever the case set `reading` to with the
 * request it is handed, and keeps the request, as a leaky provider would.
 */
function stubAI() {
  const state: {
    reading: (request: AIProviderRunRequest) => Promise<unknown>;
    kept: AIProviderRunRequest[];
  } = { reading: async () => undefined, kept: [] };
  const provider: AIProvider = {
    permissions: DECLARED,
    status: () => ({ roles: { fast: true } }),
    run: async request => {
      state.kept.push(request);
      return {
        output: await state.reading(request),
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
    name: "@test/aiw",
    version: "1.0.0",
    nextly: ">=0.0.0",
    provides: ["ai"],
    contributes: {
      services: { ai: () => provider },
      permissions: Object.values(DECLARED).map(p => ({ ...p })),
    },
  });
  return { state, plugin };
}

/** What a read answered: its body as JSON carries it, or its refusal's status. */
type Answer = { status: number; body?: unknown };

/** The reader's answer, as a REST response would carry it. */
async function fromReader(read: Promise<unknown>): Promise<Answer> {
  try {
    return { status: 200, body: JSON.parse(JSON.stringify(await read)) };
  } catch (error) {
    if (NextlyError.is(error)) return { status: error.statusCode };
    throw error;
  }
}

/** The REST answer to a GET of `segments`, with `headers`. */
async function fromRest(
  segments: string[],
  headers: Record<string, string>,
  search = ""
): Promise<Answer> {
  const res = await createDynamicHandlers().GET(
    new Request(`${ORIGIN}/api/${segments.join("/")}${search}`, {
      headers: { origin: ORIGIN, ...headers },
    }),
    { params: Promise.resolve({ params: segments }) }
  );
  const status = res.status;
  return status === 200 ? { status, body: await res.json() } : { status };
}

/** A REST list's entries, as the reader's page names them. */
function restItems(answer: Answer): Answer {
  if (answer.status !== 200) return answer;
  return { status: 200, body: (answer.body as { items: unknown[] }).items };
}

/** A reader page's entries. */
function readerItems(answer: Answer): Answer {
  if (answer.status !== 200) return answer;
  return { status: 200, body: (answer.body as { data: unknown[] }).data };
}

/** Authenticate `headers` exactly as a REST request would. */
async function authenticated(
  headers: Record<string, string>
): Promise<AuthContext> {
  const auth = await requireAuthentication(
    new Request(`${ORIGIN}/api/me`, { headers })
  );
  if (auth instanceof Response || !("userId" in auth)) {
    throw new Error(`the caller did not authenticate: ${JSON.stringify(auth)}`);
  }
  return auth;
}

async function permissionIds(t: TestNextly, slugs: readonly string[]) {
  const all = (await t.nextly.permissions.find({ limit: 1000 })).items;
  return slugs.map(slug => {
    const found = all.find(p => p.slug === slug);
    if (found === undefined) throw new Error(`no permission ${slug}`);
    return String(found.id);
  });
}

async function roleWith(t: TestNextly, slug: string, perms: string[]) {
  const role = await t.nextly.roles.create({
    data: { name: slug, slug, permissionIds: await permissionIds(t, perms) },
  });
  return String(role.item.id);
}

async function personIn(t: TestNextly, name: string, roleId: string) {
  const made = await t.nextly.users.create({
    email: `${name}@aiw.test`,
    password: "Password123!",
    data: { name, isActive: true },
  });
  const id = String((made.item as { id: string | number }).id);
  await new ServiceContainer(t.adapter).userRoles.assignRoleToUser(id, roleId);
  return id;
}

/** A session cookie for `userId`, its token carrying `claims` besides. */
async function sessionCookie(
  userId: string,
  name: string,
  roleIds: string[],
  claims?: Record<string, unknown>
) {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${name}@aiw.test`,
      name,
      image: null,
      roleIds,
      sessionEpoch: 0,
      ...(claims === undefined ? {} : { customFields: claims }),
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  return { cookie: `nextly_session=${token}` };
}

export function describeAIRunReads(dialect: TestDialect): void {
  const configured = getConfiguredTestDialects().includes(dialect);
  (configured ? describe : describe.skip)(
    `what an AI run reads, as its caller (${dialect})`,
    () => {
      let t: TestNextly;
      let ai: ReturnType<typeof stubAI>;
      const ids: Record<string, string> = {};
      const headers: Record<string, Record<string, string>> = {};

      beforeAll(async () => {
        ai = stubAI();
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          collections: [NOTES, PRIVATE, TENANTED, PLANS],
          singles: [SITE, BLANK],
          seedPublic: true,
          plugins: [ai.plugin],
        });
        recordAITasks([READ]);
        // The site's first account is its super admin; everyone after holds
        // only the roles they are given.
        const root = await t.nextly.users.create({
          email: "root@aiw.test",
          password: "Password123!",
          data: { name: "root", isActive: true },
        });
        const rootId = String((root.item as { id: string | number }).id);
        const ownerRole = await roleWith(t, "aiw_owner", [
          "use-ai",
          "read-aiw_notes",
          "update-aiw_notes",
          "read-aiw_private",
          "read-aiw_site",
          "update-aiw_site",
          "read-aiw_blank",
        ]);
        // What the owner's key holds: less than the owner, and no update.
        const narrowRole = await roleWith(t, "aiw_narrow", [
          "use-ai",
          "read-aiw_notes",
          "read-aiw_site",
        ]);
        const tenantRole = await roleWith(t, "aiw_tenant", [
          "use-ai",
          "read-aiw_tenanted",
          "read-aiw_plans",
        ]);
        const owner = await personIn(t, "owner", ownerRole);
        ids.owner = owner;
        ids.ownerRole = ownerRole;
        ids.narrowRole = narrowRole;
        ids.tenant = await personIn(t, "tenant", tenantRole);
        const keys = t.getService("apiKeyService");
        const narrow = await keys.createApiKey(owner, {
          name: "narrow key",
          tokenType: "role-based",
          roleId: narrowRole,
          expiresIn: "unlimited",
        });
        headers.key = { authorization: `Bearer ${narrow.key}` };
        // The super admin's full-access key: a request it authenticates is
        // pinned to a scope that may read everything.
        const admin = await keys.createApiKey(rootId, {
          name: "admin key",
          tokenType: "full-access",
          expiresIn: "unlimited",
        });
        headers.admin = { authorization: `Bearer ${admin.key}` };
        headers.owner = await sessionCookie(owner, "owner", [ownerRole]);
        const signIn = (claims?: Record<string, unknown>) =>
          sessionCookie(ids.tenant ?? "", "tenant", [tenantRole], claims);
        headers.tenantA = await signIn({ tenant: "a" });
        // The same person, signed in with no claim, and on a suspended plan.
        headers.unclaimed = await signIn();
        headers.suspended = await signIn({ plan: "suspended" });

        const create = async (collection: string, data: object) =>
          String(
            (
              (await t.nextly.create({
                overrideAccess: true,
                collection,
                data,
              } as never)) as unknown as { item: { id: string } }
            ).item.id
          );
        ids.note = await create("aiw_notes", { title: "n", secret: "s" });
        ids.private = await create("aiw_private", { title: "p" });
        ids.tenantA = await create("aiw_tenanted", {
          title: "ta",
          tenant: "a",
        });
        ids.tenantB = await create("aiw_tenanted", {
          title: "tb",
          tenant: "b",
        });
        ids.plan = await create("aiw_plans", { title: "pl" });
        await t.nextly.updateSingle({
          overrideAccess: true,
          slug: "aiw_site",
          data: {
            motto: "m",
            internal: "i",
            featured: ids.note,
            _overwrite: true,
          },
        } as never);
      }, 180_000);

      afterAll(async () => {
        recordAITasks([]);
        await t?.destroy();
      });

      /** What the run's reader is made to read, and what it answered. */
      function reading<T>(read: (content: AIRunContentReader) => Promise<T>) {
        const out: { answer?: T } = {};
        ai.state.reading = async request => {
          if (request.content === undefined) throw new Error("no reader");
          out.answer = await read(request.content);
          return {};
        };
        return out;
      }

      /** Run the task as `caller`, inside `within`, reading through the reader. */
      async function readAs<T>(
        caller: AuthContext,
        read: (content: AIRunContentReader) => Promise<T>,
        within: <R>(run: () => Promise<R>) => Promise<R> = run => run()
      ): Promise<T> {
        const out = reading(read);
        await within(() =>
          aiService().run(caller, {
            task: { owner: READ.owner, name: READ.name },
            input: {},
          })
        );
        return out.answer as T;
      }

      const entry = (collection: string, id: string) => [
        "collections",
        collection,
        "entries",
        id,
      ];

      /** Each read, by the reader and by REST, for `who`. */
      async function bothWays(
        who: string,
        caller?: AuthContext,
        within?: <R>(run: () => Promise<R>) => Promise<R>
      ) {
        const as = caller ?? (await authenticated(headers[who] ?? {}));
        const h = headers[who] ?? {};
        const reader = await readAs(
          as,
          async content => ({
            note: await fromReader(
              content.findEntryById("aiw_notes", ids.note ?? "")
            ),
            private: await fromReader(
              content.findEntryById("aiw_private", ids.private ?? "")
            ),
            notes: readerItems(
              await fromReader(content.listEntries("aiw_notes"))
            ),
            noteCount: await fromReader(
              content.count("aiw_notes").then(total => ({ total }))
            ),
            titles: readerItems(
              await fromReader(
                content.listEntries("aiw_notes", { select: { title: true } })
              )
            ),
            tenantA: await fromReader(
              content.findEntryById("aiw_tenanted", ids.tenantA ?? "")
            ),
            tenantB: await fromReader(
              content.findEntryById("aiw_tenanted", ids.tenantB ?? "")
            ),
            tenanted: readerItems(
              await fromReader(content.listEntries("aiw_tenanted"))
            ),
            plans: readerItems(
              await fromReader(content.listEntries("aiw_plans"))
            ),
            site: await fromReader(content.findSingle("aiw_site")),
            siteFlat: await fromReader(
              content.findSingle("aiw_site", { depth: 0 })
            ),
          }),
          within
        );
        const rest = {
          note: await fromRest(entry("aiw_notes", ids.note ?? ""), h),
          private: await fromRest(entry("aiw_private", ids.private ?? ""), h),
          notes: restItems(
            await fromRest(["collections", "aiw_notes", "entries"], h)
          ),
          noteCount: await fromRest(
            ["collections", "aiw_notes", "entries", "count"],
            h
          ),
          titles: restItems(
            await fromRest(
              ["collections", "aiw_notes", "entries"],
              h,
              `?select=${encodeURIComponent(encodeSelectParam(["title"]))}`
            )
          ),
          tenantA: await fromRest(entry("aiw_tenanted", ids.tenantA ?? ""), h),
          tenantB: await fromRest(entry("aiw_tenanted", ids.tenantB ?? ""), h),
          tenanted: restItems(
            await fromRest(["collections", "aiw_tenanted", "entries"], h)
          ),
          plans: restItems(
            await fromRest(["collections", "aiw_plans", "entries"], h)
          ),
          site: await fromRest(["singles", "aiw_site"], h),
          siteFlat: await fromRest(["singles", "aiw_site"], h, "?depth=0"),
        };
        return { reader, rest };
      }

      /** Which fields a read answered with, or its refusal's status. */
      const fieldsOf = (answer: Answer) =>
        answer.status === 200
          ? Object.keys(answer.body as object).sort()
          : answer.status;

      /** Run `op` inside a request authenticated by the admin key. */
      async function insideAdminKeyRequest<R>(op: () => Promise<R>) {
        const admin = await authenticated(headers.admin ?? {});
        return runWithCallerScope(apiKeyScopeFrom(admin), op);
      }

      it("reads a session as itself: the owner reads the field, the entry and the Single's field, as their REST read does", async () => {
        const { reader, rest } = await bothWays("owner");
        expect(reader).toEqual(rest);
        expect((reader.note.body as { secret?: string }).secret).toBe("s");
        expect(reader.private.status).toBe(200);
        expect((reader.site.body as { internal?: string }).internal).toBe("i");
        // At depth 0 the related entry is its id, as REST's `?depth=0` gives.
        expect((reader.siteFlat.body as { featured?: unknown }).featured).toBe(
          ids.note
        );
        expect(
          typeof (reader.site.body as { featured?: unknown }).featured
        ).toBe("object");
        // The count and the selected fields, as REST answers them.
        expect(reader.noteCount).toEqual({ status: 200, body: { total: 1 } });
        expect(
          fieldsOf({ status: 200, body: (reader.titles.body as object[])[0] })
        ).not.toContain("secret");
      });

      it("reads a key narrower than its owner as the key: not the field, the entry or the Single's field its owner may, as REST answers the key", async () => {
        const { reader, rest } = await bothWays("key");
        expect(reader).toEqual(rest);
        expect(fieldsOf(reader.note)).not.toContain("secret");
        expect((reader.note.body as { title?: string }).title).toBe("n");
        expect(reader.private.status).not.toBe(200);
        expect(fieldsOf(reader.site)).not.toContain("internal");
        expect((reader.site.body as { motto?: string }).motto).toBe("m");
      });

      it("judges a read hook on the caller's token claim: another tenant's entry is refused, as REST refuses it", async () => {
        const { reader, rest } = await bothWays("tenantA");
        expect(reader).toEqual(rest);
        expect((reader.tenantA.body as { title?: string }).title).toBe("ta");
        expect(reader.tenantB.status).not.toBe(200);
        expect(
          (reader.tenanted.body as Array<{ title: string }>).map(e => e.title)
        ).toEqual(["ta"]);
      });

      it("refuses a claim-based check where the caller's token carries no claim, never reading as anyone wider", async () => {
        const { reader, rest } = await bothWays("unclaimed");
        expect(reader).toEqual(rest);
        expect(reader.tenantA.status).not.toBe(200);
        expect(reader.tenantB.status).not.toBe(200);
        expect(
          reader.tenanted.status === 200 ? reader.tenanted.body : []
        ).toEqual([]);
        // A check that admits a caller naming no plan admits this one.
        expect(reader.plans.status).toBe(200);
      });

      it("carries a claim an absence-tolerant check refuses on: a suspended plan reads nothing there, as REST refuses it", async () => {
        const { reader, rest } = await bothWays("suspended");
        expect(reader).toEqual(rest);
        expect(reader.plans.status).toBe(403);
      });

      it("reads a session run made inside a request pinned to an admin key's scope only as the session person, as their REST read does", async () => {
        const plain = await bothWays("unclaimed");
        const pinned = await bothWays(
          "unclaimed",
          undefined,
          insideAdminKeyRequest
        );
        expect(pinned.reader).toEqual(pinned.rest);
        expect(pinned.reader).toEqual(plain.reader);
        // The admin key may read these; the person may not.
        expect(pinned.reader.note.status).not.toBe(200);
        expect(pinned.reader.private.status).not.toBe(200);
      });

      it("reads a captured session caller replayed inside a key's request no wider than the person", async () => {
        const live = await authenticated(headers.unclaimed ?? {});
        const captured = JSON.parse(JSON.stringify(live)) as AuthContext;
        const replayed = await bothWays(
          "unclaimed",
          captured,
          insideAdminKeyRequest
        );
        expect(replayed.reader).toEqual(replayed.rest);
        expect(replayed.reader.note.status).not.toBe(200);
      });

      it("reads a run started from the caller captured when it was first asked, as a job's retry is, no wider than the first attempt", async () => {
        const live = await authenticated(headers.key ?? {});
        const first = await bothWays("key", live);
        // The caller as a job keeps it between attempts: stored, then read
        // back, with no request around the retry.
        const captured = JSON.parse(JSON.stringify(live)) as AuthContext;
        const retried = await bothWays("key", captured);
        expect(retried.reader).toEqual(first.reader);
        expect(fieldsOf(retried.reader.note)).not.toContain("secret");
        expect(retried.reader.private.status).not.toBe(200);
      });

      it("answers a Single nobody has written with its default document, storing nothing, as REST answers it", async () => {
        const owner = await authenticated(headers.owner ?? {});
        const read = await readAs(owner, content =>
          fromReader(content.findSingle("aiw_blank"))
        );
        // Nothing was stored by the read.
        expect(
          await t.nextly.findSingle({
            overrideAccess: true,
            slug: "aiw_blank",
            createIfMissing: false,
          } as never)
        ).toBeNull();
        const rest = await fromRest(
          ["singles", "aiw_blank"],
          headers.owner ?? {}
        );
        // The stored document REST made has its own id and times.
        const content = (answer: Answer) => {
          const {
            id: _id,
            createdAt: _c,
            updatedAt: _u,
            _rev: _r,
            ...rest
          } = answer.body as Record<string, unknown>;
          return { status: answer.status, fields: rest };
        };
        expect(content(read)).toEqual(content(rest));
        expect((read.body as { motto?: string }).motto).toBe("hello");
      });

      it("reads a Direct API run as the person the call names, with their claims, as the Direct API's own reads do", async () => {
        const asPerson = async (user: Record<string, unknown>) => {
          const out = reading(async content => ({
            tenantA: await fromReader(
              content.findEntryById("aiw_tenanted", ids.tenantA ?? "")
            ),
            tenantB: await fromReader(
              content.findEntryById("aiw_tenanted", ids.tenantB ?? "")
            ),
            plans: readerItems(
              await fromReader(content.listEntries("aiw_plans"))
            ),
          }));
          await t.nextly.ai.run({
            user: { id: ids.tenant ?? "", ...user },
            task: { owner: READ.owner, name: READ.name },
            input: {},
          });
          const as = {
            user: { id: ids.tenant ?? "", ...user },
            overrideAccess: false,
          };
          const direct = {
            tenantA: await fromReader(
              t.nextly.findByID({
                ...as,
                collection: "aiw_tenanted",
                id: ids.tenantA ?? "",
              } as never)
            ),
            tenantB: await fromReader(
              t.nextly.findByID({
                ...as,
                collection: "aiw_tenanted",
                id: ids.tenantB ?? "",
              } as never)
            ),
            plans: restItems(
              await fromReader(
                t.nextly.find({ ...as, collection: "aiw_plans" } as never)
              )
            ),
          };
          return { reader: out.answer, direct };
        };
        const tenant = await asPerson({ tenant: "a" });
        expect(tenant.reader).toEqual(tenant.direct);
        expect(tenant.reader?.tenantA.status).toBe(200);
        expect(tenant.reader?.tenantB.status).not.toBe(200);
        const suspended = await asPerson({ plan: "suspended" });
        expect(suspended.reader).toEqual(suspended.direct);
        expect(suspended.reader?.plans.status).toBe(403);
        const none = await asPerson({});
        expect(none.reader).toEqual(none.direct);
        expect(none.reader?.plans.status).toBe(200);
      });

      it("refuses a reader a provider kept once its run has ended", async () => {
        const caller = await authenticated(headers.owner ?? {});
        await readAs(caller, content =>
          content.findEntryById("aiw_notes", ids.note ?? "")
        );
        const kept = ai.state.kept.at(-1)?.content;
        const error = await kept
          ?.findEntryById("aiw_notes", ids.note ?? "")
          .then(
            () => undefined,
            (thrown: unknown) => thrown
          );
        expect(NextlyError.is(error) && error.code).toBe("FORBIDDEN");
      });

      describe("the run's caller, asked again before each read", () => {
        /** A new key of the owner's on `roleId`, so no other case shares it. */
        async function freshKey(name: string, roleId = ids.narrowRole ?? "") {
          const made = await t
            .getService("apiKeyService")
            .createApiKey(ids.owner ?? "", {
              name,
              tokenType: "role-based",
              roleId,
              expiresIn: "unlimited",
            });
          return {
            id: String(made.meta.id),
            prefix: made.meta.keyPrefix,
            raw: made.key,
            headers: { authorization: `Bearer ${made.key}` },
          };
        }

        const revoke = (keyId: string) =>
          t.getService("apiKeyService").revokeApiKey(keyId, ids.owner ?? "");

        /** The key's role column pointed at `roleId`, as a changed key would read. */
        async function pointKeyAt(keyId: string, roleId: string) {
          const { apiKeys } = getDialectTables(
            t.adapter.getCapabilities().dialect
          );
          const db = t.adapter.getDrizzle() as unknown as {
            update(table: unknown): {
              set(values: Record<string, unknown>): {
                where(condition: unknown): Promise<unknown>;
              };
            };
          };
          await db.update(apiKeys).set({ roleId }).where(eq(apiKeys.id, keyId));
        }

        type Attempt =
          | { ok: true; value: unknown }
          | { ok: false; error: unknown };

        async function attempt(work: Promise<unknown>): Promise<Attempt> {
          try {
            return { ok: true, value: await work };
          } catch (error) {
            return { ok: false, error };
          }
        }

        /** One read, `between`, then the same read again, all in one run. */
        async function readTwice(
          caller: AuthContext,
          between: () => Promise<unknown>
        ) {
          return readAs(caller, async content => {
            const read = () =>
              attempt(content.findEntryById("aiw_notes", ids.note ?? ""));
            const first = await read();
            await between();
            return { first, second: await read() };
          });
        }

        /**
         * Refused as the caller is told it: one coarse answer whatever the
         * cause, naming no key, person or reason; the cause only in the
         * record.
         */
        function expectRefused(
          outcome: Attempt,
          cause: string,
          private_: readonly string[]
        ) {
          expect(outcome.ok).toBe(false);
          const error = (outcome as { error: unknown }).error;
          if (!NextlyError.is(error)) throw error;
          expect(error.code).toBe("AUTH_REQUIRED");
          expect(error.logContext?.cause).toBe(cause);
          const told = JSON.stringify({
            code: error.code,
            message: error.message,
            publicMessage: error.publicMessage,
            publicData: error.publicData ?? null,
          });
          for (const detail of [...private_, cause, "revoked", "expired"]) {
            expect(told).not.toContain(detail);
          }
        }

        it("refuses a run's second read once its key is revoked between the two", async () => {
          const key = await freshKey("revoked mid-run");
          const caller = await authenticated(key.headers);
          const { first, second } = await readTwice(caller, () =>
            revoke(key.id)
          );
          expect(first.ok).toBe(true);
          expectRefused(second, "key-revoked", [
            key.id,
            key.prefix,
            ids.owner ?? "",
          ]);
        });

        /**
         * Replay `captured` as a job's retry would, the provider reading once:
         * whether the provider was asked at all, and how the run ended.
         */
        async function replay(captured: AuthContext) {
          const asked = ai.state.kept.length;
          const out = reading(content =>
            attempt(content.findEntryById("aiw_notes", ids.note ?? ""))
          );
          const run = await attempt(
            aiService().run(captured, {
              task: { owner: READ.owner, name: READ.name },
              input: {},
            })
          );
          return {
            run,
            read: out.answer,
            providerAsked: ai.state.kept.length > asked,
          };
        }

        it("refuses a captured key caller's replay once the key is revoked after the capture, asking no provider", async () => {
          const key = await freshKey("revoked before replay");
          const live = await authenticated(key.headers);
          // As a job keeps it between attempts: captured, stored, read back.
          const captured = JSON.parse(
            JSON.stringify(captureAICaller(live))
          ) as AuthContext;
          // Control: the replay reads while the key stands.
          const standing = await replay(captured);
          expect(standing.run.ok).toBe(true);
          expect(standing.read?.ok).toBe(true);
          await revoke(key.id);
          const refused = await replay(captured);
          expect(refused.providerAsked).toBe(false);
          expectRefused(refused.run, "key-revoked", [key.id, ids.owner ?? ""]);
        });

        it("refuses a key whose expiry passes between two reads", async () => {
          const key = await freshKey("expired mid-run");
          const caller = await authenticated(key.headers);
          const { apiKeys } = getDialectTables(
            t.adapter.getCapabilities().dialect
          );
          const db = t.adapter.getDrizzle() as unknown as {
            update(table: unknown): {
              set(values: Record<string, unknown>): {
                where(condition: unknown): Promise<unknown>;
              };
            };
          };
          const { first, second } = await readTwice(caller, () =>
            db
              .update(apiKeys)
              .set({ expiresAt: new Date(Date.now() - 60_000) })
              .where(eq(apiKeys.id, key.id))
          );
          expect(first.ok).toBe(true);
          expectRefused(second, "key-expired", [key.id]);
        });

        it("refuses a session run's second read once the person is deactivated between the two", async () => {
          const person = await personIn(t, "deactivated", ids.ownerRole ?? "");
          const caller = await authenticated(
            await sessionCookie(person, "deactivated", [ids.ownerRole ?? ""])
          );
          const { first, second } = await readTwice(caller, () =>
            t.nextly.users.update({
              id: person,
              data: { isActive: false },
            } as never)
          );
          expect(first.ok).toBe(true);
          expectRefused(second, "account-inactive", [
            person,
            "deactivated@aiw.test",
          ]);
        });

        it("refuses a captured session caller's replay once the person is deactivated after the capture", async () => {
          const person = await personIn(t, "gone", ids.ownerRole ?? "");
          const live = await authenticated(
            await sessionCookie(person, "gone", [ids.ownerRole ?? ""])
          );
          const captured = JSON.parse(
            JSON.stringify(captureAICaller(live))
          ) as AuthContext;
          await t.nextly.users.update({
            id: person,
            data: { isActive: false },
          } as never);
          const replayed = await replay(captured);
          expect(replayed.providerAsked).toBe(false);
          expectRefused(replayed.run, "account-inactive", [person]);
        });

        it("refuses a full-access key's run once its creator's roles change between two reads", async () => {
          const maker = await personIn(t, "regraded", ids.narrowRole ?? "");
          const made = await t.getService("apiKeyService").createApiKey(maker, {
            name: "regraded maker's key",
            tokenType: "full-access",
            expiresIn: "unlimited",
          });
          const caller = await authenticated({
            authorization: `Bearer ${made.key}`,
          });
          const { first, second } = await readTwice(caller, () =>
            new ServiceContainer(t.adapter).userRoles.assignRoleToUser(
              maker,
              ids.ownerRole ?? ""
            )
          );
          expect(first.ok).toBe(true);
          expectRefused(second, "key-changed", [String(made.meta.id), maker]);
        });

        it("refuses a key run's second read once the key's creator is deactivated between the two", async () => {
          const maker = await personIn(t, "maker", ids.ownerRole ?? "");
          const made = await t.getService("apiKeyService").createApiKey(maker, {
            name: "maker's key",
            tokenType: "role-based",
            roleId: ids.narrowRole ?? "",
            expiresIn: "unlimited",
          });
          const caller = await authenticated({
            authorization: `Bearer ${made.key}`,
          });
          const { first, second } = await readTwice(caller, () =>
            t.nextly.users.update({
              id: maker,
              data: { isActive: false },
            } as never)
          );
          expect(first.ok).toBe(true);
          expectRefused(second, "account-inactive", [
            maker,
            String(made.meta.id),
          ]);
        });

        it("refuses a run's second read once the key's role is changed between the two, even to a wider one", async () => {
          const key = await freshKey("role changed mid-run");
          const caller = await authenticated(key.headers);
          const { first, second } = await readTwice(caller, () =>
            pointKeyAt(key.id, ids.ownerRole ?? "")
          );
          expect(first.ok).toBe(true);
          expectRefused(second, "key-changed", [key.id]);
        });

        it("refuses a run's second read once the key's role grants change between the two", async () => {
          const role = await roleWith(t, "aiw_shifting", [
            "use-ai",
            "read-aiw_notes",
          ]);
          const key = await freshKey("grants changed mid-run", role);
          const caller = await authenticated(key.headers);
          const { first, second } = await readTwice(caller, async () =>
            t.nextly.roles.setPermissions({
              roleId: role,
              permissionIds: await permissionIds(t, [
                "use-ai",
                "read-aiw_notes",
                "read-aiw_private",
              ]),
            })
          );
          expect(first.ok).toBe(true);
          expectRefused(second, "key-changed", [key.id]);
        });

        it("refuses a read, or the run before the provider, when the key's standing can't be read, rather than going on with what was captured", async () => {
          const key = await freshKey("unreadable standing");
          const caller = await authenticated(key.headers);
          const keys = t.getService("apiKeyService");
          const real = keys.keyStandingById.bind(keys);
          // Core's own check before the provider reads the key; the read's
          // check then fails.
          let asks = 0;
          const lookup = vi
            .spyOn(keys, "keyStandingById")
            .mockImplementation(async keyId => {
              asks += 1;
              if (asks === 1) return real(keyId);
              throw new Error("connection reset");
            });
          try {
            const outcome = await readAs(caller, content =>
              attempt(content.findEntryById("aiw_notes", ids.note ?? ""))
            );
            expect(asks).toBe(2);
            expectRefused(outcome, "standing-unreadable", [
              key.id,
              "connection reset",
            ]);
            // Failing from the first ask, the run never reaches the provider.
            lookup.mockRejectedValue(new Error("connection reset"));
            const refused = await replay(caller);
            expect(refused.providerAsked).toBe(false);
            expectRefused(refused.run, "standing-unreadable", [
              key.id,
              "connection reset",
            ]);
          } finally {
            lookup.mockRestore();
          }
        });

        it("offers the provider the same check as recheckCaller: it holds while the key stands, refuses once it is revoked, and refuses after the run ends", async () => {
          const key = await freshKey("rechecked by the provider");
          const caller = await authenticated(key.headers);
          const out: { before?: Attempt; after?: Attempt } = {};
          ai.state.reading = async request => {
            const recheck = () =>
              attempt(
                request.recheckCaller?.() ??
                  Promise.reject(new Error("the request has no recheckCaller"))
              );
            out.before = await recheck();
            await revoke(key.id);
            out.after = await recheck();
            return {};
          };
          await aiService().run(caller, {
            task: { owner: READ.owner, name: READ.name },
            input: {},
          });
          expect(out.before).toEqual({ ok: true, value: undefined });
          expectRefused(out.after ?? { ok: true, value: null }, "key-revoked", [
            key.id,
          ]);

          // A session run's check, kept past the run's end, refuses too.
          const owner = await authenticated(headers.owner ?? {});
          ai.state.reading = async request =>
            (await attempt(request.recheckCaller?.() ?? Promise.reject())).ok;
          await aiService().run(owner, {
            task: { owner: READ.owner, name: READ.name },
            input: {},
          });
          const kept = ai.state.kept.at(-1);
          const ended = await attempt(
            kept?.recheckCaller?.() ?? Promise.resolve("no recheckCaller")
          );
          expect(ended.ok).toBe(false);
          const error = (ended as { error: unknown }).error;
          expect(NextlyError.is(error) && error.code).toBe("FORBIDDEN");
        });

        describe("a Direct API run made for an API key, named by apiKeyId", () => {
          const task = { owner: READ.owner, name: READ.name };

          /** Run through the Direct API as the owner with `actor`, reading twice. */
          async function directRun(
            actor: ReturnType<typeof apiKeyScope>,
            apiKeyId: string | undefined,
            between: () => Promise<unknown> = async () => undefined
          ) {
            const asked = ai.state.kept.length;
            const reads: Attempt[] = [];
            ai.state.reading = async request => {
              const read = () =>
                attempt(
                  request.content?.findEntryById("aiw_notes", ids.note ?? "") ??
                    Promise.reject(new Error("no reader"))
                );
              reads.push(await read());
              await between();
              reads.push(await read());
              return {};
            };
            const run = await attempt(
              t.nextly.ai.run({
                user: { id: ids.owner ?? "" },
                actor,
                ...(apiKeyId === undefined ? {} : { apiKeyId }),
                task,
                input: {},
              })
            );
            return { run, reads, providerAsked: ai.state.kept.length > asked };
          }

          it("refuses a run whose key scope names no key, in plain words naming apiKeyId, before the provider is asked", async () => {
            const key = await freshKey("direct, unnamed");
            const scope = apiKeyScopeFrom(await authenticated(key.headers));
            const { run, providerAsked } = await directRun(scope, undefined);
            expect(run.ok).toBe(false);
            const error = (run as { error: unknown }).error;
            if (!NextlyError.is(error)) throw error;
            expect(error.code).toBe("VALIDATION_ERROR");
            expect(error.publicData).toMatchObject({
              errors: [{ path: "apiKeyId", code: "API_KEY_ID_REQUIRED" }],
            });
            expect(providerAsked).toBe(false);
          });

          it("refuses a key id that is another person's key, and the scope's own key once its grants changed since the scope was made", async () => {
            const own = await freshKey("direct, own");
            const scope = apiKeyScopeFrom(await authenticated(own.headers));
            const other = await personIn(t, "otherkey", ids.ownerRole ?? "");
            const theirs = await t
              .getService("apiKeyService")
              .createApiKey(other, {
                name: "someone else's key",
                tokenType: "role-based",
                roleId: ids.narrowRole ?? "",
                expiresIn: "unlimited",
              });
            const anotherPersons = await directRun(
              scope,
              String(theirs.meta.id)
            );
            expect(anotherPersons.providerAsked).toBe(false);
            expectRefused(anotherPersons.run, "key-mismatch", [
              String(theirs.meta.id),
              other,
            ]);

            // The scope's own key, its role changed after the scope was made.
            await pointKeyAt(own.id, ids.ownerRole ?? "");
            const changed = await directRun(scope, own.id);
            expect(changed.providerAsked).toBe(false);
            expectRefused(changed.run, "key-changed", [own.id]);
          });

          it("refuses one key's scope naming another key of the same person, role and grants, before the provider is asked, so revoking the first can't be outlived", async () => {
            const first = await freshKey("direct, the scope's own key");
            const alike = await freshKey("direct, a key alike");
            const scope = apiKeyScopeFrom(await authenticated(first.headers));
            const { run, reads, providerAsked } = await directRun(
              scope,
              alike.id,
              () => revoke(first.id)
            );
            expect(providerAsked).toBe(false);
            expect(reads).toEqual([]);
            expectRefused(run, "key-mismatch", [
              first.id,
              alike.id,
              first.prefix,
            ]);
          });

          it("refuses a key scope built by hand, even a copy of a real one naming its own key, before the provider is asked", async () => {
            const key = await freshKey("direct, copied scope");
            const scope = apiKeyScopeFrom(await authenticated(key.headers));
            // The same grants and roles, field for field, in an object no key
            // authentication made.
            const copied = await directRun({ ...scope }, key.id);
            expect(copied.providerAsked).toBe(false);
            expectRefused(copied.run, "key-mismatch", [key.id]);

            const narrower = apiKeyScope([
              { slug: "use-ai", action: "use", resource: "ai" },
              { slug: "read-aiw_notes", action: "read", resource: "aiw_notes" },
            ]);
            const handBuilt = await directRun(narrower, key.id);
            expect(handBuilt.providerAsked).toBe(false);
            expectRefused(handBuilt.run, "key-mismatch", [key.id]);
          });

          /**
           * The scope and id `nextly.access.checkApiKey` answers for a key, as
           * a site's own route authenticates one.
           */
          async function checkedKey(raw: string) {
            const checked = await t.nextly.access.checkApiKey({ rawKey: raw });
            if (!checked.valid || checked.actor === undefined) {
              throw new Error("checkApiKey did not accept the key");
            }
            return { actor: checked.actor, apiKeyId: checked.apiKeyId };
          }

          it("runs a checkApiKey scope named by the key id checkApiKey returns with it", async () => {
            const key = await freshKey("checked, own id");
            const checked = await checkedKey(key.raw);
            expect(checked.apiKeyId).toBe(key.id);
            expect(scopeKeyId(checked.actor)).toBe(key.id);
            const { run, reads } = await directRun(
              checked.actor,
              checked.apiKeyId
            );
            expect(run.ok).toBe(true);
            expect(reads.map(read => read.ok)).toEqual([true, true]);
          });

          it("refuses a checkApiKey scope named by another key's id, though it runs with its own", async () => {
            const key = await freshKey("checked, named by another");
            const alike = await freshKey("checked, the other key");
            const checked = await checkedKey(key.raw);
            // CONTROL: the scope runs with the id it came with.
            const own = await directRun(checked.actor, checked.apiKeyId);
            expect(own.run.ok).toBe(true);
            const other = await directRun(checked.actor, alike.id);
            expect(other.providerAsked).toBe(false);
            expectRefused(other.run, "key-mismatch", [key.id, alike.id]);
          });

          it("refuses a checkApiKey scope's next read once its key is revoked mid-run", async () => {
            const key = await freshKey("checked, revoked mid-run");
            const checked = await checkedKey(key.raw);
            const { run, reads } = await directRun(
              checked.actor,
              checked.apiKeyId,
              () => revoke(key.id)
            );
            expect(run.ok).toBe(true);
            expect(reads[0]?.ok).toBe(true);
            expectRefused(
              reads[1] ?? { ok: true, value: null },
              "key-revoked",
              [key.id, key.prefix]
            );
          });

          it("runs a key's own scope named by its own id while a key alike stands, and refuses the next read once that key is revoked mid-run", async () => {
            const first = await freshKey(
              "direct, revoked while one alike stands"
            );
            const alike = await freshKey("direct, still standing");
            const scope = apiKeyScopeFrom(await authenticated(first.headers));
            const { run, reads } = await directRun(scope, first.id, () =>
              revoke(first.id)
            );
            expect(run.ok).toBe(true);
            expect(reads[0]?.ok).toBe(true);
            expectRefused(
              reads[1] ?? { ok: true, value: null },
              "key-revoked",
              [first.id, alike.id]
            );
            // CONTROL: the key alike still stands, and runs on its own scope.
            const its = await directRun(
              apiKeyScopeFrom(await authenticated(alike.headers)),
              alike.id
            );
            expect(its.run.ok).toBe(true);
            expect(its.reads.map(read => read.ok)).toEqual([true, true]);
          });

          it("runs a key that matches its scope, then asks again by its id: revoked mid-run, the next read refuses", async () => {
            const key = await freshKey("direct, matching");
            const scope = apiKeyScopeFrom(await authenticated(key.headers));
            const { run, reads } = await directRun(scope, key.id, () =>
              revoke(key.id)
            );
            expect(run.ok).toBe(true);
            expect(reads[0]?.ok).toBe(true);
            expectRefused(
              reads[1] ?? { ok: true, value: null },
              "key-revoked",
              [key.id]
            );
          });
        });
      });
    }
  );
}
