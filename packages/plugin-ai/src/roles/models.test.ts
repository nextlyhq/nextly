/**
 * The dated model list, the models it proposes for each provider, and what a
 * role may be mapped to: a model known to lack what the role needs is
 * refused with the reason, one the list doesn't know is untested.
 */
import { AI_MODEL_ROLES } from "nextly/ai-contract";
import { describe, expect, it } from "vitest";

import { AI_PROVIDER_KINDS } from "../options";

import { MODEL_LIST } from "./model-list";
import { checkRoleModel, proposedModels } from "./models";

describe("the models proposed when a provider is set up", () => {
  it.each([
    [
      "openai",
      {
        fast: "gpt-6-luna",
        writer: "gpt-6.2-sol",
        vision: "gpt-6.1-terra",
        embedding: "text-embedding-3-small",
        image: "gpt-image-2.6-flare",
      },
    ],
    [
      "anthropic",
      {
        fast: "claude-haiku-5-5",
        writer: "claude-sonnet-5-5",
        vision: "claude-haiku-5-5",
      },
    ],
    [
      "google",
      {
        fast: "gemini-3.5-flash-lite",
        writer: "gemini-3.8-flash",
        vision: "gemini-3.5-flash-lite",
        embedding: "gemini-embedding-2",
        image: "gemini-3.1-flash-image",
      },
    ],
    [
      "mistral",
      {
        fast: "mistral-small-latest",
        writer: "mistral-large-latest",
        vision: "mistral-small-latest",
        embedding: "mistral-embed",
      },
    ],
    [
      "bedrock",
      {
        fast: "global.anthropic.claude-haiku-5-5",
        writer: "global.anthropic.claude-sonnet-5-5",
        vision: "global.anthropic.claude-haiku-5-5",
        embedding: "amazon.titan-embed-text-v2:0",
      },
    ],
    [
      "gateway",
      {
        fast: "openai/gpt-6-luna",
        writer: "anthropic/claude-sonnet-5.5",
        vision: "google/gemini-3.5-flash-lite",
        embedding: "openai/text-embedding-3-small",
        image: "openai/gpt-image-2.6-flare",
      },
    ],
    ["azure", {}],
    ["openai-compatible", {}],
  ] as const)("%s proposes exactly these", (kind, expected) => {
    expect(proposedModels(kind)).toEqual(expected);
  });

  it("covers every kind of provider, each with the day it was read", () => {
    expect(Object.keys(MODEL_LIST).sort()).toEqual(
      [...AI_PROVIDER_KINDS].sort()
    );
    for (const kind of AI_PROVIDER_KINDS) {
      const list = MODEL_LIST[kind];
      expect(list.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // A kind that proposes models says where they were read; one that
      // proposes none says why.
      if (Object.keys(list.proposed).length > 0) {
        expect(list.sources.length).toBeGreaterThan(0);
        for (const source of list.sources)
          expect(source).toMatch(/^https:\/\//);
      } else {
        expect(list.note).toBeTruthy();
      }
    }
  });

  it("proposes for each role only a model the list says can serve it", () => {
    for (const kind of AI_PROVIDER_KINDS) {
      for (const role of AI_MODEL_ROLES) {
        const model = proposedModels(kind)[role];
        if (model === undefined) continue;
        expect({
          kind,
          role,
          model,
          ...checkRoleModel(kind, role, model),
        }).toEqual({ kind, role, model, verdict: "known" });
      }
    }
  });
});

describe("what a role may be mapped to", () => {
  it('refuses an embedding model for "vision", naming the first thing it lacks', () => {
    expect(
      checkRoleModel("openai", "vision", "text-embedding-3-small")
    ).toEqual({
      verdict: "refused",
      reason:
        '"text-embedding-3-small" can\'t answer in text, which the "vision" role needs',
    });
  });

  it.each(["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"])(
    'refuses %s for "vision": it takes images in but answers in no text',
    model => {
      expect(checkRoleModel("openai", "vision", model)).toEqual({
        verdict: "refused",
        reason: `"${model}" can't answer in text, which the "vision" role needs`,
      });
    }
  );

  it('refuses a model known to make no vectors for "embedding", saying why', () => {
    expect(
      checkRoleModel("anthropic", "embedding", "claude-haiku-5-5")
    ).toEqual({
      verdict: "refused",
      reason:
        '"claude-haiku-5-5" can\'t turn text into vectors, which the "embedding" role needs',
    });
  });

  it('refuses a model known to make no images for "image"', () => {
    expect(checkRoleModel("google", "image", "gemini-3.8-flash")).toMatchObject(
      {
        verdict: "refused",
      }
    );
  });

  it("allows a model the list doesn't know, marked untested", () => {
    expect(checkRoleModel("openai", "vision", "gpt-7-preview")).toEqual({
      verdict: "untested",
    });
    expect(
      checkRoleModel("openai-compatible", "embedding", "nomic-embed")
    ).toEqual({
      verdict: "untested",
    });
    // A name that is only a property of every object is still unknown.
    expect(checkRoleModel("openai", "fast", "constructor")).toEqual({
      verdict: "untested",
    });
  });

  it("knows a model that can serve the role", () => {
    expect(checkRoleModel("openai", "vision", "gpt-6.1-terra")).toEqual({
      verdict: "known",
    });
  });
});
