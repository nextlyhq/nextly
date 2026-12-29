/**
 * The AI settings pages' read-only routes and where the pages are hosted:
 * each configured provider's warnings, address (never a credential) and
 * models for each role; whether keys can be saved here; what the Add provider
 * guide says of each kind; people's names by id; the site's collections,
 * Singles and their top-level fields; and the "AI" Settings group with its
 * three pages, each opened only by those who manage the AI settings.
 */
import type { PluginRoute, PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { aiPlugin } from "../plugin";
import { resolveOptions } from "../options";

import type { ContentView, ModelsView, PeopleView } from "./contract";
import { adminViewRoutes } from "./routes";

const OPTIONS = resolveOptions({
  providers: [
    { kind: "openai" },
    { kind: "google" },
    {
      kind: "openai-compatible",
      id: "remote",
      baseURL: "http://models.example.com/v1",
    },
    {
      kind: "openai-compatible",
      id: "ollama",
      baseURL: "http://localhost:11434/v1",
    },
  ],
});

function route(path: string): PluginRoute {
  const found = adminViewRoutes(OPTIONS).find(each => each.path === path);
  if (found === undefined) throw new Error(`no route ${path}`);
  return found;
}

/** A route context with only what these routes read. */
function context(options: {
  sealThrows?: boolean;
  people?: { id: string; name: string | null }[];
}): PluginRouteContext {
  return {
    security: {
      sealed: {
        seal: () => {
          if (options.sealThrows) throw new Error("no NEXTLY_SECRET");
          return "sealed";
        },
        open: () => {
          throw new Error("not opened here");
        },
      },
    },
    services: {
      users: {
        // As the host's facade answers: a call that names no caller is a
        // signed-out visitor's, and is refused.
        listUsersByIds: (
          ids: string[],
          opts?: { as?: string; user?: unknown }
        ) =>
          opts?.as === undefined && opts?.user === undefined
            ? Promise.reject(
                Object.assign(new Error("Authentication required."), {
                  code: "AUTH_REQUIRED",
                })
              )
            : Promise.resolve(
                (options.people ?? []).filter(person => ids.includes(person.id))
              ),
      },
    },
  } as unknown as PluginRouteContext;
}

async function answer<T>(
  path: string,
  url: string,
  ctx: PluginRouteContext
): Promise<T> {
  const response = await route(path).handler(new Request(url), ctx);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  return (await response.json()) as T;
}

describe("GET /admin-view/models", () => {
  it("gives each provider its warnings, an OpenAI-compatible address, and models for each role", async () => {
    const view = await answer<ModelsView>(
      "/admin-view/models",
      "http://site.test/x",
      context({})
    );
    expect(
      view.providers.map(({ id, address, warnings }) => ({
        id,
        address,
        warnings,
      }))
    ).toEqual([
      { id: "openai", address: null, warnings: [] },
      { id: "google", address: null, warnings: ["free-tier-may-train"] },
      {
        id: "remote",
        address: "http://models.example.com/v1",
        warnings: ["unencrypted-address"],
      },
      {
        id: "ollama",
        address: "http://localhost:11434/v1",
        warnings: ["local-model-best-effort"],
      },
    ]);
    const openai = view.providers[0];
    expect(openai?.candidates.embedding?.length).toBeGreaterThan(0);
    // A model listed for a role can serve it: no embedding model writes.
    const writer = openai?.candidates.writer ?? [];
    const embedding = new Set(openai?.candidates.embedding ?? []);
    expect(writer.length).toBeGreaterThan(0);
    expect(writer.filter(model => embedding.has(model))).toEqual([]);
  });

  it("says whether keys can be saved here, by a seal it throws away", async () => {
    const withSecret = await answer<ModelsView>(
      "/admin-view/models",
      "http://site.test/x",
      context({})
    );
    const without = await answer<ModelsView>(
      "/admin-view/models",
      "http://site.test/x",
      context({ sealThrows: true })
    );
    expect(withSecret.secretPresent).toBe(true);
    expect(without.secretPresent).toBe(false);
  });

  it("describes each kind for the Add provider guide: its key's variables and fixed warnings", async () => {
    const { kinds } = await answer<ModelsView>(
      "/admin-view/models",
      "http://site.test/x",
      context({})
    );
    const byKind = Object.fromEntries(kinds.map(kind => [kind.kind, kind]));
    expect(byKind.openai).toEqual({
      kind: "openai",
      keySets: [{ variables: ["OPENAI_API_KEY"] }],
      warnings: [],
    });
    expect(byKind.mistral?.warnings).toEqual(["free-tier-may-train"]);
    expect(byKind.gateway?.warnings).toEqual([
      "gateway-falls-back-to-vercel-keys",
    ]);
    expect(byKind.azure?.keySets).toEqual([{ variables: ["AZURE_API_KEY"] }]);
    // Bedrock's are alternatives: its API key alone, or the whole IAM set.
    expect(byKind.bedrock?.keySets).toEqual([
      { variables: ["AWS_BEARER_TOKEN_BEDROCK"] },
      {
        variables: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
        temporary: "AWS_SESSION_TOKEN",
      },
    ]);
    expect(byKind["openai-compatible"]).toEqual({
      kind: "openai-compatible",
      keySets: [],
      warnings: [],
    });
  });
});

describe("GET /admin-view/people", () => {
  it("names each person asked for, and null for one with no name or no account", async () => {
    const view = await answer<PeopleView>(
      "/admin-view/people",
      "http://site.test/x?ids=u1,u2,u3",
      context({
        people: [
          { id: "u1", name: "Ada Lovelace" },
          { id: "u2", name: null },
        ],
      })
    );
    expect(view.people).toEqual({ u1: "Ada Lovelace", u2: null, u3: null });
  });

  it("answers null for an id that names an object's own property, never dropping it", async () => {
    const view = await answer<PeopleView>(
      "/admin-view/people",
      "http://site.test/x?ids=__proto__,constructor",
      context({ people: [] })
    );
    expect(Object.hasOwn(view.people, "__proto__")).toBe(true);
    expect(view.people.__proto__).toBeNull();
    expect(view.people.constructor).toBeNull();
  });

  it("refuses an id that is not one, before anything is read", async () => {
    const asked: string[][] = [];
    const ctx = {
      services: {
        users: {
          listUsersByIds: (ids: string[]) => {
            asked.push(ids);
            return Promise.resolve([]);
          },
        },
      },
    } as unknown as PluginRouteContext;
    await expect(
      route("/admin-view/people").handler(
        new Request("http://site.test/x?ids=u1,%27%20or%201=1"),
        ctx
      )
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(asked).toEqual([]);
  });
});

/** A route context whose registry lists `pages` of collections, and `singles`. */
function contentContext(
  pages: unknown[][],
  singles: unknown[],
  asked: unknown[] = []
): PluginRouteContext {
  return {
    services: {
      collections: {
        listCollections: (options: { page: number }, context: unknown) => {
          asked.push({ ...options, context });
          const data = pages[options.page - 1] ?? [];
          return Promise.resolve({
            data,
            pagination: { hasMore: options.page < pages.length },
          });
        },
      },
      singles: {
        // The registry's own paging: `limit` from `offset`, with the total.
        list: ({ limit, offset }: { limit: number; offset: number }) => {
          asked.push({ singles: { limit, offset } });
          return Promise.resolve({
            data: singles.slice(offset, offset + limit),
            total: singles.length,
          });
        },
      },
    },
  } as unknown as PluginRouteContext;
}

describe("GET /admin-view/content", () => {
  it("lists every collection, page after page, and every Single, by slug and name, with their top-level fields", async () => {
    const asked: unknown[] = [];
    const view = await answer<ContentView>(
      "/admin-view/content",
      "http://site.test/x",
      contentContext(
        [
          [
            {
              slug: "menu-items",
              label: "Menu item",
              labels: { singular: "Menu item", plural: "Menu items" },
              fields: [
                { name: "name", type: "text" },
                // An unnamed layout container's fields sit beside the others.
                {
                  type: "row",
                  fields: [{ name: "price", type: "number" }],
                },
              ],
            },
          ],
          [{ slug: "posts", label: "Post", fields: [] }],
        ],
        [
          {
            slug: "homepage",
            label: "Homepage",
            source: "code",
            fields: [{ name: "hero", type: "text" }],
          },
        ],
        asked
      )
    );
    expect(view.types).toEqual([
      {
        slug: "menu-items",
        label: "Menu items",
        kind: "collection",
        fields: ["name", "price"],
      },
      { slug: "posts", label: "Post", kind: "collection", fields: [] },
      {
        slug: "homepage",
        label: "Homepage",
        kind: "single",
        fields: ["hero"],
      },
    ]);
    // Configuration, read as no one in particular, one page at a time.
    expect(asked.filter(each => "page" in (each as object))).toHaveLength(2);
    expect(asked[0]).toMatchObject({ page: 1, context: {} });
  });

  it("lists every Single, page after page, up to the registry's total", async () => {
    const singles = Array.from({ length: 150 }, (_, index) => ({
      slug: `single-${String(index).padStart(3, "0")}`,
      label: `Single ${String(index)}`,
      source: "code",
      fields: [],
    }));
    const asked: unknown[] = [];
    const view = await answer<ContentView>(
      "/admin-view/content",
      "http://site.test/x",
      contentContext([[]], singles, asked)
    );
    expect(view.types.map(type => type.slug)).toEqual(
      singles.map(single => single.slug)
    );
    expect(asked.filter(each => "singles" in (each as object))).toEqual([
      { singles: { limit: 100, offset: 0 } },
      { singles: { limit: 100, offset: 100 } },
    ]);
  });

  it("leaves out the package's own collections and Singles, which hold its settings", async () => {
    const view = await answer<ContentView>(
      "/admin-view/content",
      "http://site.test/x",
      contentContext(
        [
          [
            {
              slug: "ai-instructions",
              source: "plugin:@nextlyhq/plugin-ai",
              fields: [{ name: "text", type: "textarea" }],
            },
            { slug: "posts", fields: [{ name: "title", type: "text" }] },
          ],
        ],
        [
          {
            slug: "ai-thing",
            label: "AI thing",
            source: "plugin:@nextlyhq/plugin-ai",
            fields: [],
          },
        ]
      )
    );
    expect(view.types.map(type => type.slug)).toEqual(["posts"]);
  });

  it("stops at an empty page even when the registry says there is more", async () => {
    let reads = 0;
    const ctx = {
      services: {
        collections: {
          listCollections: () => {
            reads += 1;
            return Promise.resolve({ data: [], pagination: { hasMore: true } });
          },
        },
        singles: { list: () => Promise.resolve({ data: [], total: 0 }) },
      },
    } as unknown as PluginRouteContext;
    const view = await answer<ContentView>(
      "/admin-view/content",
      "http://site.test/x",
      ctx
    );
    expect(view.types).toEqual([]);
    expect(reads).toBe(1);
  });
});

describe("the AI settings in the admin", () => {
  const definition = aiPlugin({ providers: [{ kind: "openai" }] });

  it("hosts Models, Usage and Instructions in Settings' AI group, after People, for those who manage AI settings", () => {
    expect(definition.contributes?.admin?.settingsGroups).toEqual([
      { id: "ai", label: "AI", after: "people" },
    ]);
    expect(
      definition.contributes?.admin?.settingsPages?.map(page => ({
        address: `/admin/settings/${page.group}/${page.path}`,
        label: page.label,
        component: page.component,
        requiredPermission: page.requiredPermission,
      }))
    ).toEqual([
      {
        address: "/admin/settings/ai/models",
        label: "Models",
        component: "@nextlyhq/plugin-ai/admin#AIModelsPage",
        requiredPermission: "manage-ai-settings",
      },
      {
        address: "/admin/settings/ai/usage",
        label: "Usage",
        component: "@nextlyhq/plugin-ai/admin#AIUsagePage",
        requiredPermission: "manage-ai-settings",
      },
      {
        address: "/admin/settings/ai/instructions",
        label: "Instructions",
        component: "@nextlyhq/plugin-ai/admin#AIInstructionsPage",
        requiredPermission: "manage-ai-settings",
      },
    ]);
  });

  it("asks for Manage AI settings on every route the pages read", () => {
    const paths = [
      "/admin-view/models",
      "/admin-view/people",
      "/admin-view/content",
    ];
    for (const path of paths) {
      const declared = definition.contributes?.routes?.find(
        each => each.path === path
      );
      expect(declared?.requiredPermission, path).toBe("manage-ai-settings");
    }
  });
});
