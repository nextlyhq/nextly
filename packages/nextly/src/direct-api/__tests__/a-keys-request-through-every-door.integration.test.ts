/**
 * Whom the site's own code is judged as in a request an API key made, through
 * each door such a request comes in by.
 *
 * The site's rules, hooks and event handlers each make a checked Direct API
 * call that names the request's user. It is judged by the key, so a key that
 * lacks the call's permission is refused it and one that has it is answered;
 * and both keys, who may do what the door itself asks, are served by the door.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { siteActorFor } from "../../api/command-door/site-actor";
import { PATCH as changeSingle } from "../../api/singles-detail";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import {
  requireApiKeyAuth,
  requireAuthentication,
} from "../../auth/middleware";
import {
  defineCollection,
  defineSingle,
  relationship,
  text,
} from "../../config";
import { seedLiveAuthor } from "../../domains/releases/__tests__/helpers/live-author";
import { getEventBus } from "../../events/event-bus";
import { seedPermissionsAndRolePresets } from "../../init/seed-permissions";
import { describeEachDialect } from "../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../plugins/plugin-context";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { ServiceContainer } from "../../services/index";
import type { AuthUserId } from "../../types/auth";

const POSTS = "posts";
const NOTES = "notes";
/** Read by no code of the site's: the trash shows no collection whose reads are. */
const PLAIN = "plain";
const HOME = "home";

let t: TestNextly;
let owner = "";
let other = "";
/** What each call the site's code made in the request came to. */
let asked: string[] = [];
let listening = false;
/** Another request the site's code authenticates before it asks, where set. */
let alsoAuthenticates: Record<string, string> | undefined;
/** Whom that came to each time. */
let alsoCameTo: string[] = [];

const codeOf = (error: unknown) =>
  (error as { code?: string }).code ?? String(error);

/** The checked call the site's code makes, naming the request's user. */
async function ask(): Promise<string> {
  try {
    await t.nextly.users.find({ user: { id: owner }, overrideAccess: false });
    return "answered";
  } catch (error) {
    return codeOf(error);
  }
}
const asks = async () => {
  if (!listening) return;
  if (alsoAuthenticates !== undefined) {
    const caller = await requireAuthentication(
      new Request("http://localhost/elsewhere", { headers: alsoAuthenticates })
    );
    alsoCameTo.push("userId" in caller ? caller.authMethod : "refused");
  }
  asked.push(await ask());
};
const asksAndAllows = async () => {
  await asks();
  return true;
};

/** Whom a content call names, and whether it is trusted. */
interface Named {
  names: "owner" | "other";
  trusted?: boolean;
}

const encoder = new TextEncoder();
const plugin = definePlugin({
  name: "@test/doors",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    routes: [
      {
        siteWide: false,
        method: "POST",
        path: "/stream",
        // A heading first, then one part for each call: all but the first
        // part are asked for once the route has returned.
        handler: async () => {
          let part = 0;
          return new Response(
            new ReadableStream({
              async pull(controller) {
                part += 1;
                if (part === 4) return controller.close();
                if (part > 1) await asks();
                controller.enqueue(encoder.encode(`${part},`));
              },
            })
          );
        },
      },
      {
        siteWide: false,
        method: "POST",
        path: "/content",
        // Each way to reach content, asked for the person the body names.
        handler: async (req, ctx) => {
          const { names, trusted } = (await req.json()) as Named;
          const user = { id: names === "owner" ? owner : other };
          const caller = { user, overrideAccess: trusted === true };
          const service = {
            as: trusted === true ? "system" : "user",
            user: { id: user.id as AuthUserId, email: "" },
          } as const;
          const { nextly } = t;
          const made = async () =>
            String(
              (
                (await nextly.create({
                  collection: POSTS,
                  data: { title: "Made" },
                  overrideAccess: true,
                })) as unknown as { item: { id: string } }
              ).item.id
            );
          const calls: Record<string, () => Promise<unknown>> = {
            find: () => nextly.find({ collection: POSTS, ...caller }),
            count: () => nextly.count({ collection: POSTS, ...caller }),
            "find, related": () =>
              nextly.find({ collection: NOTES, depth: 1, ...caller }),
            create: () =>
              nextly.create({
                collection: POSTS,
                data: { title: "x" },
                ...caller,
              }),
            update: async () =>
              nextly.update({
                collection: POSTS,
                id: await made(),
                data: { title: "y", _overwrite: true },
                ...caller,
              }),
            delete: async () =>
              nextly.delete({ collection: POSTS, id: await made(), ...caller }),
            findSingle: () => nextly.findSingle({ slug: HOME, ...caller }),
            updateSingle: () =>
              nextly.updateSingle({
                slug: HOME,
                data: { title: "z", _overwrite: true },
                ...caller,
              }),
            "services.listEntries": () =>
              ctx.services.collections.listEntries(POSTS, {}, service),
            "services.createEntry": () =>
              ctx.services.collections.createEntry(
                POSTS,
                { title: "s" },
                service
              ),
          };
          const answers: Record<string, string> = {};
          for (const [name, call] of Object.entries(calls)) {
            answers[name] = await call().then(() => "answered", codeOf);
          }
          return Response.json(answers);
        },
      },
    ],
  },
});

