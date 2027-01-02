/**
 * What a caller is shown through the command door, held to what the REST API
 * shows the same caller: rules in code that shut out a role by name, and rules
 * that let one in, on a field, a collection and a Single, asked by a person's
 * command-line sign-in, an agent's pass made from one and an API key with a role
 * of its own, other than its maker's.
 *
 * What separates a correct door from a plausible broken one: a caller named by
 * its id alone, whom a rule that shuts out a role lets through and a rule that
 * lets one in shuts out; a key judged by its maker's role; and a filter or a
 * sort that tells of a field its answer leaves out.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createCliCredentialService } from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { requireApiKeyAuth } from "../../auth/middleware";
import {
  account,
  adapterOf,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { defineCollection, defineSingle, text } from "../../config";
import {
  giveRole,
  role,
  seedState,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import { editorial } from "../../domains/workflows/__tests__/helpers/step-workflows";
import { workflowDefinitionHash } from "../../domains/workflows/hash";
import { NextlyError } from "../../errors/nextly-error";
import { NO_ROWS } from "../../operations/__tests__/run-fixtures";
import { CONTENT_OPERATIONS } from "../../operations/core/content";
import { WORKFLOWS_OPERATIONS } from "../../operations/core/workflows";
import {
  assembleOperationList,
  type OperationList,
} from "../../operations/list";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { ServiceContainer } from "../../services/index";
import { approvedRunDepsOn } from "../approvals/live";
import { siteActorFor } from "../command-door/site-actor";

const SITE = "http://localhost";

/** Whom a rule is asked about: the request's own user, and the roles beside it. */
interface Asker {
  readonly req?: { readonly user?: Record<string, unknown> | null };
  readonly roles?: readonly string[];
}
const own = ({ req }: Asker, name: string) => req?.user?.[name];
const ownRoles = (asker: Asker): readonly unknown[] => {
  const roles = own(asker, "roles");
  return Array.isArray(roles) ? roles : [];
};
const emailOf = (slug: string) => `is-${slug}@example.test`;
/**
 * Rules that shut out the guest, and rules that let in the editor, by each way a
 * rule can name them. `param` asks the roles a rule is handed beside the user.
 */
const RULES = {
  roleNotGuest: (asker: Asker) => own(asker, "role") !== "guest",
  roleEditor: (asker: Asker) => own(asker, "role") === "editor",
  rolesNotGuest: (asker: Asker) => !ownRoles(asker).includes("guest"),
  rolesEditor: (asker: Asker) => ownRoles(asker).includes("editor"),
  emailNotGuest: (asker: Asker) => own(asker, "email") !== emailOf("guest"),
  emailEditor: (asker: Asker) => own(asker, "email") === emailOf("editor"),
  nameNotGuest: (asker: Asker) => own(asker, "name") !== "guest",
  nameEditor: (asker: Asker) => own(asker, "name") === "editor",
  paramNotGuest: ({ roles = [] }: Asker) => !roles.includes("guest"),
  paramEditor: ({ roles = [] }: Asker) => roles.includes("editor"),
};
type Rule = keyof typeof RULES;
const RULED = Object.keys(RULES) as Rule[];
/** The rules a collection and a Single are held to as a whole. */
const WHOLE = [
  "roleNotGuest",
  "rolesNotGuest",
  "rolesEditor",
  "paramNotGuest",
  "paramEditor",
] as const satisfies readonly Rule[];
/** The rules a title that waits for review is held to. */
const TITLED = [
  "roleNotGuest",
  "roleEditor",
  "paramNotGuest",
] as const satisfies readonly Rule[];
const read = (name: Rule) => ({ read: RULES[name] }) as never;

/** What a read hook is told of whoever reads, as text. */
const HOOKED = "hooked";
const toldOf = ({
  req,
  user,
}: {
  req?: { user?: unknown };
  user?: unknown;
}) => {
  const { id, name, email, role, roles } = (req?.user ?? user ?? {}) as Record<
    string,
    unknown
  >;
  return JSON.stringify([id, name, email, role, roles]);
};

