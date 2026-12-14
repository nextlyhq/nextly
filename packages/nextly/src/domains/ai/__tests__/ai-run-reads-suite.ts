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
 * the same caller's REST request is sent beside it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  type AuthContext,
  requireAuthentication,
} from "../../../auth/middleware/index";
import { defineCollection, defineSingle, text } from "../../../config";
import { NextlyError } from "../../../errors/nextly-error";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";
import type {
  AIProvider,
  AIProviderRunRequest,
  AIRunContentReader,
  AITaskRef,
} from "../ai-contract";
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

const SITE = defineSingle({
  slug: "aiw_site",
  fields: [
    text({ name: "motto" }),
    text({ name: "internal", access: { read: updaterOnly("aiw_site") } }),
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
  headers: Record<string, string>
): Promise<Answer> {
  const res = await createDynamicHandlers().GET(
    new Request(`${ORIGIN}/api/${segments.join("/")}`, {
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
          collections: [NOTES, PRIVATE, TENANTED],
          singles: [SITE],
          seedPublic: true,
          plugins: [ai.plugin],
        });
        recordAITasks([READ]);
        // The site's first account is its super admin; everyone after holds
        // only the roles they are given.
        await t.nextly.users.create({
          email: "root@aiw.test",
          password: "Password123!",
          data: { name: "root", isActive: true },
        });
        const ownerRole = await roleWith(t, "aiw_owner", [
          "use-ai",
          "read-aiw_notes",
          "update-aiw_notes",
          "read-aiw_private",
          "read-aiw_site",
          "update-aiw_site",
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
        ]);
        const owner = await personIn(t, "owner", ownerRole);
        const tenant = await personIn(t, "tenant", tenantRole);
        const made = await t.getService("apiKeyService").createApiKey(owner, {
          name: "narrow key",
          tokenType: "role-based",
          roleId: narrowRole,
          expiresIn: "unlimited",
        });
        headers.key = { authorization: `Bearer ${made.key}` };
        headers.owner = await sessionCookie(owner, "owner", [ownerRole]);
        headers.tenantA = await sessionCookie(tenant, "tenant", [tenantRole], {
          tenant: "a",
        });
        // The same person, signed in with no tenant claim.
        headers.unclaimed = await sessionCookie(tenant, "tenant", [tenantRole]);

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
        await t.nextly.updateSingle({
          overrideAccess: true,
          slug: "aiw_site",
          data: { motto: "m", internal: "i", _overwrite: true },
        } as never);
      }, 180_000);

      afterAll(async () => {
        recordAITasks([]);
        await t?.destroy();
      });

      /** Run the task as `caller`, reading through the reader it is handed. */
      async function readAs<T>(
        caller: AuthContext,
        read: (content: AIRunContentReader) => Promise<T>
      ): Promise<T> {
        let answer: T | undefined;
        ai.state.reading = async request => {
          if (request.content === undefined) throw new Error("no reader");
          answer = await read(request.content);
          return {};
        };
        await aiService().run(caller, {
          task: { owner: READ.owner, name: READ.name },
          input: {},
        });
        return answer as T;
      }

      /** Each read, by the reader and by REST, for `who`. */
      async function bothWays(who: string, caller?: AuthContext) {
        const as = caller ?? (await authenticated(headers[who] ?? {}));
        const h = headers[who] ?? {};
        const entry = (collection: string, id: string) =>
          ["collections", collection, "entries", id] as string[];
        const reader = await readAs(as, async content => ({
          note: await fromReader(
            content.findEntryById("aiw_notes", ids.note ?? "")
          ),
          private: await fromReader(
            content.findEntryById("aiw_private", ids.private ?? "")
          ),
          notes: readerItems(
            await fromReader(content.listEntries("aiw_notes"))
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
          site: await fromReader(content.findSingle("aiw_site")),
        }));
        const rest = {
          note: await fromRest(entry("aiw_notes", ids.note ?? ""), h),
          private: await fromRest(entry("aiw_private", ids.private ?? ""), h),
          notes: restItems(
            await fromRest(["collections", "aiw_notes", "entries"], h)
          ),
          tenantA: await fromRest(entry("aiw_tenanted", ids.tenantA ?? ""), h),
          tenantB: await fromRest(entry("aiw_tenanted", ids.tenantB ?? ""), h),
          tenanted: restItems(
            await fromRest(["collections", "aiw_tenanted", "entries"], h)
          ),
          site: await fromRest(["singles", "aiw_site"], h),
        };
        return { reader, rest };
      }

      /** Which fields a read answered with, or its refusal's status. */
      const fieldsOf = (answer: Answer) =>
        answer.status === 200
          ? Object.keys(answer.body as object).sort()
          : answer.status;

      it("reads a session as itself: the owner reads the field, the entry and the Single's field, as their REST read does", async () => {
        const { reader, rest } = await bothWays("owner");
        expect(reader).toEqual(rest);
        expect((reader.note.body as { secret?: string }).secret).toBe("s");
        expect(reader.private.status).toBe(200);
        expect((reader.site.body as { internal?: string }).internal).toBe("i");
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

      it("judges a row rule on the caller's token claim: another tenant's entry is refused, as REST refuses it", async () => {
        const { reader, rest } = await bothWays("tenantA");
        expect(reader).toEqual(rest);
        expect((reader.tenantA.body as { title?: string }).title).toBe("ta");
        expect(reader.tenantB.status).not.toBe(200);
        expect(
          (reader.tenanted.body as Array<{ title: string }>).map(e => e.title)
        ).toEqual(["ta"]);
      });

      it("refuses a claim-based rule where the caller's token carries no claim, never reading as anyone wider", async () => {
        const { reader, rest } = await bothWays("unclaimed");
        expect(reader).toEqual(rest);
        expect(reader.tenantA.status).not.toBe(200);
        expect(reader.tenantB.status).not.toBe(200);
        expect(
          reader.tenanted.status === 200 ? reader.tenanted.body : []
        ).toEqual([]);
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
    }
  );
}