type Headers = Record<string, string>;
/** One door: a request a key that may read and change posts can make. */
type Door = (headers: Headers) => Promise<Response>;

const send = (
  headers: Headers,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  address: string,
  body?: unknown
): Promise<Response> => {
  const url = new URL(`http://localhost/admin/api/${address}`);
  const handlers = createDynamicHandlers();
  return handlers[method](
    new Request(url, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    {
      params: Promise.resolve({
        params: url.pathname.replace("/admin/api/", "").split("/"),
      }),
    }
  );
};

/** An entry made as the server, with nothing of it told to the site's code. */
async function entryOf(collection: string): Promise<string> {
  const was = listening;
  listening = false;
  const { item } = (await t.nextly.create({
    collection,
    data: { title: "An entry" },
    overrideAccess: true,
  })) as unknown as { item: { id: string } };
  listening = was;
  return String(item.id);
}
const post = () => entryOf(POSTS);

const ofSingle = (headers: Headers) =>
  new Request(`http://localhost/api/singles/${HOME}`, {
    method: "PATCH",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ title: "Changed", _overwrite: true }),
  });
const single = { params: Promise.resolve({ slug: HOME }) };

/** Every door behind which the site's code runs. */
const DOORS: Record<string, Door> = {
  "a list": h => send(h, "GET", `collections/${POSTS}/entries`),
  "a create": h =>
    send(h, "POST", `collections/${POSTS}/entries`, { title: "New" }),
  "a dashboard query": h =>
    send(h, "POST", "dashboard/query", {
      queries: [{ source: `collection:${POSTS}`, op: "list", limit: 5 }],
    }),
  "a restore from the trash": async h => {
    const id = await entryOf(PLAIN);
    await t.nextly.delete({ collection: PLAIN, id, overrideAccess: true });
    return send(h, "POST", "trash/restore", { collection: PLAIN, id });
  },
  "a document's events": async h =>
    send(
      h,
      "GET",
      `content-events?subject=collection&slug=${POSTS}&id=${await post()}`
    ),
  "a document's lock": async h =>
    send(h, "POST", "document-lock", {
      scopeKind: "collection",
      slug: POSTS,
      entryId: await post(),
    }),
  "a document's translation units": async h =>
    send(
      h,
      "GET",
      `collections/${POSTS}/entries/${await post()}/translation-units?locale=de`
    ),
  "the translation queue": h => send(h, "GET", "translations?locale=de"),
  "a Single's own handler": h =>
    changeSingle(ofSingle(h), single) as Promise<Response>,
  "a streamed answer of a plugin's route": h =>
    send(h, "POST", "plugins/@test/doors/stream", {}),
};

