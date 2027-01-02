/**
 * Everything a rule in the site's code, and a read hook, are handed about who
 * asks: through the command door, held key by key to what they are handed for
 * the same caller over REST, on a site with user fields of its own and two
 * languages. REST is asked with a session signed over the claims a sign-in
 * builds.
 *
 * What separates a correct door from a plausible broken one: a value the site
 * keeps on an account that a rule is asked without, so that one shutting a
 * value out lets the caller in; a value that can't be told taken for none; and
 * a refusal of that which also ends the commands that read none of the site's
 * data, among them those a site is mended with.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { buildAuthRouterDeps } from "../../auth/handlers/deps-bridge";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { requireApiKeyAuth } from "../../auth/middleware";
import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import {
  checkbox,
  date,
  defineCollection,
  defineSingle,
  number,
  select,
  text,
} from "../../config";
import { getService } from "../../di/service-access";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import { provisionUserFieldsAtStart } from "../../init/post-init-tasks";
import { NO_ROWS } from "../../operations/__tests__/run-fixtures";
import { CORE_OPERATIONS } from "../../operations/core";
import {
  assembleOperationList,
  type OperationList,
} from "../../operations/list";
import { definePlugin } from "../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { siteActorFor } from "../command-door/site-actor";

const SITE = "http://localhost";
const NOTES = "dcc-notes";
const ONE = "dcc-one";

type Handed = Record<string, unknown>;
/** What each rule and hook was handed, by which it was. */
let handed: Record<string, Handed> = {};
/**
 * `args` as data, its keys in one order, without the entry it is about, and
 * without the request's own headers, method and address, which a collection's
 * hook alone is handed: a command is another request than a read's.
 */
const told = (where: string) => (args: Handed) => {
  const { data: _data, value: _value, ...rest } = args;
  const { headers: _headers, http: _http, ...req } = (rest.req ?? {}) as Handed;
  if (rest.req !== undefined) rest.req = req;
  handed[where] = JSON.parse(
    JSON.stringify(rest, (_key, value: unknown) =>
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
          )
        : value
    )
  ) as Handed;
  return where.endsWith("hook") ? undefined : true;
};
const own = ({ req }: Handed) => (req as { user?: Handed } | undefined)?.user;
/** Rules by the site's own fields: `department`, and a checkbox. */
const FIELD_RULES = {
  notExternal: (args: Handed) => own(args)?.department !== "external",
  internal: (args: Handed) => own(args)?.department === "internal",
  notBlocked: (args: Handed) => own(args)?.blocked !== true,
};
const RULED = Object.keys(FIELD_RULES) as (keyof typeof FIELD_RULES)[];
const fields = (of: string) => [
  text({ name: "title", localized: true }),
  text({
    name: "told",
    access: { read: told(`${of} field rule`) as never },
    hooks: { afterRead: [told(`${of} field hook`) as never] },
  }),
  ...RULED.map(name =>
    text({ name, access: { read: FIELD_RULES[name] as never } })
  ),
];
const collections = [
  defineCollection({
    slug: NOTES,
    dbName: "dcc_notes",
    status: true,
    localized: true,
    versions: { drafts: true },
    access: { read: told("collection rule") as never },
    hooks: { afterRead: [told("collection hook") as never] },
    fields: fields("collection"),
  }),
];
const singles = [
  defineSingle({
    slug: ONE,
    access: { read: told("Single rule") as never },
    fields: fields("Single"),
  }),
];
const options = ["external", "internal"].map(value => ({
  label: value,
  value,
}));
/** The site's own user fields, one of each kind a rule may ask, and one named as a canonical one. */
const userFields = [
  select({ name: "department", options }),
  select({ name: "teams", options, hasMany: true }),
  text({ name: "tenant" }),
  text({ name: "nobodysToSee", admin: { hidden: true } }),
  checkbox({ name: "blocked" }),
  number({ name: "level" }),
  date({ name: "since" }),
];
/** A plugin that adds a claim to each session, as a tenant's directory would. */
const claiming = (enabled: boolean) => ({
  ...definePlugin({
    name: "@test/claims",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      auth: {
        hooks: { customizeClaims: claims => ({ ...claims, region: "far" }) },
      },
    },
  }),
  enabled,
});

