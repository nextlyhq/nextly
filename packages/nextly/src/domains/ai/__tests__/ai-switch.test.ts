import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { refuseAIPluginsUnderLock, type LockedPlugin } from "../ai-switch";

const aiPackage: LockedPlugin = { name: "@nextlyhq/ai", provides: ["ai"] };
const seo: LockedPlugin = {
  name: "@nextlyhq/plugin-seo",
  provides: ["page-metadata"],
};

/** What a refusal says, or undefined when the start may go on. */
function refusalOf(run: () => void): Record<string, unknown> | undefined {
  try {
    run();
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    return { code: error.code, message: error.logMessage, ...error.logContext };
  }
  return undefined;
}

describe("an AI plugin while AI is locked off", () => {
  it("stops the start under NEXTLY_AI=off, naming the plugin and the variable", () => {
    const refusal = refusalOf(() =>
      refuseAIPluginsUnderLock([seo, aiPackage], {
        environment: { NEXTLY_AI: " OFF " },
      })
    );
    expect(refusal).toMatchObject({
      code: "PLUGIN_RESOLUTION_ERROR",
      reason: "ai-plugin-while-ai-off",
      plugins: ["@nextlyhq/ai"],
      switch: "NEXTLY_AI=off",
    });
    expect(refusal?.message).toContain("@nextlyhq/ai");
    expect(refusal?.message).toContain("NEXTLY_AI=off");
  });

  it('stops the start under the config\'s ai: "off", naming the setting', () => {
    expect(
      refusalOf(() =>
        refuseAIPluginsUnderLock([aiPackage], {
          environment: {},
          configuration: true,
        })
      )
    ).toMatchObject({
      reason: "ai-plugin-while-ai-off",
      plugins: ["@nextlyhq/ai"],
      switch: 'ai: "off" in the Nextly config',
    });
  });

  it.each([
    ["AI is not locked", [aiPackage], { environment: {} }],
    [
      "NEXTLY_AI has another value",
      [aiPackage],
      { environment: { NEXTLY_AI: "on" } },
    ],
    ["no plugin provides AI", [seo], { environment: { NEXTLY_AI: "off" } }],
  ] as const)("lets the start go on when %s", (_label, plugins, sources) => {
    expect(
      refusalOf(() => refuseAIPluginsUnderLock([...plugins], sources))
    ).toBeUndefined();
  });

  it("stops the start for an AI plugin turned off too, whose setup still runs at a start", () => {
    // A plugin definition as the config holds it, carrying its own switch.
    const turnedOff = { ...aiPackage, enabled: false };
    expect(
      refusalOf(() =>
        refuseAIPluginsUnderLock([turnedOff], {
          environment: { NEXTLY_AI: "off" },
        } as const)
      )
    ).toMatchObject({
      reason: "ai-plugin-while-ai-off",
      plugins: ["@nextlyhq/ai"],
    });
  });
});
