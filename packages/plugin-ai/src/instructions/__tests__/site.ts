/**
 * A started site for the instructions' integration suite: core with the
 * package's own pipeline, a model server on this machine as the provider, a
 * plugin whose task reads a post's title and body, and people signed in
 * with real sessions holding exactly what a case grants. The package's
 * routes and core's own REST API are called through core's request
 * handler, and runs go through core's `nextly.ai.run`, so what a case reads
 * is what a site does.
 */
process.env["NEXTLY_SECRET"] =
  process.env["NEXTLY_SECRET"] ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin, NextlyError } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { vi } from "vitest";
import { z } from "zod";

import {
  startLedgerModels,
  type LedgerModels,
} from "../../ledger/__tests__/model-server";
import { AI_PLUGIN_NAME } from "../../name";
import { aiPlugin } from "../../plugin";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

/** The plugin whose tasks the suite runs, and the tasks' names. */
export const TASK_OWNER = "@test/instructions";
export const TASK_NAME = "describe";
/** The same task, declared cacheable: a repeat of a run may be answered from the cache. */
export const CACHED_TASK_NAME = "describe-cached";

/** A task reading a post's title and body and answering `{ alt }`. */
function describeTask(name: string, cacheable: boolean) {
  return {
    name,
    version: 1,
    title: "Describe",
    description: "Describes a post.",
    input: z.object({ hint: z.string() }),
    output: z.object({ alt: z.string() }),
    role: "fast" as const,
    instructions: "Describe the entry in one sentence.",
    reads: ["title", "body"],
    resultGoesTo: "caller" as const,
    cacheable,
  };
}

/** What a call through core's handler answered. */
export interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly text: string;
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/** What the suite reaches on its started site. */
export interface InstructionsTestSite {
  readonly site: TestNextly;
  readonly models: LedgerModels;
  /** The site's first account, its super-admin, signed in. */
  readonly owner: Person;
  /** A post whose title and body the task reads. */
  readonly postId: string;
  /** A person whose one role holds exactly `slugs`, signed in. */
  holding(slugs: readonly string[]): Promise<Person>;
  /** A person holding the built-in role `preset`, signed in. */
  withPreset(preset: "editor" | "author" | "viewer"): Promise<Person>;
  /** One of the package's routes, as `person` (or no one). */
  route(
    method: Method,
    path: string,
    person: Person | null,
    body?: unknown
  ): Promise<Answer>;
  /** One of core's own REST routes (`collections/...`), as `person`. */
  api(
    method: Method,
    path: string,
    person: Person | null,
    body?: unknown
  ): Promise<Answer>;
  /**
   * A run of `name` (the uncached task by default) on the post as the
   * owner: its error's code, or null.
   */
  run(name?: string): Promise<string | null>;
  destroy(): Promise<void>;
}

/** A signed-in person: their id and their session cookie. */
export interface Person {
  readonly id: string;
  readonly cookie: string;
}

let made = 0;

/** A name no other row in this run has. */
function unique(stem: string): string {
  made += 1;
  return `${stem}-${String(made)}`;
}

