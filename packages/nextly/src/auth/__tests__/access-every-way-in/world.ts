/**
 * One booted instance holding every target, caller and rule the access table
 * names, shared by all of the table's rows on one dialect.
 *
 * Every caller is real: users and roles in the database, a signed session
 * cookie, API keys minted by the key service, and a plugin-defined person
 * resolved by its plugin. Each way in authenticates them as it would a real
 * request, so a row reaches the decision through the same steps a site's
 * caller does.
 */
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  defineCollection,
  defineSingle,
  relationship,
  text,
  upload,
} from "../../../config";
import { getDialectTables } from "../../../database/index";
import { container } from "../../../di/container";
import { PUBLIC_ROLE_SLUG } from "../../../domains/auth/services/public-role";
import type { EmailTemplateService } from "../../../domains/email/services/email-template-service";
import { getWidget, registerWidget } from "../../../domains/widgets/registry";
import type { RateLimitStore } from "../../../middleware/rate-limit";
import type { Principal } from "../../../plugins/principals/types";
import type { PluginRouteContext } from "../../../plugins/routes/route-types";
import type { PluginEmailTemplate } from "../../../plugins/contributions";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { clearRegistryRowCache } from "../../../domains/dynamic-collections/services/collection-row-cache";
import {
  publishDeclaredEntities,
  restoreDeclaredEntities,
} from "../../../domains/dynamic-collections/services/removed-from-code-writes";
import { ServiceContainer } from "../../../services/index";
import type { AuthenticatedScope } from "../../authenticated-scope";
import { apiKeyScopeFrom } from "../../authenticated-scope";
import { requireAuthentication } from "../../middleware/index";

import { refusalFromError } from "./refusals";
import {
  ENTRY_ACTIONS,
  CALLERS,
  FILTERED_WRITES,
  isFilterRule,
  RULES,
  TARGETS,
  WRITING_DOORS,
  publicHolds,
  type Action,
  type Caller,
  type Rule,
  type Setup,
  type Target,
} from "./table";

export const ORIGIN = "http://localhost";

/**
 * Each set of targets the world holds, named by the setup that asks it. A
 * `public` row asks targets of its own, on which the Public role is granted
 * `PUBLIC_HOLDS`, so that grant never reaches the targets every other setup
 * asks; `no-service` and `bound` ask `service`'s.
 */
const TARGET_SETS = ["service", "public", "closed", "departed"] as const;
type TargetSet = (typeof TARGET_SETS)[number];

/**
 * A `closed` row asks collections of its own, marked closed to super-admin,
 * so the mark never reaches the targets every other setup asks.
 */
const setOf = (setup: Setup): TargetSet =>
  setup === "public" || setup === "closed" || setup === "departed"
    ? setup
    : "service";

/** What a set's slugs start with, so no slug names a target of two sets. */
const prefixOf = (setup: Setup) =>
  ({ service: "", public: "p", closed: "x", departed: "o" })[setOf(setup)];

/** The sets with Singles: a Single cannot be closed, so `closed` has none. */
const SINGLE_SETS: readonly TargetSet[] = TARGET_SETS.filter(
  set => set !== "closed"
);

/** The slug of the collection, and of the Single, declaring `rule`. */
export const collectionOf = (rule: Rule, setup: Setup) =>
  `${prefixOf(setup)}c_${rule.replace(/-/g, "_")}`;
export const singleOf = (rule: Rule, setup: Setup) =>
  `${prefixOf(setup)}s_${rule.replace(/-/g, "_")}`;
/** The slug of the Single with a status that declares `rule`. */
export const pubSingleOf = (rule: Rule, setup: Setup) =>
  `${prefixOf(setup)}s_pub_${rule.replace(/-/g, "_")}`;
/** The slug of the collection whose relationships a setup's rows populate. */
export const refsOf = (setup: Setup) =>
  `${prefixOf(setup)}${prefixOf(setup) ? "_" : ""}refs`;

/**
 * The filter a `list` and a `count` ask with: it matches the two published
 * rows of a rule collection, the probe every read asks for and one other, so
 * the answer says which of them were returned.
 */
export const PROBES_WHERE = { slug: { in: ["probe", "probe-other"] } };

/**
 * A list's or a count's answer from what it read: `A` for both probes, `M`
 * for the probe alone, which is what a rule's filter allows, and `R` for
 * neither. Anything else is recorded as it came back.
 */
export function probesRead(read: readonly unknown[] | number): string {
  if (typeof read === "number") {
    if (read === 2) return "A";
    if (read === 1) return "M";
    return read === 0 ? "R" : `=${read}`;
  }
  const probe = read.includes("probe");
  const other = read.includes("probe-other");
  if (probe && other) return "A";
  if (probe) return "M";
  return other ? "=probe-other" : "R";
}
/**
 * The filter the filter rule kinds answer with: it matches the probe entry and
 * the rows a filtered write acts on, and not `probe-other` or a filtered
 * write's twin outside it, so a door that applies it returns the probe and
 * withholds the other, and changes the one entry and refuses the other. On a
 * field every caller may read, so no check on hidden fields comes into it.
 */
const PROBE_FILTER = { team: { equals: "probe" } };

/** The `team` of the rows the filter rule kinds match, and of those they do not. */
const INSIDE = "probe";
const OUTSIDE = "other";

/** The relationship on `refs` that points at `rule`'s collection. */
export const relationOf = (rule: Rule) => `to_${rule.replace(/-/g, "_")}`;

/**
 * The two kinds of plugin-defined person: the `principal` caller is a member,
 * `principal-other` a guest. Each is resolved from a header of its own.
 */