describeEachDialect("a key's request through every door", dialect => {
  /** Both may read and change content; `able` may read people too. */
  let narrow: Headers;
  let able: Headers;

  beforeAll(async () => {
    const access = {
      read: asksAndAllows,
      create: asksAndAllows,
      update: asksAndAllows,
      delete: asksAndAllows,
    };
    const hooks = {
      beforeRead: [asks],
      beforeChange: [asks],
    };
    const title = () => text({ name: "title", localized: true });
    t = await createTestNextly({
      dialect,
      plugins: [plugin],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      collections: [
        defineCollection({
          slug: POSTS,
          status: true,
          versions: true,
          localized: true,
          access,
          hooks,
          fields: [title()],
        }),
        defineCollection({
          slug: PLAIN,
          fields: [text({ name: "title" })],
        }),
        defineCollection({
          slug: NOTES,
          fields: [
            text({ name: "title" }),
            relationship({ name: "about", relationTo: POSTS }),
          ],
        }),
      ],
      singles: [
        defineSingle({
          slug: HOME,
          access: { read: asksAndAllows, update: asksAndAllows },
          hooks: { beforeRead: [asks] },
          fields: [title()],
        }),
      ],
    });
    await seedPermissionsAndRolePresets();
    const services = new ServiceContainer(t.adapter);
    const rows = await t.adapter.select<{ id: string; slug: string }>(
      "permissions",
      {}
    );
    // The first person an instance makes is its super-admin.
    await seedLiveAuthor(t);
    owner = await seedLiveAuthor(t);
    other = await seedLiveAuthor(t);
    const everything = await services.roles.createRole({
      name: "Everything",
      slug: "everything",
      permissionIds: rows.map(row => String(row.id)),
    });
    await services.userRoles.assignRoleToUser(owner, everything.id);
    // Somebody else who may do all of it: refused for whom they are, not for
    // what they may.
    await services.userRoles.assignRoleToUser(other, everything.id);
    const onContent = rows.filter(row =>
      [POSTS, NOTES, PLAIN, HOME].some(slug => row.slug.endsWith(`-${slug}`))
    );
    const people = rows.filter(row => row.slug === "read-users");
    const apiKeys = t.getService("apiKeyService") as unknown as {
      createApiKey: (
        userId: string,
        input: Record<string, unknown>
      ) => Promise<{ key: string }>;
    };
    const keyWith = async (name: string, holds: { id: string }[]) => {
      const role = await services.roles.createRole({
        name,
        slug: name,
        permissionIds: holds.map(row => String(row.id)),
      });
      const { key } = await apiKeys.createApiKey(owner, {
        name,
        tokenType: "role-based",
        roleId: role.id,
        expiresIn: "unlimited",
      });
      return { authorization: `Bearer ${key}` };
    };
    narrow = await keyWith("narrow", onContent);
    able = await keyWith("able", [...onContent, ...people]);
    const id = await post();
    await t.nextly.create({
      collection: NOTES,
      data: { title: "A note", about: id },
      overrideAccess: true,
    });
    getEventBus().on(`collection.${PLAIN}.created`, asks);
    listening = true;
  }, 120_000);

  afterAll(async () => {
    listening = false;
    getEventBus().off(`collection.${PLAIN}.created`, asks);
    await t.destroy();
  });

  /** What the door answered, and what the site's calls behind it came to. */
  async function through(door: Door, headers: Headers) {
    asked = [];
    const response = await door(headers);
    const body = await response.text();
    return {
      served: response.ok || `${response.status} ${body.slice(0, 200)}`,
      calls: [...new Set(asked)],
    };
  }

  it.each(Object.entries(DOORS))("%s", async (_name, door) => {
    expect({
      narrow: await through(door, narrow),
      able: await through(door, able),
    }).toEqual({
      narrow: { served: true, calls: ["FORBIDDEN"] },
      able: { served: true, calls: ["answered"] },
    });
  });

  it("a request whose code authenticates another one, by a session or a key", async () => {
    const token = await signAccessToken(
      buildClaims({
        userId: owner,
        email: "owner@example.com",
        name: "",
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET ?? ""
    );
    const others = {
      session: { cookie: `nextly_session=${token}` },
      "api-key": able,
    };
    for (const [method, headers] of Object.entries(others)) {
      alsoCameTo = [];
      alsoAuthenticates = headers;
      try {
        expect(await through(DOORS["a create"]!, narrow), method).toEqual({
          served: true,
          calls: ["FORBIDDEN"],
        });
      } finally {
        alsoAuthenticates = undefined;
      }
      // The other request was somebody, who may make the call.
      expect(new Set(alsoCameTo)).toEqual(new Set([method]));
    }
  });

  it("the command door's handle to the site", async () => {
    const calls = async (headers: Headers) => {
      asked = [];
      const request = new Request("http://localhost/admin/api/command", {
        headers,
      });
      const { runForRequest } = await import("../../auth/caller-scope");
      await runForRequest(request, async () => {
        const key = await requireApiKeyAuth(request);
        if (key === null || "statusCode" in key) throw new Error("no key");
        const actor = await siteActorFor(t.adapter)({ kind: "api-key", key });
        const site = actor.site.forAccess({
          kind: "person",
          person: { id: owner, name: "The key" },
        } as never);
        await site.nextly.find({ collection: POSTS });
      });
      return [...new Set(asked)];
    };
    expect({ narrow: await calls(narrow), able: await calls(able) }).toEqual({
      narrow: ["FORBIDDEN"],
      able: ["answered"],
    });
  });

  it("content is the key's for its owner, refused for somebody else, and answered to trusted code", async () => {
    listening = false;
    const contentFor = async (named: Named) =>
      (await (
        await send(able, "POST", "plugins/@test/doors/content", named)
      ).json()) as Record<string, string>;
    const forOwner = await contentFor({ names: "owner" });
    const forOther = await contentFor({ names: "other" });
    const trusted = await contentFor({ names: "other", trusted: true });
    listening = true;
    const every = (answer: string) =>
      Object.fromEntries(Object.keys(forOwner).map(name => [name, answer]));
    expect(Object.keys(forOwner).length).toBeGreaterThan(9);
    expect(forOwner).toEqual(every("answered"));
    expect(forOther).toEqual(every("FORBIDDEN"));
    expect(trusted).toEqual(every("answered"));
  });
});
