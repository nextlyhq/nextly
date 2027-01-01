/**
 * Who a checked Direct API call is judged as inside a request an API key made.
 *
 * A call that names the key's owner is the key's, a call that passes a key is
 * that key's, and a call that names somebody else is refused. Asked of real
 * keys over HTTP, through a plugin route whose handler makes each call, and of
 * a signed-in person through the same route.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { AsyncResource } from "node:async_hooks";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import { keyOfScope } from "../../auth/authenticated-scope";
import { currentCallerScope } from "../../auth/caller-scope";
import { runAsPrincipal } from "../../auth/principal-scope";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { defineCollection, relationship, text } from "../../config";
import { defineJob } from "../../domains/jobs/job-registry";
import { DurableEventsKick } from "../../domains/plugin-events/kick";
import { createDurableSubscribers } from "../../domains/plugin-events/subscribers";
import { seedLiveAuthor } from "../../domains/releases/__tests__/helpers/live-author";
import { seedPermissionsAndRolePresets } from "../../init/seed-permissions";
import { describeEachDialect } from "../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../plugins/plugin-context";
import { makePrincipal } from "../../plugins/principals/principal";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { ServiceContainer } from "../../services/index";
import { DOCUMENT_VERSION_KEY } from "../../lib/system-columns";
import type { AuthUserId } from "../../types/auth";
import { Nextly } from "../nextly";
import type { DirectAPIConfig } from "../types";

const POSTS = "posts";
const STAFF_NOTES = "staff-notes";

type Api = TestNextly["nextly"];
type Caller = Pick<DirectAPIConfig, "user" | "actor" | "overrideAccess">;
/** `keyId` is the id of the key a call passes, where it passes one. */
type Call = (api: Api, as: Caller, keyId?: string) => Promise<unknown>;

/** What a boot leaves for the calls: ids they name. */
interface Site {
  t: TestNextly;
  owner: string;
  other: string;
  /** The site's super-admin. */
  admin: string;
  note: string;
  readPosts: string;
  /** A role, a key and an email provider the calls change. */
  role: string;
  keyId: string;
  provider: string;
}
let site: Site;
let made = 0;

const PROVIDER = {
  name: "Mail",
  type: "resend",
  fromEmail: "from@example.test",
  configuration: { apiKey: "test-key" },
  isActive: false,
  isDefault: false,
} as const;

/**
 * The namespaces of an instance that ask no caller of their own here, and why.
 * One that is neither here nor among the calls below fails the test that lists
 * them, so a new one says how it reads its caller.
 */
const NO_CALLER_OF_ITS_OWN: Record<string, string> = {
  access: "answers about the person it is asked about",
  files: "reads the entry as its collection does",
  forms: "submits as a visitor does",
  notices: "names the person whose inbox it is",
  principals: "tells who a plugin's signed-in person is, and reads no content",
  rateLimit:
    "removes the limit store's expired entries, whoever asks, and reads no content",
};

/** The releases take their caller by other names. */
const forReleases = (
  { user, actor, overrideAccess }: Caller,
  keyId?: string
) => ({
  userId: String(user?.id),
  overrideAccess,
  ...(actor === undefined ? {} : { authenticatedScope: actor }),
  ...(keyId === undefined ? {} : { apiKeyId: keyId }),
});

