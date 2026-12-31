/**
 * Who may run AI through the package, judged by core on a real start: a run
 * needs "Use AI" and the person's own rights on the entry it is for (reading
 * it, and editing it where the task writes its result there), and a run an
 * agent starts for a person is judged as that person's. Each refusal comes
 * before any request leaves for the provider, which the stub's own record
 * shows.
 *
 * The package's task runs are refused until the run pipeline arrives, so the
 * cases run through the direct runner, standing in for it: the admission they
 * check is core's, which comes before any runner.
 */
import {
  definePlugin,
  NextlyError,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { aiPlugin } from "./plugin";
import { directRunner } from "./provider";
import {
  startStubModelServer,
  type StubModelServer,
} from "./test-support/stub-model-server";

const SLOW = 180_000;

/** Two tasks on one entry: one answers the caller, the other writes a suggestion there. */
function postTasks(): PluginDefinition {
  const task = (name: string, resultGoesTo: "caller" | "suggestion") => ({
    name,
    version: 1,
    title: name,
    description: `The ${name} task.`,
    input: z.object({ image: z.string() }),
    output: z.object({ alt: z.string() }),
    role: "fast" as const,
    instructions: "Describe the image in one sentence.",
    resultGoesTo,
  });
  return definePlugin({
    name: "@test/posts-ai",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      aiTasks: [task("describe", "caller"), task("suggest-alt", "suggestion")],
    },
  });
}

/** Every built-in role may read posts and an Editor edit them. */
const POSTS = {
  slug: "posts",
  fields: [{ name: "title", type: "text" as const }],
  grants: { presets: ["admin", "editor", "author", "viewer"] as const },
};

/** A person holding a new role made of exactly the permissions named. */
async function personWith(
  site: TestNextly,
  name: string,
  slugs: readonly string[]
): Promise<string> {
  const all = (
    await site.nextly.permissions.find({ overrideAccess: true, limit: 1000 })
  ).items;
  const ids = slugs.map(slug => {
    const found = all.find(permission => permission.slug === slug);
    if (found === undefined) throw new Error(`no permission ${slug}`);
    return String(found.id);
  });
  const role = await site.nextly.roles.create({
    data: { name, slug: name, permissionIds: ids },
  });
  const made = await site.nextly.users.create({
    email: `${name}@ai.test`,
    password: "Password123!",
    data: { name, isActive: true },
  });
  const id = String((made.item as { id: string | number }).id);
  const assigned = await new ServiceContainer(
    site.adapter
  ).userRoles.assignRoleToUser(id, String(role.item.id));
  if (!assigned.success) throw new Error(assigned.message);
  return id;
}

/** What a run settles with: its output, or the refusal's code. */
async function outcomeOf(run: Promise<{ output: unknown }>): Promise<unknown> {
  return run.then(
    result => result.output,
    (error: unknown) => (NextlyError.is(error) ? error.code : error)
  );
}

describe.each(getConfiguredTestDialects())(
  "who may run AI through @nextlyhq/plugin-ai on %s",
  (dialect: TestDialect) => {
    let site: TestNextly;
    let server: StubModelServer;
    const people: Record<string, string> = {};

    beforeAll(async () => {
      server = await startStubModelServer({ alt: "A red bicycle." });
      site = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: [POSTS],
        seedPublic: true,
        plugins: [
          postTasks(),
          aiPlugin(
            {
              providers: [
                {
                  kind: "openai-compatible",
                  id: "stub",
                  baseURL: server.baseURL,
                },
              ],
              roles: { fast: { provider: "stub", model: "small" } },
            },
            directRunner
          ),
        ],
      });
      // The site's first account is its super admin, so the people made after
      // it hold only the roles they are given.
      await site.nextly.users.create({
        email: "owner@ai.test",
        password: "Password123!",
        data: { name: "owner", isActive: true },
      });
      people.reader = await personWith(site, "reader", ["read-posts"]);
      people.user = await personWith(site, "user", ["use-ai"]);
      people.readingUser = await personWith(site, "reading-user", [
        "use-ai",
        "read-posts",
      ]);
      people.editingUser = await personWith(site, "editing-user", [
        "use-ai",
        "read-posts",
        "update-posts",
      ]);
    }, SLOW);

    afterAll(async () => {
      await site?.destroy();
      await server?.close();
    });

    const run = (
      person: string,
      task: string,
      agent?: { id: string; name: string },
      target: { id?: string; field?: string } = {}
    ) =>
      outcomeOf(
        site.nextly.ai.run({
          user: { id: people[person] ?? "" },
          task: { owner: "@test/posts-ai", name: task },
          input: { image: "red-bicycle.jpg" },
          target: { collection: "posts", ...target },
          ...(agent === undefined ? {} : { agent }),
        })
      );

    it(
      "needs Use AI and the person's own read of the entry, refusing either before the provider is asked",
      async () => {
        const before = server.requests.length;
        expect(await run("reader", "describe")).toBe("FORBIDDEN");
        expect(await run("user", "describe")).toBe("FORBIDDEN");
        expect(server.requests.length).toBe(before);
        expect(await run("readingUser", "describe")).toEqual({
          alt: "A red bicycle.",
        });
        expect(server.requests.length).toBe(before + 1);
      },
      SLOW
    );

    it(
      "needs the person's edit of the entry too where the task writes its result there",
      async () => {
        const { item } = await site.nextly.create({
          collection: "posts",
          data: { title: "A bicycle" },
          overrideAccess: true,
        });
        const target = {
          id: String((item as { id: string | number }).id),
          field: "title",
        };
        const suggest = (person: string) =>
          run(person, "suggest-alt", undefined, target);
        const before = server.requests.length;
        expect(await suggest("readingUser")).toBe("FORBIDDEN");
        expect(server.requests.length).toBe(before);
        // Let in, and ended by core once its answer came: this runner answers
        // without keeping a suggestion.
        expect(await suggest("editingUser")).toBe("EXTERNAL_SERVICE_ERROR");
        expect(server.requests.length).toBe(before + 1);
      },
      SLOW
    );

    it(
      "judges a run an agent starts as its person's: refused where the person may not, run where they may",
      async () => {
        const agent = { id: "agent-1", name: "Agent" };
        const before = server.requests.length;
        expect(await run("reader", "describe", agent)).toBe("FORBIDDEN");
        expect(await run("user", "describe", agent)).toBe("FORBIDDEN");
        expect(server.requests.length).toBe(before);
        expect(await run("readingUser", "describe", agent)).toEqual({
          alt: "A red bicycle.",
        });
        expect(server.requests.length).toBe(before + 1);
      },
      SLOW
    );
  }
);