/** Boots the site on `dialect`. */
export async function startInstructionsSite(
  dialect: TestDialect
): Promise<InstructionsTestSite> {
  vi.stubEnv("AI_STUB_KEY", "sk-stub-instructions");
  const models = await startLedgerModels({ alt: "A cup of coffee." });
  let site: TestNextly | undefined;
  try {
    const ai = aiPlugin({
      providers: [
        {
          kind: "openai-compatible",
          id: "stub",
          baseURL: models.baseURL,
          apiKeyEnv: "AI_STUB_KEY",
        },
      ],
      roles: { fast: { provider: "stub", model: "small" } },
    });
    site = await createTestNextly({
      ...(dialect === "sqlite" ? {} : { dialect }),
      collections: [
        {
          slug: "posts",
          fields: [
            { name: "title", type: "text" as const },
            { name: "body", type: "text" as const },
          ],
        },
        // A second collection, for instructions a reader may or may not see.
        {
          slug: "pages",
          fields: [{ name: "summary", type: "text" as const }],
        },
      ],
      seedPublic: true,
      plugins: [
        definePlugin({
          name: TASK_OWNER,
          version: "1.0.0",
          nextly: ">=0.0.0",
          contributes: {
            aiTasks: [
              describeTask(TASK_NAME, false),
              describeTask(CACHED_TASK_NAME, true),
            ],
          },
        }),
        ai,
      ],
    });
    const started = site;
    const sign = async (id: string, name: string): Promise<Person> => {
      const token = await signAccessToken(
        buildClaims({
          userId: id,
          email: `${name}@instructions.test`,
          name,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env["NEXTLY_SECRET"] ?? ""
      );
      return { id, cookie: `nextly_session=${token}` };
    };
    const account = async (name: string) => {
      const user = await started.nextly.users.create({
        email: `${name}@instructions.test`,
        password: "Password123!",
        data: { name, isActive: true },
      });
      return String((user.item as { id: string | number }).id);
    };
    const assign = async (userId: string, roleId: string) => {
      const assigned = await new ServiceContainer(
        started.adapter
      ).userRoles.assignRoleToUser(userId, roleId);
      if (!assigned.success) throw new Error("the role was not assigned");
    };

    // The first account is the site's super-admin, made before anyone else.
    const ownerId = await account("owner");
    const owner = await sign(ownerId, "owner");
    const post = await started.nextly.create({
      collection: "posts",
      data: {
        title: "Our harbor roast is back",
        body: "Brewed slowly, for the morning crowd.",
      },
      overrideAccess: true,
    });
    const postId = String((post.item as { id: string | number }).id);

    const call = async (
      method: Method,
      path: string,
      person: Person | null,
      body?: unknown
    ): Promise<Answer> => {
      const headers: Record<string, string> = { origin: ORIGIN };
      if (person !== null) {
        headers["cookie"] = `${person.cookie}; nextly_csrf=${CSRF}`;
        headers["x-csrf-token"] = CSRF;
      }
      if (body !== undefined) headers["content-type"] = "application/json";
      const [pathname] = path.split("?");
      const response = await createDynamicHandlers()[method](
        new Request(`${ORIGIN}/api/${path}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ params: (pathname ?? "").split("/") }) }
      );
      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed =
          text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
      } catch {
        parsed = { text };
      }
      return { status: response.status, body: parsed, text };
    };

    return {
      site: started,
      models,
      owner,
      postId,
      holding: async slugs => {
        const name = unique("person");
        const id = await account(name);
        const permissions = await started.nextly.permissions.find({
          overrideAccess: true,
          limit: 1000,
        });
        const ids = slugs.map(slug => {
          const found = permissions.items.find(item => item.slug === slug);
          if (found === undefined) throw new Error(`${slug} is not seeded`);
          return String(found.id);
        });
        const role = await started.nextly.roles.create({
          data: {
            name: unique("role"),
            slug: unique("holds"),
            permissionIds: ids,
          },
        });
        await assign(id, String(role.item.id));
        return sign(id, name);
      },
      withPreset: async preset => {
        const name = unique(preset);
        const id = await account(name);
        const role = await new ServiceContainer(
          started.adapter
        ).roles.findRoleIdBySlug(preset);
        if (!role) throw new Error(`no ${preset} role`);
        await assign(id, String(role.id));
        return sign(id, name);
      },
      route: (method, path, person, body) =>
        call(method, `plugins/${AI_PLUGIN_NAME}${path}`, person, body),
      api: call,
      run: (name = TASK_NAME) =>
        started.nextly.ai
          .run({
            user: { id: ownerId },
            task: { owner: TASK_OWNER, name },
            input: { hint: "for the menu board" },
            target: { collection: "posts", id: postId },
          })
          .then(
            () => null,
            (error: unknown) =>
              NextlyError.is(error) ? String(error.code) : String(error)
          ),
      destroy: async () => {
        vi.unstubAllEnvs();
        try {
          await started.destroy();
        } finally {
          await models.close();
        }
      },
    };
  } catch (error) {
    vi.unstubAllEnvs();
    await Promise.allSettled([site?.destroy(), models.close()]);
    throw error;
  }
}