/** Each call asks a permission the key without rights lacks. */
const CALLS: Record<string, Call> = {
  "users.find": (api, as) => api.users.find(as),
  "users.findByID": (api, as) => api.users.findByID({ id: site.other, ...as }),
  "users.update": (api, as) =>
    api.users.update({ id: site.other, data: { name: "Renamed" }, ...as }),
  "users.create": (api, as) => {
    made += 1;
    return api.users.create({
      email: `made-${made}@example.test`,
      password: "Str0ng!Passw0rd#2026",
      data: { name: "Made by a call" },
      ...as,
    });
  },
  "roles.find": (api, as) => api.roles.find(as),
  "roles.update": (api, as) =>
    api.roles.update({ id: site.role, data: { name: "Renamed" }, ...as }),
  "roles.setPermissions": (api, as) =>
    api.roles.setPermissions({
      roleId: site.role,
      permissionIds: [site.readPosts],
      ...as,
    }),
  "roles.create": (api, as) => {
    made += 1;
    return api.roles.create({
      data: {
        name: `Made ${made}`,
        slug: `made-${made}`,
        permissionIds: [site.readPosts],
      },
      ...as,
    });
  },
  "permissions.find": (api, as) => api.permissions.find(as),
  "apiKeys.list": (api, as) => api.apiKeys.list(as),
  "emailProviders.find": (api, as) => api.emailProviders.find(as),
  "emailProviders.create": (api, as) =>
    api.emailProviders.create({ data: PROVIDER, ...as }),
  "emailProviders.update": (api, as) =>
    api.emailProviders.update({
      id: site.provider,
      data: { name: "Renamed" },
      ...as,
    }),
  "emailTemplates.find": (api, as) => api.emailTemplates.find(as),
  "emailDeliveries.find": (api, as) => api.emailDeliveries.find(as),
  "userFields.find": (api, as) => api.userFields.find(as),
  "webhooks.list": (api, as) => api.webhooks.list(as),
  "versions.list": (api, as) =>
    api.versions.list({ collection: STAFF_NOTES, id: site.note, ...as }),
  "contentEvents.list": (api, as) =>
    api.contentEvents.list({
      subject: { kind: "collection", slug: STAFF_NOTES, id: site.note },
      ...as,
    }),
  "translations.units": (api, as) =>
    api.translations.units({
      collection: STAFF_NOTES,
      id: site.note,
      locale: "de",
      ...as,
    }),
  rewriteField: async (api, as) => {
    made += 1;
    // Read as the server: what is asked here is the rewrite.
    const now = (await api.findByID({
      collection: STAFF_NOTES,
      id: site.note,
      overrideAccess: true,
    })) as unknown as Record<string, unknown>;
    return api.rewriteField({
      collection: STAFF_NOTES,
      id: site.note,
      field: "title",
      locale: "en",
      expectedVersion: String(now[DOCUMENT_VERSION_KEY]),
      set: { value: `Rewritten ${made}` },
      reason: "Asked by a test",
      ...as,
    });
  },
  "workflows.list": (api, as, keyId) =>
    api.workflows.list({
      ...as,
      ...(keyId === undefined ? {} : { apiKeyId: keyId }),
    }),
  "media.find": (api, as) => api.media.find(as),
  "releases.find": (api, as, keyId) =>
    api.releases.find(forReleases(as, keyId)),
  "releases.create": (api, as, keyId) =>
    api.releases.create({
      title: "Made by a call",
      ...forReleases(as, keyId),
    }),
};

/** Calls that answer who may not read an entry as if there were none. */
const HIDES_ITS_ENTRY = new Set([
  "contentEvents.list",
  "translations.units",
  "rewriteField",
]);

/** Calls only a signed-in person may make, whatever a key may do. */
const PERSONS_CALLS: [string, Call][] = [
  [
    "apiKeys.create",
    (api, as) =>
      api.apiKeys.create({
        userId: String(as.user?.id),
        name: "Made by a call",
        tokenType: "read-only",
        expiresIn: "7d",
        ...as,
      }),
  ],
  [
    "apiKeys.update",
    (api, as) => api.apiKeys.update({ id: site.keyId, name: "Renamed", ...as }),
  ],
];

/** Calls any key or person may make: only whom they name can refuse them. */
const OPEN_CALLS: [string, Call][] = [
  ["fieldGroups.find", (api, as) => api.fieldGroups.find(as)],
  ["ai.status", (api, as) => api.ai.status(as)],
];

/** What a caller is told `collection` links to, or that there is no such collection. */
async function described(
  api: Api,
  as: Caller,
  collection: string
): Promise<string> {
  const answer = await api.fields.describe({ collection, ...as });
  if (answer.kind !== "described") return answer.kind;
  const links = answer.source.fields.flatMap(field => field.linksTo ?? []);
  return `links to ${links.join(", ") || "nothing"}`;
}