const PEOPLE = {
  principal: {
    name: "member",
    kind: "members:member",
    header: "x-member",
    id: "m1",
  },
  "principal-other": {
    name: "guest",
    kind: "members:guest",
    header: "x-guest",
    id: "g1",
  },
} as const;
const MEMBER_KIND = PEOPLE.principal.kind;

type RuleContext = {
  user?: { id?: unknown } | null;
  roles?: readonly string[];
  permissions?: readonly string[];
  principal?: { kind?: string } | null;
  collection?: string;
  operation?: string;
};
type RuleFn = (ctx: RuleContext) => unknown;

/** The rule each `rule` kind declares, for one action. */
const RULE_BODIES: Record<Rule, boolean | RuleFn | undefined> = {
  none: undefined,
  "other-operation": undefined,
  true: true,
  false: false,
  "returns-true": () => true,
  "returns-false": () => false,
  "returns-null": () => null,
  "returns-undefined": () => undefined,
  "returns-string": () => "yes",
  throws: () => {
    throw new Error("the rule failed");
  },
  "async-true": async () => true,
  "async-false": async () => false,
  "async-throws": async () => {
    throw new Error("the rule failed");
  },
  "role-name": ({ roles }) => (roles ?? []).includes("editor"),
  "permission-spelling": ({ permissions, collection, operation }) =>
    (permissions ?? []).includes(`${collection}:${operation}`),
  "role-screen-spelling": ({ permissions, collection, operation }) =>
    (permissions ?? []).includes(`${operation}-${collection}`),
  "principal-kind": ({ principal }) => principal?.kind === MEMBER_KIND,
  "user-is-key-maker": ({ user }) =>
    keyMaker.id !== undefined && user?.id === keyMaker.id,
  "publish-false": () => false,
  "returns-filter": () => PROBE_FILTER,
  "async-filter": async () => PROBE_FILTER,
  "returns-empty-in": () => ({ slug: { in: [] } }),
  "malformed-filter": () => ({ slug: { resembles: "probe" } }),
};

/**
 * The id of `user-with`, who made every key but the super-admin's, set once
 * the users are seeded. Rules run per request, after it is set.
 */
const keyMaker: { id?: string } = {};

const ruleBody = (rule: Rule) => RULE_BODIES[rule];

/**
 * The access object a `rule` kind declares on a target that is asked
 * `operations`.
 *
 * The collection is defined with the rule as a function and the boolean put
 * back afterwards, so each target is built the same way whatever the rule
 * kind; the config validator accepts a boolean for every rule, and the table
 * asks what each way in answers once a boolean reaches it.
 */
function accessFor(
  rule: Rule,
  operations: readonly string[]
): Record<string, unknown> | undefined {
  if (rule === "none") return undefined;
  if (rule === "other-operation") return { update: () => false };
  if (rule === "publish-false") {
    return { publish: () => false, unpublish: () => false };
  }
  const body = ruleBody(rule);
  return Object.fromEntries(
    operations.map(operation => [
      operation,
      typeof body === "boolean" ? () => body : body,
    ])
  );
}

function restoreBooleans(
  config: { access?: unknown },
  rule: Rule,
  operations: readonly string[]
): void {
  const body = ruleBody(rule);
  if (typeof body !== "boolean") return;
  config.access = Object.fromEntries(operations.map(op => [op, body]));
}

const COLLECTION_OPERATIONS = [
  "create",
  "read",
  "update",
  "delete",
  "publish",
  "unpublish",
] as const;
const SINGLE_OPERATIONS = ["read", "update"] as const;
const PUB_SINGLE_OPERATIONS = [
  "read",
  "update",
  "publish",
  "unpublish",
] as const;

function ruleCollections(setup: TargetSet) {
  return RULES.map(rule => {
    const config = defineCollection({
      slug: collectionOf(rule, setup),
      status: true,
      ...(setup === "closed" ? { closedToSuperAdmin: true } : {}),
      access: accessFor(rule, COLLECTION_OPERATIONS) as never,
      fields: [
        text({ name: "title" }),
        text({ name: "slug" }),
        text({ name: "team" }),
      ],
    });
    restoreBooleans(config, rule, COLLECTION_OPERATIONS);
    return config;
  });
}

function ruleSingles(setup: TargetSet) {
  const plain = RULES.map(rule => {
    const config = defineSingle({
      slug: singleOf(rule, setup),
      access: accessFor(rule, SINGLE_OPERATIONS) as never,
      fields: [text({ name: "headline" })],
    });
    restoreBooleans(config, rule, SINGLE_OPERATIONS);
    return config;
  });
  // The same rules on Singles with a draft and a published status, so a
  // publish and an unpublish each meet the rule for its own operation.
  const publishing = RULES.map(rule => {
    const config = defineSingle({
      slug: pubSingleOf(rule, setup),
      status: true,
      access: accessFor(rule, PUB_SINGLE_OPERATIONS) as never,
      fields: [text({ name: "headline" })],
    });
    restoreBooleans(config, rule, PUB_SINGLE_OPERATIONS);
    return config;
  });
  return [...plain, ...publishing];
}

/**
 * Points at one row of every rule collection of a set, one media row and one
 * user. Its read rule answers `true`, so boot seeding grants the Public role
 * its read.
 */
function refsCollection(setup: TargetSet) {
  return defineCollection({
    slug: refsOf(setup),
    access: { read: () => true },
    fields: [
      text({ name: "name" }),
      ...RULES.map(rule =>
        relationship({
          name: relationOf(rule),
          relationTo: collectionOf(rule, setup),
        })
      ),
      upload({ name: "picture", relationTo: "media" }),
      relationship({ name: "owner", relationTo: "users" }),
    ],
  });
}