const fields = () => [
  text({ name: "title" }),
  ...RULED.map(name => text({ name, access: read(name) })),
  text({ name: HOOKED, hooks: { afterRead: [toldOf as never] } }),
];
const NOTES = "dcr-notes";
const lower = (name: string) => name.toLowerCase();
const ruledCollection = (name: Rule) => `dcr-${lower(name)}`;
const ruledSingle = (name: Rule) => `dcr-one-${lower(name)}`;
const titledCollection = (name: Rule) => `dcr-titled-${lower(name)}`;
const kept = { status: true, versions: { drafts: true } } as const;
const plain = [
  defineCollection({
    slug: NOTES,
    dbName: "dcr_notes",
    ...kept,
    fields: fields(),
  }),
  ...WHOLE.map(name =>
    defineCollection({
      slug: ruledCollection(name),
      dbName: `dcr_${lower(name)}`,
      ...kept,
      access: read(name),
      fields: [text({ name: "title" })],
    })
  ),
];
const titled = TITLED.map(name =>
  defineCollection({
    slug: titledCollection(name),
    dbName: `dcr_titled_${lower(name)}`,
    ...kept,
    workflow: editorial,
    fields: [text({ name: "title", access: read(name) })],
  })
);
const collections = [...plain, ...titled];
const SETTINGS = "dcr-settings";
const singles = [
  defineSingle({ slug: SETTINGS, fields: fields() }),
  ...WHOLE.map(name =>
    defineSingle({
      slug: ruledSingle(name),
      access: read(name),
      fields: [text({ name: "title" })],
    })
  ),
];
const SLUGS = [...collections, ...singles].map(({ slug }) => slug);

/** What a caller got, in a form both doors can be compared by. */
type Got = string;
const REFUSED = "refused";
const shown = (doc: unknown): Got => {
  const held = (doc ?? {}) as Record<string, unknown>;
  return ["title", ...RULED].filter(name => Boolean(held[name])).join(" ");
};
const listed = (body: unknown): Got => {
  const { items } = body as { items: unknown[] };
  return items.length === 0 ? "none" : shown(items[0]);
};

type Actor = Awaited<ReturnType<ReturnType<typeof siteActorFor>>>;
interface Caller {
  readonly what: string;
  /** How a REST request carries it. */
  readonly headers: Record<string, string>;
  /** The same caller as the command door makes it. */
  readonly actor: () => Promise<Actor>;
}