/** Calls that answer with something other than yes or a refusal. */
const OTHER_CALLS: Record<string, Call> = {
  ...Object.fromEntries(OPEN_CALLS),
  ...Object.fromEntries(PERSONS_CALLS),
  // What the trash shows: how many deleted entries of the staff's notes.
  "trash.list": async (api, as) =>
    (await api.trash.list({ collection: STAFF_NOTES, ...as })).items.length,
  // The permission is asked before the job, or the email, is looked for.
  "fields.describe": (api, as) => described(api, as, STAFF_NOTES),
  // Whose link to the staff's notes is told of only to who may read those.
  "fields.describe.links": (api, as) => described(api, as, POSTS),
  "jobs.retry": (api, as) => api.jobs.retry({ id: "no-such-job", ...as }),
  "email.cancelQueued": (api, as) =>
    api.email.cancelQueued({ id: "no-such-email", ...as }),
};

interface Asked {
  call: string;
  /** Whom the call names: the keys' owner, unless it says otherwise. */
  names?: "owner" | "other" | "admin" | "nobody";
  passesItsKey?: boolean;
  trusted?: boolean;
  /** Made on an instance whose own key is this one. */
  instancesKey?: "narrow" | "whole";
  /** Made on an instance that trusts every call, by one that says nothing of trust. */
  onATrustingInstance?: boolean;
  /** Made by work the handler leaves running when it answers. */
  afterTheAnswer?: boolean;
  /** Made by background work Nextly starts from the handler's request. */
  madeBy?: "sweep" | "event";
}

/** Whom a plugin's service call names, and what it is made in. */
interface Service {
  names: "owner" | "other";
  amongPeople?: boolean;
}

/** The scopes an instance of its own may be made with. */
const instanceScopes = new Map<string, AuthenticatedScope>();
/** The work a handler left running, and what lets it go on. */
let leftRunning: Promise<string> | undefined;
let goOn: () => void = () => {};

