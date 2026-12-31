/**
 * What the package hands other code holds no key: the "ai" service core and
 * plugins call, its status, and every contribution the package makes. The
 * key is read for a request and handed to the provider that sends it, and
 * kept nowhere another plugin can reach.
 */
import { inspect } from "node:util";

import type { PluginContext } from "@nextlyhq/plugin-sdk";
import {
  AI_SERVICE,
  type AIProvider,
  type AIProviderRunRequest,
} from "nextly/ai-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { aiPlugin } from "../plugin";
import { directRunner } from "../provider";
import { startContext } from "../test-support/start-context";

const KEY = "sk-held-by-the-server-5c1d7e";

/**
 * Every value reachable from `root` through own properties (enumerable or
 * not) and prototypes other than the built-in ones, each string among them.
 */
function stringsReachableFrom(root: unknown): string[] {
  const seen = new Set<unknown>();
  const found: string[] = [];
  const builtIn = new Set<unknown>([
    Object.prototype,
    Function.prototype,
    Array.prototype,
  ]);
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      found.push(value);
      return;
    }
    if (
      (typeof value !== "object" && typeof value !== "function") ||
      value === null ||
      seen.has(value) ||
      builtIn.has(value)
    ) {
      return;
    }
    seen.add(value);
    for (const name of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      if (descriptor !== undefined && "value" in descriptor) {
        visit(descriptor.value);
      }
    }
    visit(Object.getPrototypeOf(value));
  };
  visit(root);
  return found;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A chat completion, as a service speaking OpenAI's API answers one. */
const ANSWER = JSON.stringify({
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1_764_720_000,
  model: "m1",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: '{"alt":"A red bicycle."}' },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
});

const REQUEST: AIProviderRunRequest = {
  task: {
    owner: "@test/media",
    name: "alt-text",
    role: "writer",
    writesToTarget: false,
  },
  input: { image: "red-bicycle.jpg" },
  target: null,
  personId: null,
  agent: null,
  startedBy: "api",
  jobId: null,
};

describe("the package's service and contributions", () => {
  it("hold no key after a run has carried the server's key", async () => {
    vi.stubEnv("BOX_API_KEY", KEY);
    // A service speaking OpenAI's chat completions, its key on the server.
    const definition = aiPlugin(
      {
        providers: [
          {
            kind: "openai-compatible",
            id: "box",
            baseURL: "https://models.example.com/v1",
            apiKeyEnv: "BOX_API_KEY",
          },
        ],
        roles: { writer: { provider: "box", model: "m1" } },
      },
      directRunner
    );
    // The transport core hands the plugin, answering every request, and
    // keeping the key each one carried.
    const carried: (string | null)[] = [];
    await definition.init?.(
      startContext((input, init) => {
        carried.push(new Request(input, init).headers.get("authorization"));
        return Promise.resolve(
          new Response(ANSWER, {
            headers: { "content-type": "application/json" },
          })
        );
      })
    );
    // The factory reads nothing from the context it is given.
    const service = definition.contributes?.services?.[AI_SERVICE]?.(
      {} as PluginContext
    ) as AIProvider;

    await service.run(REQUEST);
    const status = await service.status();

    // The controls: the run carried the key, and the scan finds a key where
    // one is held.
    expect(carried).toEqual([`Bearer ${KEY}`]);
    expect(stringsReachableFrom({ nested: [{ KEY }] })).toContain(KEY);

    expect(JSON.stringify(status)).not.toContain(KEY);
    expect(stringsReachableFrom(service).some(text => text.includes(KEY))).toBe(
      false
    );
    expect(
      stringsReachableFrom(definition).some(text => text.includes(KEY))
    ).toBe(false);
    expect(inspect(service, { depth: 8, showHidden: true })).not.toContain(KEY);
  });
});