/** What a probe route returns, so the outcome survives the HTTP round trip. */
async function outcome(work: () => Promise<unknown>): Promise<Response> {
  try {
    const result = await work();
    // A list or a count answers which probe rows were among what it read.
    return Response.json(
      typeof result === "string" ? { ok: true, read: result } : { ok: true }
    );
  } catch (error) {
    // What the call threw, read the one way every door reads a thrown
    // refusal, and handed back whole.
    return Response.json({ ok: false, refusal: refusalFromError(error) });
  }
}

/** The ids each way in writes to, by collection. */
export interface Seeded {
  /** A published row every read asks for, with slug `probe`. */
  readId: string;
  /**
   * A published row with slug `probe-other`, which the filter rule kinds do
   * not match, so a list shows whether a door applied the filter.
   */
  otherId: string;
  /** A draft row every update rewrites. */
  updateId: string;
  /**
   * A row of its own for each door, caller and action that consumes one: a
   * delete, a publish (from a draft) and an unpublish (from a published row).
   * Inside the filter the filter rule kinds answer with; where the rule
   * answers a filtered write with one, also its twin outside it, under
   * {@link outsideKey}.
   */
  own: Map<string, string>;
}

export const ownKey = (door: string, caller: Caller, action: Action) =>
  `${door} ${caller} ${action}`;

/** The key of a row's twin outside the filter, beside its {@link ownKey}. */
export const outsideKey = (door: string, caller: Caller, action: Action) =>
  `${ownKey(door, caller, action)} outside`;

/**
 * A plugin call as `opts`, for the action a probe route names.
 *
 * Shared by the staff, public and member routes, so the three differ only in
 * who the call is made as.
 */
type Collections = PluginRouteContext["services"]["collections"];
type Opts = Record<string, unknown>;

/** The plugin service call each action is, on `slug` and row `id`. */
const SERVICE_CALLS: Record<
  Action,
  (c: Collections, slug: string, id: string, opts: Opts) => Promise<unknown>
> = {
  read: (c, slug, id, opts) => c.findEntryById(slug, id, opts),
  create: (c, slug, _id, opts) => c.createEntry(slug, { title: "made" }, opts),
  "new-pub": (c, slug, _id, opts) =>
    c.createEntry(slug, { title: "made", status: "published" }, opts),
  // Access is under test, not versions: every write overwrites.
  update: (c, slug, id, opts) =>
    c.updateEntry(slug, id, { title: "changed", _overwrite: true }, opts),
  delete: (c, slug, id, opts) => c.deleteEntry(slug, id, opts),
  publish: (c, slug, id, opts) =>
    c.updateEntry(slug, id, { status: "published", _overwrite: true }, opts),
  unpublish: (c, slug, id, opts) =>
    c.updateEntry(slug, id, { status: "draft", _overwrite: true }, opts),
  list: async (c, slug, _id, opts) =>
    probesRead(
      (await c.listEntries(slug, { where: PROBES_WHERE }, opts)).data.map(
        entry => entry.slug
      )
    ),
  count: async (c, slug, _id, opts) =>
    probesRead(await c.count(slug, { where: PROBES_WHERE }, opts)),
};

/**
 * A plugin call as `opts`, for the action a probe route names.
 *
 * Shared by the staff, public and person routes, so they differ only in who
 * the call is made as.
 */
function serviceCall(
  ctx: PluginRouteContext,
  params: Record<string, string>,
  query: URLSearchParams,
  opts: Opts
): Promise<unknown> {
  const call = SERVICE_CALLS[params.action as Action];
  return call(
    ctx.services.collections,
    params.slug,
    query.get("id") ?? "",
    opts
  );
}

function probePlugin() {
  // The gates serve `route` and `can`, which ask `service`'s targets alone.
  const gates = [
    ...RULES.flatMap(rule =>
      // A gate names one permission on one entry, so none is a list or a count.
      ENTRY_ACTIONS.map(action => ({
        slug: collectionOf(rule, "service"),
        action,
      }))
    ),
    ...RULES.flatMap(rule =>
      (["read", "update"] as const).map(action => ({
        slug: singleOf(rule, "service"),
        action,
      }))
    ),
    ...RULES.flatMap(rule =>
      (["publish", "unpublish"] as const).map(action => ({
        slug: pubSingleOf(rule, "service"),
        action,
      }))
    ),
    // Resources that are not entries, each gated by a permission alone.
    ...(["create", "update", "delete"] as const).map(action => ({
      slug: "users",
      action,
    })),
    ...["roles", "email-providers"].flatMap(slug =>
      (["read", "create", "update", "delete"] as const).map(action => ({
        slug,
        action,
      }))
    ),
    // The email deliveries are read only.
    { slug: "email-deliveries", action: "read" as const },
  ];
  return definePlugin({
    name: "probe",
    version: "1.0.0",
    nextly: ">=0.0.1",
    contributes: {
      routes: [
        ...gates.map(({ slug, action }) => ({
          method: "GET" as const,
          path: `/gate/${slug}/${action}`,
          requiredPermission: `${action}-${slug}`,
          handler: () => Response.json({ ok: true }),
        })),
        {
          method: "GET" as const,
          // The handler asks the caller's own access, which is what this
          // world measures.
          checksAccess: true as const,
          path: "/can/:slug/:action",
          handler: async (_req: Request, ctx: PluginRouteContext) => {
            const may: unknown = await ctx.caller?.can(
              ctx.params.action,
              ctx.params.slug
            );
            return Response.json({
              may: may === undefined ? "undefined" : may,
            });
          },
        },
        {
          method: "GET" as const,
          // The handler asks the caller's own access, which is what this
          // world measures.
          checksAccess: true as const,
          path: "/service/:slug/:action",
          handler: (req: Request, ctx: PluginRouteContext) =>
            outcome(() =>
              serviceCall(ctx, ctx.params, new URL(req.url).searchParams, {
                as: "user",
                user: ctx.user ?? undefined,
              })
            ),
        },
        {
          method: "GET" as const,
          path: "/public-service/:slug/:action",
          public: true,
          handler: (req: Request, ctx: PluginRouteContext) =>
            outcome(() =>
              serviceCall(ctx, ctx.params, new URL(req.url).searchParams, {
                as: "public",
              })
            ),
        },
        {
          method: "GET" as const,
          // The call a plugin makes when it names no caller and asks for no
          // trust: no options at all.
          path: "/default-service/:slug/:action",
          public: true,
          handler: (req: Request, ctx: PluginRouteContext) =>
            outcome(() =>
              serviceCall(ctx, ctx.params, new URL(req.url).searchParams, {})
            ),
        },
      ],
    },
  });
}

