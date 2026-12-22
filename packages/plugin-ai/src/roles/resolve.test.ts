/**
 * Which model serves each role: the config's mapping wins over the one saved
 * in the AI settings and is shown as set in config; the config's own roles
 * are checked against the dated list at start; no fallback unless one is set.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { resolveOptions } from "../options";

import { resolveRoles } from "./resolve";
import { testedFrom, testedName } from "./tested";

const providers = [{ kind: "openai" as const }, { kind: "anthropic" as const }];

describe("a role set in the config and in the AI settings", () => {
  it("is served by the config's model, shown as set in config", () => {
    const options = resolveOptions({
      providers,
      roles: { writer: { provider: "openai", model: "gpt-6.2-sol" } },
    });
    const resolved = resolveRoles(options, {
      writer: {
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        fallback: { provider: "openai", model: "gpt-6-luna" },
      },
    });
    expect(resolved.writer).toEqual({
      role: "writer",
      provider: "openai",
      model: "gpt-6.2-sol",
      tested: "known",
      setIn: "config",
    });
  });

  it("is served by the AI settings' model where the config sets none", () => {
    const options = resolveOptions({
      providers,
      roles: { writer: { provider: "openai", model: "gpt-6.2-sol" } },
    });
    const resolved = resolveRoles(options, {
      fast: { provider: "anthropic", model: "claude-haiku-5-5" },
    });
    expect(resolved.fast).toEqual({
      role: "fast",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      tested: "known",
      setIn: "settings",
    });
    expect(resolved.vision).toBeUndefined();
  });

  it("leaves out a saved mapping naming a provider the config no longer has", () => {
    const options = resolveOptions({ providers: [{ kind: "openai" }] });
    expect(
      resolveRoles(options, {
        fast: { provider: "anthropic", model: "claude-haiku-5-5" },
      })
    ).toEqual({});
  });

  it("marks a model the list doesn't know as untested", () => {
    const options = resolveOptions({ providers });
    expect(
      resolveRoles(options, {
        fast: { provider: "openai", model: "gpt-7-preview" },
      }).fast
    ).toMatchObject({ tested: "untested" });
  });

  it("drops the untested mark of a model Test my key passed for that role, and of no other", () => {
    const options = resolveOptions({ providers });
    const passed = new Set([
      testedName({ provider: "openai", model: "gpt-7-preview" }, "fast"),
    ]);
    const resolved = resolveRoles(
      options,
      {
        fast: {
          provider: "openai",
          model: "gpt-7-preview",
          fallback: { provider: "anthropic", model: "claude-next" },
        },
        // The same model on another role: its pass for "fast" proves
        // nothing of "vision".
        vision: { provider: "openai", model: "gpt-7-preview" },
        writer: { provider: "openai", model: "gpt-6.2-sol" },
      },
      passed
    );
    expect(resolved.fast).toMatchObject({
      tested: "tested",
      fallback: { tested: "untested" },
    });
    expect(resolved.vision).toMatchObject({ tested: "untested" });
    // A model the list knows stays known.
    expect(resolved.writer).toMatchObject({ tested: "known" });
  });

  it("reads a pass kept without its role as tested for no role", () => {
    // A row kept before passes named their role: which role it passed for
    // can't be told, so it marks none; one with its role marks that role.
    const passed = testedFrom([
      ["openai", "gpt-7-preview"],
      ["openai", "gpt-8-preview", "writer"],
      "not a pass",
    ]);
    const options = resolveOptions({ providers });
    const resolved = resolveRoles(
      options,
      {
        fast: { provider: "openai", model: "gpt-7-preview" },
        writer: { provider: "openai", model: "gpt-8-preview" },
      },
      passed
    );
    expect(resolved.fast).toMatchObject({ tested: "untested" });
    expect(resolved.writer).toMatchObject({ tested: "tested" });
    expect(testedFrom("not a list")).toEqual(new Set());
  });
});

describe("a fallback", () => {
  it("is none by default", () => {
    const options = resolveOptions({
      providers,
      roles: { writer: { provider: "openai", model: "gpt-6.2-sol" } },
    });
    expect(resolveRoles(options, {}).writer?.fallback).toBeUndefined();
  });

  it("is the one the owner set, on another provider", () => {
    const options = resolveOptions({
      providers,
      roles: {
        writer: {
          provider: "openai",
          model: "gpt-6.2-sol",
          fallback: { provider: "anthropic", model: "claude-sonnet-5-5" },
        },
      },
    });
    expect(resolveRoles(options, {}).writer?.fallback).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      tested: "known",
    });
  });
});

describe("the config's own roles, checked when it is read", () => {
  /** The refusal `resolveOptions` throws for `roles`, as its log context. */
  function refusalOf(roles: unknown): unknown {
    try {
      resolveOptions({ providers, roles });
    } catch (error) {
      return NextlyError.is(error) ? error.logContext : error;
    }
    return undefined;
  }

  it('refuses a "vision" model known to take no images, saying why', () => {
    expect(
      refusalOf({
        vision: { provider: "openai", model: "text-embedding-3-small" },
      })
    ).toMatchObject({ reason: "ai-role-model-unsuitable", role: "vision" });
  });

  it('refuses an "embedding" model known to make no vectors', () => {
    expect(
      refusalOf({
        embedding: { provider: "anthropic", model: "claude-haiku-5-5" },
      })
    ).toMatchObject({ reason: "ai-role-model-unsuitable", role: "embedding" });
  });

  it("refuses an unsuitable fallback as it refuses the first model", () => {
    expect(
      refusalOf({
        embedding: {
          provider: "openai",
          model: "text-embedding-3-small",
          fallback: { provider: "anthropic", model: "claude-haiku-5-5" },
        },
      })
    ).toMatchObject({
      reason: "ai-role-model-unsuitable",
      provider: "anthropic",
    });
  });

  it("refuses a fallback on the role's own provider", () => {
    expect(
      refusalOf({
        writer: {
          provider: "openai",
          model: "gpt-6.2-sol",
          fallback: { provider: "openai", model: "gpt-6-luna" },
        },
      })
    ).toMatchObject({ reason: "ai-role-fallback-same-provider" });
  });

  it("allows a model the list doesn't know", () => {
    expect(refusalOf({ vision: { provider: "openai", model: "gpt-7" } })).toBe(
      undefined
    );
  });
});
