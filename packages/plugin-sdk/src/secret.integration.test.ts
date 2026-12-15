/**
 * `Secret` through the SDK is core's own class, so a value core hands a
 * plugin, such as an opened `ctx.security.sealed` value, is one the SDK's
 * `isSecret` recognises and that redacts as the SDK documents. Asserted with a
 * real booted context, because a check against the classes alone would pass
 * while core answered with a value of some other shape.
 */
import { inspect } from "node:util";

import * as root from "nextly";
import { afterEach, describe, expect, it } from "vitest";

import {
  isSecret,
  secret,
  Secret,
  type PluginContext,
  type PluginDefinition,
} from "./index";
import { createTestNextly, type TestNextly } from "./testing";

describe("Secret through the plugin SDK", () => {
  let booted: TestNextly | undefined;

  afterEach(async () => {
    await booted?.destroy();
    booted = undefined;
  });

  it("is the nextly root's own Secret, secret and isSecret", () => {
    expect(Secret).toBe(root.Secret);
    expect(secret).toBe(root.secret);
    expect(isSecret).toBe(root.isSecret);
  });

  it("recognises and redacts what ctx.security.sealed opens", async () => {
    let captured: PluginContext | undefined;
    const plugin: PluginDefinition = {
      name: "@test/sealed",
      version: "1.0.0",
      nextly: "*",
      init: ctx => {
        captured = ctx;
      },
    };
    booted = await createTestNextly({ plugins: [plugin] });
    if (!captured) throw new Error("the plugin's init did not run");

    const path = ["providers", "row-1", "apiKey"];
    const envelope = captured.security.sealed.seal("sk-live-1", path);
    const opened = captured.security.sealed.open(envelope, path);
    if (!opened.readable) throw new Error(`unreadable: ${opened.reason}`);

    expect(isSecret(opened.value)).toBe(true);
    expect(opened.value).toBeInstanceOf(Secret);
    expect(opened.value.reveal()).toBe("sk-live-1");
    expect(JSON.stringify(opened)).not.toContain("sk-live-1");
    expect(inspect(opened.value)).toBe("[redacted]");
  });
});