/**
 * The plugin that defines both kinds of person, and one route for each kind
 * that makes a service call as the person it serves.
 */
function membersPlugin() {
  const people = Object.values(PEOPLE);
  return definePlugin({
    name: "members",
    version: "1.0.0",
    nextly: ">=0.0.1",
    contributes: {
      principals: people.map(person => {
        const lookup = async (id: string) =>
          id === person.id ? { id, attributes: {} } : null;
        return {
          name: person.name,
          attributes: {},
          resolve: async (request: Request) => {
            const id = request.headers.get(person.header);
            return id ? lookup(id) : null;
          },
          lookup,
        };
      }),
      routes: people.map(person => ({
        method: "GET" as const,
        path: `/${person.name}-service/:slug/:action`,
        principal: { kind: person.kind },
        handler: (req: Request, ctx: PluginRouteContext) =>
          outcome(() =>
            serviceCall(ctx, ctx.params, new URL(req.url).searchParams, {
              principal: ctx.principal ?? undefined,
            })
          ),
      })),
    },
  } as never);
}

/** The path of the route that serves a person caller's kind. */
export function personRoute(caller: Caller): string | undefined {
  const person = PEOPLE[caller as keyof typeof PEOPLE];
  return person ? `/plugins/members/${person.name}-service` : undefined;
}

/** How each way in is handed one caller. */
export interface CallerHandle {
  /** REST and plugin route headers: a session cookie, a key, or nothing. */
  headers: Record<string, string>;
  /**
   * The user a Direct API or service call names, and the role it names, which
   * only `user-naming-super-admin` does.
   */
  user?: { id: string; role?: string };
  /** An API key's own scope, as REST authentication resolves it. */
  actor?: AuthenticatedScope;
  /** A plugin-defined person. */
  principal?: Principal;
}

export interface World {
  t: TestNextly;
  callers: Map<Caller, CallerHandle>;
  seeded: Map<string, Seeded>;
  /** The id of the one row of each `refsOf` collection, by its slug. */
  refIds: Map<string, string>;
  /**
   * The email template whose real records are read from each target the
   * `sample` door asks, by the target's slug.
   */
  sampleTemplates: Map<string, string>;
}

type Db = {
  insert: (table: unknown) => { values: (v: unknown) => Promise<unknown> };
};

/** The ids of every permission `keep` accepts, read page by page. */
async function permissionIds(t: TestNextly, keep: (slug: string) => boolean) {
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const found = await t.nextly.permissions.find({ limit: 100, page });
    ids.push(...found.items.filter(p => keep(p.slug)).map(p => String(p.id)));
    if (!found.meta.hasNext) return ids;
  }
}

/**
 * Every permission `user-with` and `custom-role` hold: all but users'. They
 * read email templates, so the `sample` door's answer is the target's read.
 * A departed plugin's targets among them, so a role holding their read is
 * refused by the departure alone.
 */
function heldByStaff(slug: string): boolean {
  return (
    /^(create|read|update|delete|publish|unpublish)-(x?c|oc|o?s)_/.test(slug) ||
    /^(create|read|update|delete)-(roles|email-providers)$/.test(slug) ||
    slug === "read-email-deliveries" ||
    slug === "read-email-templates" ||
    /^read-(x_|o_)?refs$/.test(slug) ||
    slug === "read-media"
  );
}

/** What `user-partial` holds: read, update and publish, and nothing else. */
function heldByPartial(slug: string): boolean {
  return (
    /^(read|update|publish)-(x?c|oc|o?s)_/.test(slug) ||
    /^(read|update)-(roles|email-providers)$/.test(slug) ||
    slug === "read-email-deliveries" ||
    slug === "read-email-templates" ||
    /^read-(x_|o_)?refs$/.test(slug) ||
    slug === "read-media"
  );
}

async function makeRole(
  t: TestNextly,
  slug: string,
  ids: string[],
  childRoleIds: string[] = []
) {
  const existing = (await t.nextly.roles.find({ limit: 100 })).items.find(
    role => role.slug === slug
  );
  if (existing) {
    await t.nextly.roles.setPermissions({
      roleId: String(existing.id),
      permissionIds: ids,
    });
    return String(existing.id);
  }
  const made = await t.nextly.roles.create({
    data: { name: slug, slug, permissionIds: ids, childRoleIds },
  });
  return String(made.item.id);
}

async function makeUser(t: TestNextly, name: string) {
  const made = await t.nextly.users.create({
    email: `${name}@access.test`,
    password: "Password123!",
    data: { name, isActive: true },
  });
  return String((made.item as { id: string | number }).id);
}

