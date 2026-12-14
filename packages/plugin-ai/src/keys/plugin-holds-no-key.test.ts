/**
 * What the package hands other code holds no key: the "ai" service core and
 * plugins call, its status, and every contribution the package makes. The
 * key is read for a request and handed to the provider that sends it, and
 * kept nowhere another plugin can reach.
 */
import { inspect } from "node:util";

import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { AI_SERVICE } from "nextly/ai-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { aiPlugin } from "../plugin";
import { directRunner } from "../provider";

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

describe("the package's service and contributions", () => {
  it("hold no key while one is set on the server", async () => {
    vi.stubEnv("OPENAI_API_KEY", KEY);
    const definition = aiPlugin(
      {
        providers: [{ kind: "openai" }],
        roles: { writer: { provider: "openai", model: "gpt-6.2-sol" } },
      },
      directRunner
    );
    // The factory reads nothing from the context it is given.
    const service = definition.contributes?.services?.[AI_SERVICE]?.(
      {} as PluginContext
    );

    // The control: the scan finds a key where one is held.
    expect(stringsReachableFrom({ nested: [{ KEY }] })).toContain(KEY);

    const holds = () =>
      stringsReachableFrom(service).some(text => text.includes(KEY)) ||
      stringsReachableFrom(definition).some(text => text.includes(KEY)) ||
      inspect(service, { depth: 8, showHidden: true }).includes(KEY);
    expect(holds()).toBe(false);

    // A status asks for every role and every provider's key source.
    const status = await (service as { status(): Promise<unknown> }).status();
    expect(JSON.stringify(status)).not.toContain(KEY);
    expect(holds()).toBe(false);
  });
});