/** What a call came to: `answered`, a number or a word it answers, or its refusal. */
async function comesTo(
  asked: Asked,
  passed: { actor?: AuthenticatedScope; keyId?: string }
): Promise<string> {
  const run = CALLS[asked.call] ?? OTHER_CALLS[asked.call];
  if (run === undefined) throw new Error(`no call ${asked.call}`);
  const { names = "owner" } = asked;
  const trusting = asked.onATrustingInstance === true;
  const api = trusting
    ? new Nextly({ overrideAccess: true })
    : asked.instancesKey === undefined
      ? site.t.nextly
      : new Nextly({
          user: { id: site.owner },
          actor: instanceScopes.get(asked.instancesKey),
        });
  try {
    const found = await run(
      api,
      {
        ...(names === "nobody" ? {} : { user: { id: site[names] } }),
        ...(trusting ? {} : { overrideAccess: asked.trusted === true }),
        ...(asked.passesItsKey === true ? { actor: passed.actor } : {}),
      },
      asked.passesItsKey === true ? passed.keyId : undefined
    );
    return typeof found === "number" || typeof found === "string"
      ? String(found)
      : "answered";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

const SWEEP = "keys-request:ask";
/** What the plugin's sweep asks, and what its call came to. */
let sweepAsks: Asked | undefined;
let sweepCameTo = "";

/** What a call came to in the pass that delivers durable events after a response. */
async function inADelivery(asked: Asked): Promise<string> {
  let answer = "no pass ran";
  let pass: () => void | Promise<void> = () => {};
  new DurableEventsKick({
    adapter: () => site.t.adapter,
    subscribers: () => createDurableSubscribers(),
    // As Next's `after()` does: run later, in the request's own context.
    loadAfter: () => callback => {
      pass = AsyncResource.bind(callback);
    },
    dispatch: async () => {
      answer = await comesTo(asked, {});
    },
  }).offer();
  await pass();
  return answer;
}

const caller = definePlugin({
  name: "@test/keys-request",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    jobs: [
      defineJob({
        slug: SWEEP,
        sweep: true,
        handler: async () => {
          if (sweepAsks) sweepCameTo = await comesTo(sweepAsks, {});
        },
      }),
    ],
    routes: [
      {
        siteWide: false,
        method: "POST",
        path: "/ask",
        handler: async (req, ctx) => {
          const asked = (await req.json()) as Asked;
          const passed = {
            actor: ctx.authenticatedScope,
            keyId: ctx.caller?.apiKeyId,
          };
          if (asked.madeBy === "event") {
            return Response.json({ answer: await inADelivery(asked) });
          }
          if (asked.madeBy === "sweep") {
            sweepAsks = asked;
            sweepCameTo = "no sweep ran";
            await ctx.services.jobs.runSweepNow(SWEEP);
            return Response.json({ answer: sweepCameTo });
          }
          if (asked.afterTheAnswer !== true) {
            return Response.json({ answer: await comesTo(asked, passed) });
          }
          const answered = new Promise<void>(resolve => {
            goOn = resolve;
          });
          leftRunning = answered.then(() => comesTo(asked, passed));
          return Response.json({ answer: "started" });
        },
      },
      {
        siteWide: false,
        method: "POST",
        path: "/history",
        // The plugin's own services, asked as the person the body names: the
        // history, or, in an operation made as a person of a plugin's own
        // kind, the workflow of a collection only some may read.
        handler: async (req, ctx) => {
          const { names, amongPeople } = (await req.json()) as Service;
          try {
            if (amongPeople === true) {
              const member = makePrincipal("test:member", "m1", {});
              await runAsPrincipal(member, () =>
                ctx.services.workflows.definitionOf(
                  { collection: STAFF_NOTES },
                  {
                    as: "user",
                    user: { id: site[names] as AuthUserId, email: "" },
                  }
                )
              );
              return Response.json({ answer: "answered" });
            }
            const versions = await ctx.services.versions.list(
              {
                scopeKind: "collection",
                scopeSlug: STAFF_NOTES,
                entryId: site.note,
              },
              {},
              { as: "user", user: { id: site[names] as AuthUserId, email: "" } }
            );
            return Response.json({
              answer: versions.length > 0 ? "answered" : "none",
            });
          } catch (error) {
            return Response.json({
              answer: (error as { code?: string }).code ?? String(error),
            });
          }
        },
      },
    ],
  },
});

describeEachDialect("a call inside a key's request", dialect => {
  /** What a request carries to say who makes it. */
  type Credential = Record<string, string>;
  /** A key that may only read posts, and one that may do all its owner may. */
  let narrow: Credential;
  let whole: Credential;
  /** The same two, of the site's super-admin. */
  let adminsNarrow: Credential;
  let adminsWhole: Credential;
  /** The keys' owner, signed in. */
  let signedIn: Credential;
  /** Whose key each read of a post over REST ran under. */
  const readUnder: (string | undefined)[] = [];

  beforeAll(async () => {
    const t = await createTestNextly({
      dialect,
      plugins: [caller],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      collections: [POSTS, STAFF_NOTES].map(slug =>
        defineCollection({
          slug,
          versions: true,
          localized: true,
          fields: [
            text({ name: "title", localized: true }),
            ...(slug === POSTS
              ? [relationship({ name: "note", relationTo: STAFF_NOTES })]
              : []),
          ],
          ...(slug === POSTS
            ? {
                hooks: {
                  beforeRead: [
                    () => {
                      readUnder.push(keyOfScope(currentCallerScope())?.ownerId);
                    },
                  ],
                },
              }
            : {}),
        })
      ),
    });
    await seedPermissionsAndRolePresets();
    const services = new ServiceContainer(t.adapter);
    const rows = await t.adapter.select<{ id: string; slug: string }>(
      "permissions",
      {}
    );
    const readPosts = String(rows.find(row => row.slug === "read-posts")?.id);
    const everything = await services.roles.createRole({
      name: "Everything",
      slug: "everything",
      permissionIds: rows.map(row => String(row.id)),
    });
    const postsOnly = await services.roles.createRole({
      name: "Posts only",
      slug: "posts-only",
      permissionIds: [readPosts],
    });
    // The first person an instance makes is its super-admin.
    const admin = await seedLiveAuthor(t);
    const owner = await seedLiveAuthor(t);
    await services.userRoles.assignRoleToUser(owner, everything.id);
    const other = await seedLiveAuthor(t);
    const { item } = (await t.nextly.create({
      collection: STAFF_NOTES,
      data: { title: "For staff" },
      overrideAccess: true,
    })) as unknown as { item: { id: string } };
    const apiKeys = t.getService("apiKeyService") as unknown as {
      createApiKey: (
        userId: string,
        input: Record<string, unknown>
      ) => Promise<{ key: string }>;
    };
    const keyOf = async (input: Record<string, unknown>, of = owner) =>
      (
        await apiKeys.createApiKey(of, {
          name: "key",
          expiresIn: "unlimited",
          ...input,
        })
      ).key;
    const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
    const { item: gone } = (await t.nextly.create({
      collection: STAFF_NOTES,
      data: { title: "Deleted" },
      overrideAccess: true,
    })) as unknown as { item: { id: string } };
    await t.nextly.delete({
      collection: STAFF_NOTES,
      id: String(gone.id),
      overrideAccess: true,
    });
    const provider = (await t.nextly.emailProviders.create({
      data: PROVIDER,
      overrideAccess: true,
    })) as unknown as { item: { id: string } };
    const [firstKey] = await (async () => {
      await keyOf({ tokenType: "read-only" });
      return t.nextly.apiKeys.list({ overrideAccess: true });
    })();
    site = {
      t,
      owner,
      other,
      admin,
      note: String(item.id),
      readPosts,
      role: postsOnly.id,
      keyId: String(firstKey?.id),
      provider: String(provider.item.id),
    };
    const mayReadPosts = { tokenType: "role-based", roleId: postsOnly.id };
    const mayAll = { tokenType: "full-access" };
    const keys = {
      narrow: await keyOf(mayReadPosts),
      whole: await keyOf(mayAll),
    };
    narrow = bearer(keys.narrow);
    whole = bearer(keys.whole);
    adminsNarrow = bearer(await keyOf(mayReadPosts, admin));
    adminsWhole = bearer(await keyOf(mayAll, admin));
    for (const [name, rawKey] of Object.entries(keys)) {
      const checked = await t.nextly.access.checkApiKey({ rawKey });
      if (!checked.valid || checked.actor === undefined) {
        throw new Error(`the ${name} key is not valid`);
      }
      instanceScopes.set(name, checked.actor);
    }
    const token = await signAccessToken(
      buildClaims({
        userId: owner,
        email: `${owner}@example.test`,
        name: "Owner",
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      String(process.env.NEXTLY_SECRET)
    );
    signedIn = {
      cookie: `nextly_session=${token}`,
      origin: "http://localhost",
    };
  }, 120_000);

  afterAll(async () => {
    await site.t.destroy();
  });

  async function answer(
    credential: Credential,
    asked: Asked | Service,
    route = "ask"
  ): Promise<string> {
    const path = ["plugins", "@test", "keys-request", route];
    const response = await createDynamicHandlers().POST(
      new Request(`http://localhost/admin/api/${path.join("/")}`, {
        method: "POST",
        headers: {
          ...credential,
          "content-type": "application/json",
        },
        body: JSON.stringify(asked),
      }),
      { params: Promise.resolve({ params: path }) }
    );
    return ((await response.json()) as { answer: string }).answer;
  }

  it("asks every namespace of the instance that reads a caller", () => {
    const isNamespace = (value: unknown) =>
      typeof value === "object" &&
      value !== null &&
      Object.values(value).some(member => typeof member === "function");
    const namespaces = Object.entries(site.t.nextly)
      .filter(([, value]) => isNamespace(value))
      .map(([name]) => name);
    const asked = new Set([
      ...Object.keys(CALLS).map(call => call.split(".")[0]),
      ...Object.keys(OTHER_CALLS).map(call => call.split(".")[0]),
      ...Object.keys(NO_CALLER_OF_ITS_OWN),
    ]);
    expect(namespaces.length).toBeGreaterThan(15);
    expect(namespaces.filter(name => !asked.has(name))).toEqual([]);
    // Each exception is one: a namespace that is there, and none that is asked.
    const calls = [...Object.keys(CALLS), ...Object.keys(OTHER_CALLS)];
    expect(
      Object.keys(NO_CALLER_OF_ITS_OWN).filter(
        name =>
          !namespaces.includes(name) ||
          calls.some(call => call.startsWith(`${name}.`))
      )
    ).toEqual([]);
  });

  it.each(OPEN_CALLS)("%s is refused only for whom it names", async call => {
    expect({
      narrow: await answer(narrow, { call }),
      other: await answer(whole, { call, names: "other" }),
      person: await answer(signedIn, { call, names: "other" }),
    }).toEqual({ narrow: "answered", other: "FORBIDDEN", person: "answered" });
  });

  it("lists the deleted entries the request's key may read", async () => {
    const call = "trash.list";
    expect({
      narrow: await answer(narrow, { call }),
      passed: await answer(narrow, { call, passesItsKey: true }),
      whole: await answer(whole, { call }),
      other: await answer(whole, { call, names: "other" }),
    }).toEqual({ narrow: "0", passed: "0", whole: "1", other: "FORBIDDEN" });
  });

  it.each([
    ["not", {}],
    ["itself", { trusted: true }],
    ["by its instance", { onATrustingInstance: true }],
  ])(
    "describes to a key what that key may read, the call trusted %s",
    async (_how, trust) => {
      const source = { call: "fields.describe", ...trust };
      const links = { call: "fields.describe.links", ...trust };
      const toStaffNotes = `links to ${STAFF_NOTES}`;
      expect({
        narrow: await answer(narrow, source),
        whole: await answer(whole, source),
        person: await answer(signedIn, source),
        other: await answer(whole, { ...source, names: "other" }),
        nobody: await answer(whole, { ...source, names: "nobody" }),
        narrowsLinks: await answer(narrow, links),
        wholesLinks: await answer(whole, links),
        personsLinks: await answer(signedIn, links),
      }).toEqual({
        narrow: "no-such-source",
        whole: "links to nothing",
        person: "links to nothing",
        other: "FORBIDDEN",
        nobody: "no-such-source",
        narrowsLinks: "links to nothing",
        wholesLinks: toStaffNotes,
        personsLinks: toStaffNotes,
      });
    }
  );

  it.each(["jobs.retry", "email.cancelQueued"])(
    "%s asks its permission of the request's key",
    async call => {
      expect({
        narrow: await answer(narrow, { call }),
        whole: await answer(whole, { call }),
        other: await answer(whole, { call, names: "other" }),
      }).toEqual({
        narrow: "FORBIDDEN",
        whole: "NOT_FOUND",
        other: "FORBIDDEN",
      });
    }
  );

  it.each(PERSONS_CALLS)(
    "%s is a signed-in person's to make, never a key's",
    async call => {
      expect({
        narrow: await answer(narrow, { call }),
        whole: await answer(whole, { call }),
        passed: await answer(whole, { call, passesItsKey: true }),
        other: await answer(whole, { call, names: "other" }),
        person: await answer(signedIn, { call }),
      }).toEqual({
        narrow: "FORBIDDEN",
        whole: "FORBIDDEN",
        passed: "FORBIDDEN",
        other: "FORBIDDEN",
        person: "answered",
      });
    }
  );

  it("holds a super-admin's key to what that key may", async () => {
    const asked = { call: "users.find", names: "admin" } as const;
    expect({
      narrow: await answer(adminsNarrow, asked),
      whole: await answer(adminsWhole, asked),
      other: await answer(adminsWhole, { call: "users.find", names: "other" }),
    }).toEqual({ narrow: "FORBIDDEN", whole: "answered", other: "FORBIDDEN" });
  });

  it("is an instance's own key's, for a call that names nobody", async () => {
    const asked = { call: "users.find", names: "nobody" } as const;
    expect({
      wholeInNarrow: await answer(narrow, { ...asked, instancesKey: "whole" }),
      narrowInWhole: await answer(whole, { ...asked, instancesKey: "narrow" }),
    }).toEqual({ wholeInNarrow: "answered", narrowInWhole: "FORBIDDEN" });
  });

  it("is the request's key's on such an instance, for a call that names its owner", async () => {
    const call = "users.find";
    expect({
      wholeInNarrow: await answer(narrow, { call, instancesKey: "whole" }),
      narrowInWhole: await answer(whole, { call, instancesKey: "narrow" }),
    }).toEqual({ wholeInNarrow: "FORBIDDEN", narrowInWhole: "answered" });
  });

  it("stays the request's key's for work a handler leaves running", async () => {
    const after = async (credential: Credential, asked: Asked) => {
      const started = await answer(credential, {
        ...asked,
        afterTheAnswer: true,
      });
      expect(started).toBe("started");
      goOn();
      return leftRunning;
    };
    const call = "users.find";
    expect({
      narrow: await after(narrow, { call }),
      whole: await after(whole, { call }),
      other: await after(whole, { call, names: "other" }),
    }).toEqual({ narrow: "FORBIDDEN", whole: "answered", other: "FORBIDDEN" });
  });

  it.each(["sweep", "event"] as const)(
    "is nobody's request in a %s Nextly runs from it",
    async madeBy => {
      const call = "users.find";
      expect({
        owner: await answer(narrow, { call, madeBy }),
        other: await answer(whole, { call, madeBy, names: "other" }),
        admin: await answer(narrow, { call, madeBy, names: "admin" }),
      }).toEqual({ owner: "answered", other: "FORBIDDEN", admin: "answered" });
    }
  );

  it("asks a plugin's history reads of the request's key", async () => {
    expect({
      narrow: await answer(narrow, { names: "owner" }, "history"),
      whole: await answer(whole, { names: "owner" }, "history"),
      person: await answer(signedIn, { names: "owner" }, "history"),
    }).toEqual({ narrow: "FORBIDDEN", whole: "answered", person: "answered" });
  });

  it("asks the request's key in an operation made as a plugin's own person", async () => {
    const asked = { names: "owner", amongPeople: true } as const;
    expect({
      narrow: await answer(narrow, asked, "history"),
      whole: await answer(whole, asked, "history"),
    }).toEqual({ narrow: "NOT_FOUND", whole: "answered" });
  });

  it("knows whose key made a REST request, and whose a checked key is", async () => {
    expect(keyOfScope(instanceScopes.get("narrow"))?.ownerId).toBe(site.owner);
    readUnder.length = 0;
    const path = ["collections", POSTS, "entries"];
    const response = await createDynamicHandlers().GET(
      new Request(`http://localhost/admin/api/${path.join("/")}`, {
        headers: narrow,
      }),
      { params: Promise.resolve({ params: path }) }
    );
    expect(response.status).toBe(200);
    expect(readUnder).toEqual([site.owner]);
  });

  describe.each(Object.keys(CALLS))("%s", call => {
    const refused = HIDES_ITS_ENTRY.has(call) ? "NOT_FOUND" : "FORBIDDEN";

    it("is refused to a key that may not, whether or not the call passes it", async () => {
      expect({
        named: await answer(narrow, { call }),
        passed: await answer(narrow, { call, passesItsKey: true }),
      }).toEqual({ named: refused, passed: refused });
    });

    it("answers a key that may, whether or not the call passes it", async () => {
      expect({
        named: await answer(whole, { call }),
        passed: await answer(whole, { call, passesItsKey: true }),
      }).toEqual({ named: "answered", passed: "answered" });
    });

    it("is refused where it names somebody else and passes no key", async () => {
      expect({
        // The site's super-admin, who may make every call: neither judged as
        // that person nor as the key.
        narrow: await answer(narrow, { call, names: "admin" }),
        whole: await answer(whole, { call, names: "admin" }),
      }).toEqual({ narrow: "FORBIDDEN", whole: "FORBIDDEN" });
    });

    it("answers a trusted call, whoever it names", async () => {
      expect(await answer(narrow, { call, trusted: true })).toBe("answered");
      expect(
        await answer(narrow, { call, names: "other", trusted: true })
      ).toBe("answered");
    });

    it("answers a signed-in person who may, and judges whom they name", async () => {
      expect({
        named: await answer(signedIn, { call }),
        other: await answer(signedIn, { call, names: "other" }),
      }).toEqual({ named: "answered", other: refused });
    });

    it("answers the person a call names outside any request", async () => {
      await expect(
        CALLS[call]!(site.t.nextly, {
          user: { id: site.owner },
          overrideAccess: false,
        })
      ).resolves.toBeDefined();
    });
  });
});