interface Caller {
  readonly headers: Record<string, string>;
  readonly actor: () => ReturnType<ReturnType<typeof siteActorFor>>;
}

describe.each(getConfiguredTestDialects())(
  "what is told of a caller through the command door and over REST (%s)",
  dialect => {
    let t: TestNextly;
    let operations: OperationList;
    let id = "";
    let roleId = "";

    const rest = async (
      { headers }: Caller,
      path: string[],
      query: Record<string, string> = {}
    ) => {
      const asked = `${path.join("/")}?${new URLSearchParams(query)}`;
      const response = await createDynamicHandlers().GET(
        new Request(`${SITE}/api/${asked}`, { headers }),
        { params: Promise.resolve({ params: path }) }
      );
      expect(response.status).toBe(200);
      return (await response.json()) as Handed;
    };
    const door = async (
      { actor }: Caller,
      input: Handed,
      operation = "content.get"
    ): Promise<Handed> => {
      const { caller, site } = await actor();
      const outcome = await operations.run(
        { operation, input, door: "site", caller },
        {
          activity: NO_ROWS,
          approval: { decide: () => Promise.resolve({ kind: "run" }) },
          runs: {
            record: t.getService("dataRuns"),
            operations: operations.operations,
          },
          site,
        }
      );
      if (outcome.status !== "done") throw outcome.error;
      return outcome.result as Handed;
    };
    const shown = (doc: Handed) => RULED.filter(name => Boolean(doc[name]));

    /** A session of `userId`'s as a sign-in signs it now, and their sign-in, pass and key at the door. */
    const callersOf = async (userId: string) => {
      const deps = buildAuthRouterDeps(getService as never);
      const user = await deps.findUserById(userId);
      const state = await deps.fetchAccountState(userId);
      if (!user || !state) throw new Error("no account");
      const { roleIds } = await deps.fetchSessionRoles(userId);
      const session = await signAccessToken(
        buildClaims({
          userId,
          email: user.email,
          name: user.name ?? "",
          image: user.image ?? null,
          roleIds,
          sessionEpoch: state.sessionEpoch ?? 0,
          customFields: await deps.fetchCustomFields(userId),
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      const cookie = { cookie: `nextly_session=${session}` };
      const actorFor = siteActorFor(adapterOf(t));
      const cli = (purpose: string) => () =>
        actorFor({
          kind: "cli",
          credential: {
            purpose,
            userId,
            credentialId: `${userId}-${purpose}`,
            agentName: "Docs agent",
          },
        } as unknown as Parameters<typeof actorFor>[0]);
      const { key } = await t.getService("apiKeyService").createApiKey(userId, {
        name: `${userId}'s`,
        tokenType: "role-based",
        roleId,
        expiresIn: "30d",
      });
      const bearer = { authorization: `Bearer ${key}` };
      return {
        "sign-in": { headers: cookie, actor: cli("cli-sign-in") },
        pass: { headers: cookie, actor: cli("agent-pass") },
        key: {
          headers: bearer,
          actor: async () => {
            const made = await requireApiKeyAuth(
              new Request(`${SITE}/api/command`, { headers: bearer })
            );
            if (made === null || "statusCode" in made)
              throw new Error("no key");
            return actorFor({ kind: "api-key", key: made });
          },
        },
      } satisfies Record<string, Caller>;
    };
    const setFields = (userId: string, values: Handed) =>
      t.nextly.users.update({
        id: userId,
        data: values,
        overrideAccess: true,
      } as never);

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        collections,
        singles,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      Object.assign(getService("config"), { users: { fields: userFields } });
      await provisionUserFieldsAtStart();
      operations = await assembleOperationList({ core: CORE_OPERATIONS });
      roleId = await role(t, "reader", [
        ["read", NOTES],
        ["read", ONE],
      ]);
      for (const [at, userId] of ["far", "nearby", "blank"].entries()) {
        await account(t, userId, userId, minute(at + 1));
        await giveRole(t, userId, roleId);
      }
      await setFields("far", {
        department: "external",
        teams: ["external", "internal"],
        tenant: "acme",
        nobodysToSee: "kept",
        blocked: true,
        level: 7.5,
        since: "2026-03-01T10:30:00.000Z",
      });
      await setFields("nearby", { department: "internal", blocked: false });
      const written = Object.fromEntries(
        ["title", "told", ...RULED].map(name => [name, name])
      );
      const { item } = await t.nextly.create({
        collection: NOTES,
        data: { ...written, status: "published" },
        overrideAccess: true,
      } as never);
      id = String((item as { id: unknown }).id);
      await t.nextly.updateSingle({
        slug: ONE,
        data: { ...written, _overwrite: true },
        overrideAccess: true,
      } as never);
      await t.nextly.update({
        collection: NOTES,
        id,
        locale: "de",
        data: { title: "Titel", status: "published", _overwrite: true },
        overrideAccess: true,
      } as never);
      await account(t, "owner", "owner", minute(9));
      await makeSuperAdmin(t, "owner");
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    beforeEach(() => {
      handed = {};
    });

    it.each(["far", "nearby", "blank"])(
      "is the same, key by key, in every rule and read hook: %s",
      async userId => {
        for (const [what, caller] of Object.entries(await callersOf(userId))) {
          handed = {};
          const docs = [
            await rest(caller, ["collections", NOTES, "entries", id]),
            await rest(caller, ["singles", ONE]),
          ];
          const overRest = handed;
          handed = {};
          const same = [
            await door(caller, { collection: NOTES, id }),
            await door(caller, { single: ONE }),
          ];
          // The control: every rule and hook was asked, on both roads.
          expect(Object.keys(overRest).sort()).toEqual([
            "Single field hook",
            "Single field rule",
            "Single rule",
            "collection field hook",
            "collection field rule",
            "collection hook",
            "collection rule",
          ]);
          expect(handed, `${userId}, ${what}`).toEqual(overRest);
          expect(same.map(shown), `${userId}, ${what}`).toEqual(
            docs.map(shown)
          );
        }
      }
    );

    it("is the same in a language asked for, not the site's default", async () => {
      const path = ["collections", NOTES, "entries", id];
      for (const [what, caller] of Object.entries(await callersOf("nearby"))) {
        handed = {};
        const doc = await rest(caller, path, { locale: "de" });
        const overRest = handed;
        handed = {};
        const same = await door(caller, {
          collection: NOTES,
          id,
          locale: "de",
        });
        expect([doc.title, same.title], what).toEqual(["Titel", "Titel"]);
        expect(Object.keys(overRest), what).toContain("collection hook");
        expect(handed, what).toEqual(overRest);
      }
    });

    it("shows by each kind of value what REST shows, and nothing of a maker's to a key", async () => {
      const seen: Record<string, string[]> = {};
      for (const userId of ["far", "nearby", "blank"]) {
        for (const [what, caller] of Object.entries(await callersOf(userId))) {
          seen[`${userId} ${what}`] = shown(
            await door(caller, { collection: NOTES, id })
          );
        }
      }
      const all = ["notExternal", "internal", "notBlocked"];
      // A key carries no user field over REST either, so a rule that shuts a
      // value out lets it in, on both roads; so does an account with none.
      const key = ["notExternal", "notBlocked"];
      expect(seen).toEqual({
        "far sign-in": [],
        "far pass": [],
        "far key": key,
        "nearby sign-in": all,
        "nearby pass": all,
        "nearby key": key,
        "blank sign-in": key,
        "blank pass": key,
        "blank key": key,
      });
    });

    it("is told a value changed between two calls at the second, where a session tells its token's until it is renewed", async () => {
      const read = async (who: Record<string, Caller>) => {
        const over = async (road: Promise<Handed>) => shown(await road);
        return {
          rest: await over(
            rest(who.pass!, ["collections", NOTES, "entries", id])
          ),
          door: await over(door(who.pass!, { collection: NOTES, id })),
        };
      };
      await setFields("nearby", { department: "internal" });
      const who = await callersOf("nearby");
      expect((await read(who)).door).toContain("internal");
      await setFields("nearby", { department: "external" });
      try {
        // The door is the stricter one where a value is taken away, and the
        // sooner one where it is given.
        const { rest: overRest, door: throughDoor } = await read(who);
        expect(overRest).toContain("internal");
        expect(throughDoor).not.toContain("internal");
        expect(throughDoor).not.toContain("notExternal");
      } finally {
        await setFields("nearby", { department: "internal" });
      }
    });

    /** Every read of the site's data a command makes, and what each is asked for. */
    const reads = (): [string, Handed][] => [
      ["content.get", { collection: NOTES, id }],
      ["content.get", { single: ONE }],
      ["content.list", { collection: NOTES }],
      ["content.describe", { collection: NOTES }],
      ["media.list", {}],
      ["workflows.waiting", {}],
    ];

    /** Holds that a person's reads are refused with `why`, and nothing else is. */
    const refusedOnlyReads = async (why: RegExp) => {
      const who = await callersOf("owner");
      for (const caller of [who["sign-in"], who.pass]) {
        for (const [operation, input] of reads()) {
          await expect(
            door(caller, input, operation),
            operation
          ).rejects.toMatchObject({
            code: "SERVICE_UNAVAILABLE",
            publicMessage: expect.stringMatching(why) as unknown,
          });
        }
        expect(await door(caller, {}, "jobs.list")).toMatchObject({
          items: [],
        });
        expect((await caller.actor()).caller).toMatchObject({
          person: { id: "owner", name: "owner" },
        });
      }
      expect((await door(who.key, { collection: NOTES, id })).title).toBe(
        "title"
      );
    };

    it("answers a person's every read while their user can be told", async () => {
      const who = await callersOf("owner");
      for (const caller of [who["sign-in"], who.pass]) {
        for (const [operation, input] of reads()) {
          expect(await door(caller, input, operation), operation).toBeDefined();
        }
      }
    });

    it("refuses a person's reads, and nothing else, where a plugin adds claims to each session", async () => {
      const config = getService("config");
      const { plugins } = config;
      try {
        Object.assign(config, { plugins: [claiming(true)] });
        await refusedOnlyReads(/A plugin of this site adds details/);
        Object.assign(config, { plugins: [claiming(false)] });
        const { pass } = await callersOf("nearby");
        expect((await door(pass, { collection: NOTES, id })).title).toBe(
          "title"
        );
      } finally {
        Object.assign(config, { plugins });
      }
    });

    it("refuses a person's reads, and nothing else, where the site's start loaded no user fields", async () => {
      const schemas = getService("userExtSchemaService");
      const none = vi.spyOn(schemas, "hasMergedFields").mockReturnValue(false);
      const load = vi.spyOn(schemas, "loadMergedFields");
      try {
        load.mockResolvedValue();
        await refusedOnlyReads(/user fields can't be read/);
      } finally {
        none.mockRestore();
        load.mockRestore();
      }
    });

    // Last, since the table's rows go with it.
    it("refuses a person's reads, and nothing else, before the user fields' table is there", async () => {
      await adapterOf(t).executeQuery("DROP TABLE user_ext");
      await refusedOnlyReads(/run `nextly migrate`/);
      await provisionUserFieldsAtStart();
      const { pass } = await callersOf("owner");
      expect((await door(pass, { collection: NOTES, id })).title).toBe("title");
    });
  }
);