async function sessionCookie(userId: string, name: string, roleIds: string[]) {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${name}@access.test`,
      name,
      image: null,
      roleIds,
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  return `nextly_session=${token}`;
}

/** Authenticates `headers` exactly as a REST request would. */
async function authenticated(headers: Record<string, string>) {
  const auth = await requireAuthentication(
    new Request(`${ORIGIN}/api/me`, { headers })
  );
  if (auth instanceof Response || !("userId" in auth)) {
    throw new Error(`the caller did not authenticate: ${JSON.stringify(auth)}`);
  }
  return auth;
}

/**
 * `work` over `items`, `size` at a time, in order.
 *
 * In-memory SQLite has one connection, so its writes go one at a time; a
 * server takes several at once, which keeps the seeding of a few hundred rows
 * from dominating the run.
 */
async function inBatches<T, R>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(work))));
  }
  return out;
}

/** The callers that ask each set's targets: a set's own rows name no other. */
const CALLERS_OF: Record<TargetSet, readonly Caller[]> = {
  service: CALLERS,
  public: ["visitor"],
  closed: CALLERS,
  departed: CALLERS,
};

async function seedCollections(
  t: TestNextly,
  batch: number,
  setup: TargetSet
): Promise<Map<string, Seeded>> {
  const seeded = new Map<string, Seeded>();
  const create = async (
    collection: string,
    status: string,
    n: string,
    team: string = INSIDE
  ) => {
    const made = await t.nextly.create({
      collection,
      data: { title: n, slug: n, status, team },
    });
    return String((made.item as { id: string | number }).id);
  };
  for (const rule of RULES) {
    const slug = collectionOf(rule, setup);
    const keys = WRITING_DOORS.flatMap(door =>
      CALLERS_OF[setup].flatMap(caller =>
        (["delete", "publish", "unpublish"] as const).map(action =>
          ownKey(door, caller, action)
        )
      )
    );
    // An unpublish takes a published row back to a draft; the rest start as one.
    const ids = await inBatches(keys, batch, key =>
      create(
        slug,
        key.endsWith(" unpublish") ? "published" : "draft",
        key.replace(/ /g, "-")
      )
    );
    const own = new Map(keys.map((key, i) => [key, ids[i]]));
    // A filtered write asks a twin outside the filter too, for the filter
    // rule kinds alone: under any other rule it would answer as its twin does.
    if (isFilterRule(rule)) {
      const twins = WRITING_DOORS.flatMap(door =>
        CALLERS.flatMap(caller =>
          [...FILTERED_WRITES].map(action => outsideKey(door, caller, action))
        )
      );
      // An unpublish's twin starts published, as the entry it pairs with
      // does, so a refused unpublish that changed it would show.
      const twinIds = await inBatches(twins, batch, key =>
        create(
          slug,
          key.endsWith(" unpublish outside") ? "published" : "draft",
          key.replace(/ /g, "-"),
          OUTSIDE
        )
      );
      twins.forEach((key, i) => own.set(key, twinIds[i]));
    }
    seeded.set(slug, {
      readId: await create(slug, "published", "probe"),
      otherId: await create(slug, "published", "probe-other", OUTSIDE),
      updateId: await create(slug, "draft", "edited"),
      own,
    });
  }
  for (const rule of SINGLE_SETS.includes(setup) ? RULES : []) {
    // Seeded over whatever each Single holds.
    await t.nextly.updateSingle({
      slug: singleOf(rule, setup),
      data: { headline: "probe", _overwrite: true },
    });
    // Its status is set before each publish or unpublish is asked.
    await t.nextly.updateSingle({
      slug: pubSingleOf(rule, setup),
      data: { headline: "probe", status: "draft", _overwrite: true },
    });
  }
  return seeded;
}

interface SeededUser {
  id: string;
  roleIds: string[];
}

/**
 * The roles and users the callers are made from: the super-admin first (the
 * first user made is one), a role named `editor` and one named `reviewer`
 * holding the same permissions, and `chief`, which inherits super-admin.
 */
async function seedUsers(t: TestNextly) {
  // The harness ran the boot's seeding (`seedPublic`): every target's
  // permissions, the preset roles (`editor` among them, which `makeRole` below
  // takes over), the Public role and what boot grants it. Each step logs its
  // failure rather than throw, so `grantPublic` checks what the Public role
  // was left holding.
  const services = new ServiceContainer(t.adapter);
  const rootId = await makeUser(t, "root");
  const superAdminRole = (await services.roles.ensureSuperAdminRole()).id;

  const staffPermissions = await permissionIds(t, heldByStaff);
  const editorRole = await makeRole(t, "editor", staffPermissions);
  const reviewerRole = await makeRole(t, "reviewer", staffPermissions);
  const partialRole = await makeRole(
    t,
    "partial",
    await permissionIds(t, heldByPartial)
  );
  // A role must hold a permission of its own, and `read-refs` is one every
  // caller here can already exercise.
  const chiefRole = await makeRole(
    t,
    "chief",
    await permissionIds(t, slug => /^read-(x_|o_)?refs$/.test(slug)),
    [superAdminRole]
  );
  // `user-without` holds nothing on any target the table judges, but may read
  // `refs`, the row its relationships are populated through: its rule no
  // longer lets in a user without the permission, and without it every
  // population cell would answer for `refs` rather than for the related row.
  const refsReaderRole = await makeRole(
    t,
    "refs-reader",
    await permissionIds(t, slug => /^read-(x_|o_)?refs$/.test(slug))
  );

  const users: Record<string, SeededUser> = {
    root: { id: rootId, roleIds: [superAdminRole] },
  };
  for (const [name, roleId] of [
    ["with", editorRole],
    ["without", refsReaderRole],
    ["custom", reviewerRole],
    ["chief", chiefRole],
    ["partial", partialRole],
  ] as const) {
    const id = await makeUser(t, name);
    if (roleId) await services.userRoles.assignRoleToUser(id, roleId);
    users[name] = { id, roleIds: roleId ? [roleId] : [] };
  }
  return { users, reviewerRole, partialRole };
}

/** A permission's slug, as the role screen and the rules spell it. */
type Slug = string;

/** The slug of each target's permissions in a set, for a target declaring `rule`. */
const RESOURCE_OF: Record<Target, (rule: Rule, setup: TargetSet) => Slug> = {
  collection: collectionOf,
  // A related row is a row of a rule collection, judged by its permissions.
  related: collectionOf,
  single: singleOf,
  "single-pub": pubSingleOf,
  media: () => "media",
  users: () => "users",
  roles: () => "roles",
  providers: () => "email-providers",
  deliveries: () => "email-deliveries",
};

/** The actions that name a permission of their own. */
const PERMISSION_ACTIONS: readonly Action[] = [
  "read",
  "create",
  "update",
  "delete",
  "publish",
  "unpublish",
];

/**
 * Every permission the table says the Public role holds on a set's targets
 * (`publicHolds`), and the read of the set's `refs`, whose read rule answers
 * `true`: what boot seeding grants on `service`'s, and `PUBLIC_HOLDS` on
 * `public`'s.
 */
function publicPermissions(setup: TargetSet): Set<Slug> {
  const held = new Set<Slug>([`read-${refsOf(setup)}`]);
  // `closed` holds collections alone; its related rows are theirs.
  const targets: readonly Target[] =
    setup === "closed" ? ["collection", "related", "media"] : TARGETS;
  for (const target of targets) {
    for (const rule of RULES) {
      for (const action of PERMISSION_ACTIONS) {
        if (publicHolds(setup, target, rule, action)) {
          held.add(`${action}-${RESOURCE_OF[target](rule, setup)}`);
        }
      }
    }
  }
  return held;
}

/**
 * Grants the Public role what it holds on `public`'s targets, through the
 * role-permission writer the role screen's save reaches (`setRolePermissions`,
 * under the lock on the role's row), keeping every grant boot seeding made.
 *
 * Then checks that the role holds exactly what the table says it does on
 * every set: what boot seeding granted on `service`'s targets is the table's
 * model of it, so a model that drifts from the boot fails here rather than in
 * thousands of cells.
 */
async function grantPublic(t: TestNextly): Promise<void> {
  const role = (await t.nextly.roles.find({ limit: 100 })).items.find(
    found => found.slug === PUBLIC_ROLE_SLUG
  );
  if (!role) throw new Error("boot seeding made no Public role");
  const roleId = String(role.id);
  const holding = async () =>
    await t.nextly.roles.getPermissions({ id: roleId });
  // What boot seeding does not grant: `public`'s targets' permissions, and the
  // read of a departed plugin's targets, which its site published.
  const wanted = new Set([
    ...publicPermissions("public"),
    ...publicPermissions("departed"),
  ]);
  const ids = await permissionIds(t, slug => wanted.has(slug));
  if (ids.length !== wanted.size) {
    throw new Error(
      `only ${ids.length} of the ${wanted.size} permissions Public is granted exist`
    );
  }
  await t.nextly.roles.setPermissions({
    roleId,
    permissionIds: [
      ...new Set([...(await holding()).map(held => String(held.id)), ...ids]),
    ],
  });
  const held = new Set((await holding()).map(permission => permission.slug));
  const expected = new Set(
    TARGET_SETS.flatMap(set => [...publicPermissions(set)])
  );
  const missing = [...expected].filter(slug => !held.has(slug));
  const extra = [...held].filter(slug => !expected.has(slug));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `the Public role does not hold what the table says: missing ${JSON.stringify(missing)}, extra ${JSON.stringify(extra)}`
    );
  }
}

const SESSIONS: [Caller, string][] = [
  ["user-with", "with"],
  ["user-without", "without"],
  ["custom-role", "custom"],
  ["super-admin", "root"],
  ["super-admin-inherited", "chief"],
  ["user-partial", "partial"],
];

/** The headers each caller sends: a session cookie, a key, or neither. */
async function callerHeaders(t: TestNextly) {
  const { users, reviewerRole, partialRole } = await seedUsers(t);
  keyMaker.id = users.with.id;
  const keys = t.getService("apiKeyService");
  const mint = async (
    owner: string,
    tokenType: "read-only" | "full-access" | "role-based",
    roleId?: string
  ) => {
    const made = await keys.createApiKey(owner, {
      name: `${tokenType} key`,
      tokenType,
      ...(roleId ? { roleId } : {}),
      expiresIn: "unlimited",
    });
    return { authorization: `Bearer ${made.key}` };
  };

  const headers = new Map<Caller, Record<string, string>>([
    ["visitor", {}],
    ...Object.entries(PEOPLE).map(
      ([caller, person]) =>
        [caller as Caller, { [person.header]: person.id }] as const
    ),
  ]);
  for (const [caller, name] of SESSIONS) {
    const { id, roleIds } = users[name];
    headers.set(caller, { cookie: await sessionCookie(id, name, roleIds) });
  }
  headers.set("key-read-only", await mint(users.with.id, "read-only"));
  headers.set("key-full-access", await mint(users.with.id, "full-access"));
  headers.set(
    "key-role-based",
    await mint(users.with.id, "role-based", reviewerRole)
  );
  headers.set("key-super-admin", await mint(users.root.id, "full-access"));
  headers.set(
    "key-read-only-super-admin",
    await mint(users.root.id, "read-only")
  );
  headers.set(
    "key-role-based-super-admin",
    await mint(users.root.id, "role-based", reviewerRole)
  );
  headers.set(
    "key-partial",
    await mint(users.with.id, "role-based", partialRole)
  );
  return headers;
}

/** One caller as each way in is handed it. */
async function handleFor(
  t: TestNextly,
  caller: Caller,
  headers: Record<string, string>
): Promise<CallerHandle> {
  if (caller === "visitor") return { headers };
  const person = PEOPLE[caller as keyof typeof PEOPLE];
  if (person) {
    const principal = await t.nextly.principals.byId(person.kind, person.id);
    if (!principal) throw new Error(`the ${person.name} did not resolve`);
    return { headers, principal };
  }
  const auth = await authenticated(headers);
  return {
    headers,
    user: { id: auth.userId },
    ...(auth.authMethod === "api-key" ? { actor: apiKeyScopeFrom(auth) } : {}),
  };
}

/**
 * The handle one cell asks with. A key that sends its headers is
 * authenticated again for each cell, as each request it sends is: the
 * super-admin authority authentication gives a key's scope lapses soon after,
 * and the table runs far longer than that. A handed-over scope is kept as
 * it is, since nothing re-authenticates it.
 */
export async function handleForCell(who: CallerHandle): Promise<CallerHandle> {
  if (!who.actor || !who.headers.authorization) return who;
  const auth = await authenticated(who.headers);
  return { ...who, actor: apiKeyScopeFrom(auth) };
}

/**
 * The callers only a call hands over, made from the callers they stand for.
 * They send no headers, since no request presents them.
 */
function handedOnly(
  handles: Map<Caller, CallerHandle>
): [Caller, CallerHandle][] {
  const key = handles.get("key-role-based");
  const without = handles.get("user-without");
  if (!key?.actor || !without?.user) {
    throw new Error("the callers a call hands over have nothing to stand for");
  }
  return [
    [
      "key-without-rows",
      {
        headers: {},
        user: key.user,
        // Rebuilt from the slugs alone, as a scope that never had the rows is.
        actor: apiKeyScopeFrom({
          permissions: key.actor.permissions,
          ...(key.actor.roles ? { roles: key.actor.roles } : {}),
        }),
      },
    ],
    [
      "user-naming-super-admin",
      { headers: {}, user: { id: without.user.id, role: "super-admin" } },
    ],
  ];
}

async function seedCallers(t: TestNextly): Promise<Map<Caller, CallerHandle>> {
  const headers = await callerHeaders(t);
  const handles = new Map<Caller, CallerHandle>();
  for (const caller of CALLERS) {
    const sent = headers.get(caller);
    if (sent) handles.set(caller, await handleFor(t, caller, sent));
  }
  for (const [caller, handle] of handedOnly(handles)) {
    handles.set(caller, handle);
  }
  return handles;
}

/**
 * The dashboard widget that names `<action>-<slug>` as its required
 * permission. A widget id takes no underscore, so the slug's become hyphens,
 * which keeps every id distinct.
 */
export const widgetFor = (slug: string, action: string) =>
  `probe/${slug.replace(/_/g, "-")}-${action}`;

/**
 * One text widget per permission the `widget` door asks about, so whether a
 * caller is offered it is the answer to whether it holds that permission.
 * The registry outlives an instance, so one already there is kept.
 */
function registerProbeWidgets(): void {
  // The `widget` door asks `service`'s targets alone.
  const named: [string, string][] = [
    ...RULES.flatMap(rule =>
      ENTRY_ACTIONS.map(
        action => [collectionOf(rule, "service"), action] as [string, string]
      )
    ),
    ...RULES.flatMap(rule =>
      SINGLE_OPERATIONS.map(
        action => [singleOf(rule, "service"), action] as [string, string]
      )
    ),
    ...RULES.flatMap(rule =>
      (["publish", "unpublish"] as const).map(
        action => [pubSingleOf(rule, "service"), action] as [string, string]
      )
    ),
    ["media", "read"],
    ...["users", "roles", "email-providers"].flatMap(slug =>
      ["read", "create", "update", "delete"].map(
        action => [slug, action] as [string, string]
      )
    ),
    ["email-deliveries", "read"],
  ];
  for (const [slug, action] of named) {
    const id = widgetFor(slug, action);
    if (getWidget(id)) continue;
    registerWidget(
      {
        id,
        title: id,
        archetype: "metric",
        size: { default: { w: 4, h: 3 } },
        requiredPermission: `${action}-${slug}`,
      },
      { source: "probe" }
    );
  }
}

/** What a populated media row and user carry, and a withheld one does not. */
export const MEDIA_MARKER = "probe-image.png";
export const USER_MARKER = "root@access.test";

/**
 * The one media row every set's `refs` points at, filed by the super-admin,
 * whose id is returned as the user every `refs` row points at.
 */
async function seedMedia(t: TestNextly): Promise<string | undefined> {
  const db = t.adapter.getDrizzle() as unknown as Db;
  const owner = (
    await t.adapter.select<{ id: string; email: string }>("users", {})
  ).find(user => user.email === USER_MARKER)?.id;
  await db.insert(getDialectTables().media).values({
    id: "media-probe",
    filename: MEDIA_MARKER,
    originalFilename: MEDIA_MARKER,
    mimeType: "image/png",
    size: 1,
    url: `/uploads/${MEDIA_MARKER}`,
    // Who filed it: a column a read refused media populates without, so a
    // whole row can be told from one with its internal columns taken off.
    uploadedBy: owner,
    uploadedAt: new Date(),
    updatedAt: new Date(),
  });
  return owner;
}

/** The row of a set's `refs`, pointing at the probe row of each of its rule collections. */
async function seedRefs(
  t: TestNextly,
  seeded: Map<string, Seeded>,
  setup: TargetSet,
  owner: string | undefined
) {
  const made = await t.nextly.create({
    collection: refsOf(setup),
    data: {
      name: "refs",
      ...Object.fromEntries(
        RULES.map(rule => [
          relationOf(rule),
          seeded.get(collectionOf(rule, setup))?.readId,
        ])
      ),
      picture: "media-probe",
      owner,
    },
  });
  return String((made.item as { id: string | number }).id);
}

/**
 * A limit store that counts nothing, so every limit admits.
 *
 * The table judges access, not limits, and no row's answer is one. Every
 * request it makes comes from one address, so in the store core's limits
 * count in, one per process as a site's is, its thousands of requests would
 * spend a site's budget and answer 429 where a row asks about access.
 */
const UNCOUNTED_LIMITS: RateLimitStore = {
  increment: (_key, windowMs) =>
    Promise.resolve({ count: 0, resetTime: Date.now() + windowMs }),
  reset: () => Promise.resolve(),
  consume: (_key, _limit, windowMs) =>
    Promise.resolve({
      count: 0,
      resetTime: Date.now() + windowMs,
      allowed: true,
    }),
};

/** The slug of the template whose records are read from `collection`. */
const sampleTemplateOf = (collection: string) =>
  `sample-${collection.replace(/_/g, "-")}`;

/**
 * A plugin's template offering real records read from `collection`. The
 * loader answers one record whatever it is asked: the door's question is
 * whether the caller reaches it at all.
 */
function sampleTemplate(collection: string): PluginEmailTemplate {
  return {
    slug: sampleTemplateOf(collection),
    name: `Records of ${collection}`,
    subject: "A record",
    htmlContent: "<p>{{ title }}</p>",
    sampleRecords: {
      label: "A record",
      reads: { collection },
      list: () => Promise.resolve([{ id: "probe", label: "Probe" }]),
      load: () => Promise.resolve({ title: "Probe" }),
    },
  };
}

/**
 * The template asked about each target the `sample` door reads: one per rule
 * collection of the sets it asks, registered as a running plugin's, and
 * core's welcome email, whose records are users.
 */
async function seedSampleTemplates(
  t: TestNextly
): Promise<Map<string, string>> {
  const collections = (["service", "closed", "departed"] as const).flatMap(
    setup => RULES.map(rule => collectionOf(rule, setup))
  );
  const templates = t.getService(
    "emailTemplateService"
  ) as unknown as EmailTemplateService;
  templates.configureOwnership({
    plugins: [
      { name: "access-records", templates: collections.map(sampleTemplate) },
    ],
  });
  await templates.ensureBuiltInTemplates();
  const ids = new Map<string, string>();
  const bySlug: [string, string][] = [
    ...collections.map((c): [string, string] => [c, sampleTemplateOf(c)]),
    ["users", "welcome"],
  ];
  for (const [target, slug] of bySlug) {
    const found = await t.nextly.emailTemplates.findBySlug({ slug });
    if (!found) throw new Error(`no template ${slug}`);
    ids.set(target, String(found.id));
  }
  return ids;
}

/** The plugin a `departed` set's targets name as their source. */
const DEPARTED_PLUGIN = "@test/departed-records";

/**
 * Leaves the `departed` set's collections and Singles as a plugin taken out of
 * the configuration leaves its own: the registry names the plugin as their
 * source, and the configuration no longer declares them, their tables and
 * rows kept. The published declared slugs lose theirs alone, so every other
 * collection and Single, a plugin's included, stays declared. Its `refs`
 * collection stays the app's, so population reads departed rows through it.
 */
async function departSet(t: TestNextly): Promise<void> {
  const collections = ruleCollections("departed").map(c => c.slug);
  const singles = ruleSingles("departed").map(s => s.slug);
  const source = `plugin:${DEPARTED_PLUGIN}`;
  await t.adapter.update(
    "dynamic_collections",
    { source },
    { and: [{ column: "slug", op: "IN", value: collections }] }
  );
  await t.adapter.update(
    "dynamic_singles",
    { source },
    { and: [{ column: "slug", op: "IN", value: singles }] }
  );
  const declared = publishDeclaredEntities(undefined);
  if (declared === undefined) throw new Error("no declared entities published");
  restoreDeclaredEntities({
    collections: new Set(
      [...declared.collections].filter(slug => !collections.includes(slug))
    ),
    singles: new Set(
      [...declared.singles].filter(slug => !singles.includes(slug))
    ),
  });
  clearRegistryRowCache();
}

export async function boot(dialect: TestDialect): Promise<World> {
  const t = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    collections: TARGET_SETS.flatMap(set => [
      ...ruleCollections(set),
      refsCollection(set),
    ]),
    singles: SINGLE_SETS.flatMap(set => ruleSingles(set)),
    // The boot's seeding: every target's permissions, the preset roles, the
    // Public role and what boot grants it.
    seedPublic: true,
    plugins: [probePlugin(), membersPlugin()],
  });
  // Replaces the boot's registration outright, cached instance and all, so
  // every limit core asks for counts in the store above.
  container.register<RateLimitStore>(
    "coreRateLimitStore",
    () => UNCOUNTED_LIMITS
  );
  // The suite only learns of the instance once this returns, so a seeding
  // failure takes it down here; otherwise its connections and its PostgreSQL
  // or MySQL database would outlive the failed run.
  try {
    registerProbeWidgets();
    const callers = await seedCallers(t);
    await grantPublic(t);
    const seeded = new Map<string, Seeded>();
    const refIds = new Map<string, string>();
    const owner = await seedMedia(t);
    for (const set of TARGET_SETS) {
      const own = await seedCollections(t, dialect === "sqlite" ? 1 : 16, set);
      for (const [slug, ids] of own) seeded.set(slug, ids);
      refIds.set(refsOf(set), await seedRefs(t, seeded, set, owner));
    }
    const sampleTemplates = await seedSampleTemplates(t);
    // Seeded while declared, as a plugin's data is written while it runs.
    await departSet(t);
    return { t, callers, seeded, refIds, sampleTemplates };
  } catch (error) {
    await t.destroy();
    throw error;
  }
}