describe.each(getConfiguredTestDialects())(
  "a caller through the command door and over REST (%s)",
  dialect => {
    let t: TestNextly;
    let operations: OperationList;
    const ids: Record<string, string> = {};
    const roleIds: Record<string, string> = {};

    const rest = async (
      { headers }: Caller,
      path: string[],
      query: Record<string, string>,
      read: (body: unknown) => Got
    ): Promise<Got> => {
      const url = new URL(`${SITE}/api/${path.join("/")}`);
      for (const [name, value] of Object.entries(query)) {
        url.searchParams.set(name, value);
      }
      const response = await createDynamicHandlers().GET(
        new Request(url, { headers }),
        { params: Promise.resolve({ params: path }) }
      );
      if (response.status >= 500) throw new Error(await response.text());
      return response.ok ? read(await response.json()) : REFUSED;
    };
    const door = async (
      { actor }: Caller,
      operation: string,
      input: Record<string, unknown>,
      read: (result: unknown) => Got
    ): Promise<Got> => {
      const { caller, site } = await actor();
      const outcome = await operations.run(
        { operation, input, door: "site", caller },
        {
          activity: NO_ROWS,
          approval: { decide: () => Promise.resolve({ kind: "run" }) },
          site,
        }
      );
      if (outcome.status === "done") return read(outcome.result);
      if (!NextlyError.is(outcome.error)) {
        throw new Error(`ended ${outcome.status}`, { cause: outcome.error });
      }
      return REFUSED;
    };

    /** Everything asked, over REST and through the door, by its name. */
    const cases = (): [
      string,
      (caller: Caller) => Promise<Got>,
      (caller: Caller) => Promise<Got>,
    ][] => {
      const entries = (slug: string, ...more: string[]) => [
        "collections",
        slug,
        "entries",
        ...more,
      ];
      const note = ids[NOTES] ?? "";
      const names = (result: unknown) =>
        ["title", ...RULED]
          .filter(name =>
            (result as { fields: { name: string }[] }).fields.some(
              field => field.name === name
            )
          )
          .join(" ");
      /** The title of `slug`'s entry, as the waiting list gives it. */
      const waits = (slug: string) => (body: unknown) => {
        const { items } = body as {
          items: { title: unknown; document: unknown }[];
        };
        const found = items.find(({ document }) =>
          JSON.stringify(document).includes(`"${slug}"`)
        );
        return found === undefined
          ? "not listed"
          : `title ${String(found.title)}`;
      };
      const hooked = (body: unknown) =>
        String((body as Record<string, unknown>)[HOOKED]);
      type Case = [
        string,
        (caller: Caller) => Promise<Got>,
        (caller: Caller) => Promise<Got>,
      ];
      return [
        [
          "list, its fields",
          who => rest(who, entries(NOTES), { status: "published" }, listed),
          who => door(who, "content.list", { collection: NOTES }, listed),
        ],
        [
          "get, its fields",
          who => rest(who, entries(NOTES, note), {}, shown),
          who =>
            door(who, "content.get", { collection: NOTES, id: note }, shown),
        ],
        [
          "get with the draft",
          who =>
            rest(
              who,
              entries(NOTES, note),
              { draft: "true", status: "all" },
              shown
            ),
          who =>
            door(
              who,
              "content.get",
              { collection: NOTES, id: note, draft: true },
              shown
            ),
        ],
        [
          "describe, its fields",
          who => rest(who, entries(NOTES, note), {}, shown),
          who => door(who, "content.describe", { collection: NOTES }, names),
        ],
        [
          "a read hook's user",
          who => rest(who, entries(NOTES, note), {}, hooked),
          who =>
            door(who, "content.get", { collection: NOTES, id: note }, hooked),
        ],
        [
          "Single, its fields",
          who => rest(who, ["singles", SETTINGS], {}, shown),
          who => door(who, "content.get", { single: SETTINGS }, shown),
        ],
        ...RULED.flatMap((name): Case[] => {
          const where = JSON.stringify({ [name]: { equals: name } });
          const some = (body: unknown) =>
            listed(body) === "none" ? "none" : "served";
          return [
            [
              `filter by ${name}`,
              who => rest(who, entries(NOTES), { where }, some),
              who =>
                door(who, "content.list", { collection: NOTES, where }, some),
            ],
            [
              `sort by ${name}`,
              who =>
                rest(
                  who,
                  entries(NOTES),
                  { sort: name, unknownSort: "refuse" },
                  some
                ),
              who =>
                door(
                  who,
                  "content.list",
                  { collection: NOTES, sort: name },
                  some
                ),
            ],
          ];
        }),
        ...WHOLE.flatMap((name): Case[] => {
          const slug = ruledCollection(name);
          const id = ids[slug] ?? "";
          const single = ruledSingle(name);
          const one = () => "served";
          return [
            [
              `CONTROL collection ruled ${name}`,
              who => rest(who, entries(slug, id), {}, one),
              who => door(who, "content.get", { collection: slug, id }, one),
            ],
            [
              `CONTROL Single ruled ${name}`,
              who => rest(who, ["singles", single], {}, one),
              who => door(who, "content.get", { single }, one),
            ],
          ];
        }),
        ...TITLED.map((name): Case => {
          const slug = titledCollection(name);
          return [
            `waiting list, title ruled ${name}`,
            who => rest(who, ["workflows", "waiting"], {}, waits(slug)),
            who => door(who, "workflows.waiting", {}, waits(slug)),
          ];
        }),
      ];
    };

    const callersOf = async (slug: "guest" | "editor"): Promise<Caller[]> => {
      const userId = `is-${slug}`;
      const actorFor = siteActorFor(adapterOf(t));
      const session = await signAccessToken(
        buildClaims({
          userId,
          email: `${userId}@example.test`,
          name: slug,
          image: null,
          roleIds: [roleIds[slug] ?? ""],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      const cookie = { cookie: `nextly_session=${session}` };
      const cli = (purpose: string, more: object = {}) =>
        actorFor({
          kind: "cli",
          credential: {
            purpose,
            userId,
            credentialId: `${userId}-${purpose}`,
            ...more,
          },
        } as unknown as Parameters<typeof actorFor>[0]);
      // Made by somebody of the other role.
      const { key } = await t
        .getService("apiKeyService")
        .createApiKey(slug === "guest" ? "is-editor" : "is-guest", {
          name: `a ${slug}'s key`,
          tokenType: "role-based",
          roleId: roleIds[slug] ?? "",
          expiresIn: "30d",
        });
      const bearer = { authorization: `Bearer ${key}` };
      return [
        { what: "sign-in", headers: cookie, actor: () => cli("cli-sign-in") },
        {
          what: "pass",
          headers: cookie,
          actor: () => cli("agent-pass", { agentName: "Docs agent" }),
        },
        {
          what: "key",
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
      ];
    };

    beforeAll(async () => {
      t = await createTestNextly({ dialect, collections, singles });
      operations = await assembleOperationList({
        core: [...CONTENT_OPERATIONS, ...WORKFLOWS_OPERATIONS],
      });
      for (const [at, slug] of (["guest", "editor"] as const).entries()) {
        await account(t, `is-${slug}`, slug, minute(at + 1));
        roleIds[slug] = await role(t, slug, [
          ...SLUGS.map((each): [string, string] => ["read", each]),
          ...titled.map(({ slug: each }): [string, string] => [
            "sign-off",
            each,
          ]),
        ]);
        await giveRole(t, `is-${slug}`, roleIds[slug]);
      }
      const written = Object.fromEntries(
        [...RULED, HOOKED].map(name => [name, name])
      );
      for (const { slug } of collections) {
        const { item } = await t.nextly.create({
          collection: slug,
          data: {
            title: "A",
            ...(titled.some(each => each.slug === slug)
              ? {}
              : { status: "published" }),
            ...(slug === NOTES ? written : {}),
          },
          overrideAccess: true,
        } as never);
        const id = String((item as { id: unknown }).id);
        ids[slug] = id;
        if (!titled.some(each => each.slug === slug)) continue;
        await seedState(
          t,
          { scopeKind: "collection", scopeSlug: slug, entryId: id, part: null },
          "legal",
          { definitionHash: workflowDefinitionHash(editorial) }
        );
      }
      for (const { slug } of singles) {
        await t.nextly.updateSingle({
          slug,
          data: {
            title: "A",
            _overwrite: true,
            ...(slug === SETTINGS ? written : {}),
          },
          overrideAccess: true,
        } as never);
      }
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("is judged by the role its person holds at each call, on one sign-in and one pass, and in a run approved later", async () => {
      const userId = "changes";
      await account(t, userId, "Changes", minute(9));
      const { userRoles } = new ServiceContainer(adapterOf(t));
      await userRoles.assignRoleToUser(userId, roleIds.editor ?? "");
      const credentials = createCliCredentialService({
        store: cliCredentialStore(adapterOf(t)),
        secret: process.env.NEXTLY_SECRET ?? "",
      });
      const signIn = await credentials.signIn({ userId, machine: null });
      if (!signIn.ok) throw new Error(`refused: ${signIn.reason}`);
      const held = await credentials.verify(signIn.accessToken, "command");
      if (!held.ok) throw new Error(`refused: ${held.reason}`);
      const pass = await credentials.issueAgentPass({
        from: held.credential,
        agentName: "Docs agent",
        machine: null,
      });
      if (!pass.ok) throw new Error(`refused: ${pass.reason}`);

      const actorFor = siteActorFor(adapterOf(t));
      /** The caller a call with `token` is made as, as the door resolves it. */
      const calledWith = (token: string) => async () => {
        const verified = await credentials.verify(token, "command");
        if (!verified.ok) throw new Error(`refused: ${verified.reason}`);
        return actorFor({ kind: "cli", credential: verified.credential });
      };
      const approved = async () => {
        const verified = await credentials.verify(pass.accessToken, "command");
        if (!verified.ok) throw new Error(`refused: ${verified.reason}`);
        const deps = approvedRunDepsOn({
          adapter: adapterOf(t),
          meta: t.getService("metaService"),
          operations: () => Promise.resolve(operations),
          actorFor,
          siteState: { environment: () => Promise.resolve("production") },
          runs: () => t.getService("dataRuns"),
        });
        // A request made with the pass, whose run its approval lets go later.
        return deps.callerFor({
          id: "a-request",
          credentialId: verified.credential.credentialId,
          decidedBy: null,
          decidedVia: null,
          items: [],
        } as never) as unknown as Promise<Actor>;
      };
      const roads = {
        "sign-in": calledWith(signIn.accessToken),
        pass: calledWith(pass.accessToken),
        "a run approved later": approved,
      };
      const read = async () => {
        const seen: Record<string, Got> = {};
        for (const [what, actor] of Object.entries(roads)) {
          seen[what] = await door(
            { what, headers: {}, actor },
            "content.get",
            { collection: NOTES, id: ids[NOTES] },
            doc =>
              shown(doc)
                .split(" ")
                .filter(name => name.startsWith("role"))
                .join(" ")
          );
        }
        return seen;
      };
      const each = (got: Got) =>
        Object.fromEntries(Object.keys(roads).map(what => [what, got]));

      expect(await read()).toEqual(
        each("roleNotGuest roleEditor rolesNotGuest rolesEditor")
      );
      await userRoles.unassignRoleFromUser(userId, roleIds.editor ?? "");
      await userRoles.assignRoleToUser(userId, roleIds.guest ?? "");
      expect(await read()).toEqual(each(""));
    });

    it.each(["guest", "editor"] as const)(
      "is answered alike, whatever it asks as a %s",
      async slug => {
        const rows: string[] = [];
        const differ: string[] = [];
        for (const caller of await callersOf(slug)) {
          for (const [what, overRest, throughDoor] of cases()) {
            const asked = await overRest(caller);
            const got = await throughDoor(caller);
            const row = `${slug} | ${caller.what} | ${what} | ${asked} | ${got}`;
            rows.push(row);
            if (asked !== got) differ.push(row);
          }
        }
        const table = process.env.DOOR_TABLE;
        if (table !== undefined) {
          (await import("node:fs")).appendFileSync(
            table,
            `${rows.join("\n")}\n`
          );
        }
        expect(differ).toEqual([]);
      },
      120_000
    );
  }
);
