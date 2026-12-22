/**
 * `ai()` with no options, as `nextly plugins add @nextlyhq/plugin-ai` writes
 * it, on a real start: the site starts with the plugin added but not set up.
 * No role can have a model, so every run and embedding is refused with core's
 * own refusal before anything is sent; the AI settings say a provider is
 * needed and refuse a role's model; and nothing calls out.
 *
 * SQLite only: whether the plugin is set up is read from the config, never
 * from the database, so another dialect adds nothing.
 */
import {
  definePlugin,
  NextlyError,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { ai } from "./index";
import { NOT_SET_UP_NOTE } from "./options";
import {
  installNetworkGuard,
  startStubModelServer,
} from "./test-support/stub-model-server";

const SLOW = 180_000;
const PREFIX = ["plugins", "@nextlyhq", "plugin-ai"];
const trusted = { overrideAccess: true } as const;

/** A plugin owning one task on the fast role. */
function mediaTasks(): PluginDefinition {
  return definePlugin({
    name: "@test/media",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      aiTasks: [
        {
          name: "alt-text",
          version: 1,
          title: "Alt text",
          description: "Describes an image.",
          input: z.object({ image: z.string() }),
          output: z.object({ alt: z.string() }),
          role: "fast",
          instructions: "Describe the image in one sentence.",
          resultGoesTo: "caller",
        },
      ],
    },
  });
}

/** A full-access API key of the site's first user, its super admin. */
async function ownerKey(site: TestNextly): Promise<string> {
  const owner = await site.nextly.users.create({
    email: "owner@ai.test",
    password: "Password123!",
    data: { name: "Owner", isActive: true },
  });
  const made = await site.nextly.apiKeys.create({
    userId: String((owner.item as { id: string | number }).id),
    name: "owner",
    tokenType: "full-access",
    expiresIn: "unlimited",
  });
  return made.key;
}

/** One call to the package's routes through core's handler, as `bearer`. */
async function call(
  method: "GET" | "PUT",
  path: readonly string[],
  bearer: string,
  body?: unknown
): Promise<{ status: number; text: string; json: unknown }> {
  const params = [...PREFIX, ...path];
  const request = new Request(`http://localhost/api/${params.join("/")}`, {
    method,
    headers: {
      authorization: `Bearer ${bearer}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await createDynamicHandlers()[method](request, {
    params: Promise.resolve({ params }),
  });
  const text = await response.text();
  return { status: response.status, text, json: JSON.parse(text) as unknown };
}

/** A refusal's code and the reason it logs, or what settled instead. */
async function refusalOf(
  work: Promise<unknown>
): Promise<{ code: string; reason: unknown } | unknown> {
  return work.then(
    settled => ({ settled }),
    (error: unknown) =>
      NextlyError.is(error)
        ? { code: error.code, reason: error.logContext?.reason }
        : error
  );
}

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe("ai() with no options: added, not set up (sqlite)", () => {
  it(
    "starts the site, refuses every run and embedding before anything is sent, and the settings say a provider is needed",
    async () => {
      // No address is allowed: a request sent outside core's transport is
      // recorded here and fails. The plugin declares no host, so core gives
      // it no transport to send one through either.
      const guard = installNetworkGuard([]);
      try {
        current = await createTestNextly({
          plugins: [mediaTasks(), ai()],
          seedPublic: true,
        });
        const site = current;

        // AI is there, but no role has a model, so no task is available.
        const status = await site.nextly.ai.status(trusted);
        expect(Object.values(status.roles)).toEqual([
          false,
          false,
          false,
          false,
          false,
        ]);
        expect(status.tasks).toEqual([
          expect.objectContaining({
            name: "alt-text",
            available: false,
            reason: "no-model-for-role",
          }),
        ]);

        // A run and an embedding, each refused by core's own refusal for
        // AI that can't run, before the plugin is asked anything.
        expect(
          await refusalOf(
            site.nextly.ai.run({
              ...trusted,
              task: { owner: "@test/media", name: "alt-text" },
              input: { image: "red-bicycle.jpg" },
            })
          )
        ).toEqual({
          code: "SERVICE_UNAVAILABLE",
          reason: "ai-no-model-for-role",
        });
        expect(
          await refusalOf(
            site.nextly.ai.embed({ ...trusted, texts: ["a red bicycle"] })
          )
        ).toEqual({
          code: "SERVICE_UNAVAILABLE",
          reason: "ai-no-model-for-role",
        });

        // The AI settings answer that a provider is needed, list none, and
        // refuse a role's model, which would name a provider that isn't set up.
        const bearer = await ownerKey(site);
        const settings = await call("GET", ["settings"], bearer);
        expect(settings.status, settings.text).toBe(200);
        expect(settings.json).toMatchObject({
          providerNeeded: NOT_SET_UP_NOTE,
          providers: [],
        });
        const saved = await call("PUT", ["roles", "fast"], bearer, {
          provider: "openai",
          model: "gpt-5-mini",
        });
        expect(saved.status, saved.text).toBe(400);
        expect(saved.json).toMatchObject({
          error: {
            code: "INVALID_INPUT",
            message: `The provider "openai" isn't set up on this site.`,
          },
        });

        expect(guard.requested).toEqual([]);
      } finally {
        guard.restore();
      }
    },
    SLOW
  );

  it(
    "the control: with a provider named, the settings need nothing and the same embedding reaches it",
    async () => {
      const server = await startStubModelServer({ alt: "unused" });
      try {
        current = await createTestNextly({
          plugins: [
            mediaTasks(),
            ai({
              providers: [
                {
                  kind: "openai-compatible",
                  id: "stub",
                  baseURL: server.baseURL,
                },
              ],
              roles: { embedding: { provider: "stub", model: "embed" } },
            }),
          ],
          seedPublic: true,
        });
        const site = current;
        const settings = await call("GET", ["settings"], await ownerKey(site));
        expect(settings.json).toMatchObject({ providerNeeded: null });
        await site.nextly.ai
          .embed({ ...trusted, texts: ["a red bicycle"] })
          .catch(() => undefined);
        expect(server.requests.map(request => request.path)).toEqual([
          "/v1/embeddings",
        ]);
      } finally {
        await server.close();
      }
    },
    SLOW
  );
});
