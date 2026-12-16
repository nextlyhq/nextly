import { NextlyError, type PluginContributions } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { gatherContributions, type FolderRegister } from "./plugin-builder";
import type { AIRuntime } from "./runtime";

// The folders never read the runtime here; each case only contributes.
const runtime = {} as AIRuntime;

function reasonOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return NextlyError.is(error) ? error.logContext : error;
  }
  return undefined;
}

describe("the folders' contributions", () => {
  it("joins lists in the folders' order, after the base", () => {
    const registers: FolderRegister[] = [
      builder => builder.contribute({ events: [{ name: "first" }] }),
      builder => builder.contribute({ events: [{ name: "second" }] }),
    ];
    const base: PluginContributions = { events: [{ name: "base" }] };
    const { contributions } = gatherContributions(registers, runtime, base);
    expect(contributions.events?.map(entry => entry.name)).toEqual([
      "base",
      "first",
      "second",
    ]);
  });

  it("joins named entries, and refuses a name two folders give", () => {
    const service = () => undefined;
    const { contributions } = gatherContributions(
      [builder => builder.contribute({ services: { second: service } })],
      runtime,
      { services: { first: service } }
    );
    expect(Object.keys(contributions.services ?? {})).toEqual([
      "first",
      "second",
    ]);
    expect(
      reasonOf(() =>
        gatherContributions(
          [builder => builder.contribute({ services: { first: service } })],
          runtime,
          { services: { first: service } }
        )
      )
    ).toEqual({ reason: "ai-contribution-given-twice", key: "services.first" });
  });

  it("joins a list two folders give under one name, such as the activity log's kinds", () => {
    const kind = (name: string) => ({
      kind: `nextlyhq-plugin-ai.${name}`,
      type: "settings" as const,
      label: name,
    });
    const { contributions } = gatherContributions(
      [
        builder => builder.contribute({ audit: { kinds: [kind("first")] } }),
        builder => builder.contribute({ audit: { kinds: [kind("second")] } }),
      ],
      runtime,
      {}
    );
    expect(contributions.audit?.kinds?.map(each => each.label)).toEqual([
      "first",
      "second",
    ]);
  });

  it("refuses a single value two folders give, rather than keeping either", () => {
    expect(
      reasonOf(() =>
        gatherContributions(
          [
            builder =>
              builder.contribute({ settingsPermission: "manage-ai-settings" }),
            builder => builder.contribute({ settingsPermission: "use-ai" }),
          ],
          runtime,
          {}
        )
      )
    ).toEqual({
      reason: "ai-contribution-given-twice",
      key: "settingsPermission",
    });
  });

  it("keeps each folder's start work, in order", () => {
    const hookA = () => undefined;
    const hookB = () => undefined;
    const { initHooks } = gatherContributions(
      [builder => builder.onInit(hookA), builder => builder.onInit(hookB)],
      runtime,
      {}
    );
    expect(initHooks).toEqual([hookA, hookB]);
  });
});
