/**
 * A result saved with its record on a pool of ONE connection, the usual
 * serverless setting: the save runs inside the package's own transaction,
 * which holds that connection, and so do the site's hooks for it. A hook that
 * reads the site must be read on it too, or it waits for one that never comes.
 *
 * PostgreSQL and MySQL are the evidence. SQLite has one connection whatever
 * the pool, so its leg shows only that both paths are reached.
 */
process.env["NEXTLY_SECRET"] =
  process.env["NEXTLY_SECRET"] ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { pipelineSiteOf } from "../pipeline/register";
import { pipelineRunner } from "../pipeline/runner";
import { aiPlugin } from "../plugin";
import {
  startStubModelServer,
  type StubModelServer,
} from "../test-support/stub-model-server";

const SLOW = 180_000;
/** Long enough for a save, and far shorter than a wait nothing ends. */
const SETTLES = 60_000;
const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const PREFIX = "plugins/@nextlyhq/plugin-ai";

type Doc = Record<string, unknown>;

const task = (name: string, resultGoesTo: "draft" | "suggestion") => ({
  name,
  version: 1,
  title: name,
  description: `The ${name} task.`,
  input: z.object({}),
  output: z.object({ alt: z.string() }),
  role: "fast" as const,
  instructions: "Describe the entry in one sentence.",
  reads: ["title"],
  resultGoesTo,
  toResult: (output: unknown) => (output as { alt: string }).alt,
});

/** `work`, or a rejection once {@link SETTLES} pass, so a wait fails rather than hangs. */
function settled<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("waited for a second connection")),
      SETTLES
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

describe.each(getConfiguredTestDialects())(
  "a result saved on one connection on %s",
  (dialect: TestDialect) => {
    let site: TestNextly;
    let server: StubModelServer;
    let person = "";
    let cookie = "";
    /** What the before-hook read of the site, each time a save ran it. */
    let hookRead: number[] = [];

    const call = async (method: "GET" | "POST", path: string, sent?: Doc) => {
      const at = `${PREFIX}/${path}`;
      const response = await createDynamicHandlers()[method](
        new Request(`${ORIGIN}/api/${at}`, {
          method,
          headers: {
            origin: ORIGIN,
            cookie,
            "x-csrf-token": CSRF,
            "content-type": "application/json",
          },
          ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
        }),
        {
          params: Promise.resolve({
            params: (at.split("?")[0] ?? "").split("/"),
          }),
        }
      );
      return {
        status: response.status,
        body: (await response.json()) as Doc,
      };
    };

    beforeAll(async () => {
      vi.stubEnv("AI_STUB_KEY", "sk-stub-one-connection");
      vi.stubEnv("DB_POOL_MAX", "1");
      server = await startStubModelServer({ alt: "From AI" });
      site = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        collections: [
          {
            slug: "posts",
            status: true,
            hooks: {
              beforeChange: [
                async ({ data }: { data?: Doc }) => {
                  const { items } = await site.nextly.find({
                    collection: "posts",
                    status: "all",
                    overrideAccess: true,
                  } as never);
                  hookRead.push(items.length);
                  return data;
                },
              ],
            },
            fields: [
              { name: "title", type: "text" as const },
              { name: "summary", type: "text" as const },
            ],
          } as never,
        ],
        plugins: [
          definePlugin({
            name: "@test/words",
            version: "1.0.0",
            nextly: ">=0.0.0",
            contributes: {
              aiTasks: [task("fill", "draft"), task("suggest", "suggestion")],
            },
          }),
          aiPlugin(
            {
              providers: [
                {
                  kind: "openai-compatible",
                  id: "stub",
                  baseURL: server.baseURL,
                  apiKeyEnv: "AI_STUB_KEY",
                },
              ],
              roles: { fast: { provider: "stub", model: "small" } },
            },
            runtime =>
              pipelineRunner(runtime, { site: pipelineSiteOf(runtime) })
          ),
        ],
      });
      // The site's first account is its super admin.
      const email = "owner@one-connection.test";
      const { item } = await site.nextly.users.create({
        email,
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      person = String((item as { id: string | number }).id);
      const token = await signAccessToken(
        buildClaims({
          userId: person,
          email,
          name: "Owner",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env["NEXTLY_SECRET"] ?? ""
      );
      cookie = `nextly_session=${token}; nextly_csrf=${CSRF}`;
    }, SLOW);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await site?.destroy();
      await server?.close();
    });

    it(
      "is kept with its record where a hook reads the site: a run's own draft, and a suggestion a person accepts",
      async () => {
        const { item } = await site.nextly.create({
          collection: "posts",
          data: { title: "A heron", summary: "Before" },
          overrideAccess: true,
        });
        const id = String((item as { id: string | number }).id);
        const run = (name: string, field: string) =>
          settled(
            site.nextly.ai.run({
              user: { id: person },
              task: { owner: "@test/words", name },
              input: {},
              target: { collection: "posts", id, field },
            } as never)
          ) as Promise<{ suggestion?: { id: string } }>;

        hookRead = [];
        await run("fill", "title");
        expect(hookRead).toEqual([1]);

        const suggestion = (await run("suggest", "summary")).suggestion?.id;
        const shown = await settled(call("GET", `suggestions/${suggestion}`));
        const accepted = await settled(
          call("POST", `suggestions/${suggestion}/accept`, {
            seenHash: shown.body["currentHash"],
          })
        );
        expect(accepted.status).toBe(200);
        expect(hookRead).toEqual([1, 1]);

        const { body } = await settled(
          call("GET", `versions?collection=posts&entry=${id}`)
        );
        expect(body["items"]).toMatchObject([
          { versionNo: 3, field: "summary", via: "accepted" },
          { versionNo: 2, field: "title", via: "draft" },
        ]);
      },
      SLOW
    );
  }
);
