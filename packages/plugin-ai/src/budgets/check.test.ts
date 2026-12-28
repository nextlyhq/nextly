/**
 * A run a budget applies to is estimated before it runs, and a model with no
 * price can't be: the run is refused asking for one, before anything is read
 * or sent.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { runEstimateMicroUsd } from "./check";

const DAY = "2026-12-17";
const PROVIDERS = [
  { id: "openai", kind: "openai" as const },
  { id: "ollama", kind: "openai-compatible" as const },
];
const TASK = { owner: "@acme/seo", name: "meta-description" };

/** What `run` throws, or undefined when it doesn't. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("a run's estimate with a model that has no price", () => {
  it("is refused with AI_MODEL_NOT_PRICED, asking for a price, which may be zero", () => {
    const error = thrownBy(() =>
      runEstimateMicroUsd(
        { task: TASK, role: { provider: "ollama", model: "llama3.2" } },
        PROVIDERS,
        [],
        DAY
      )
    );
    expect(NextlyError.is(error) ? error.code : error).toBe(
      "AI_MODEL_NOT_PRICED"
    );
    expect(NextlyError.is(error) ? error.publicMessage : "").toContain(
      "a local model can be given a price of zero"
    );
    expect(NextlyError.is(error) ? error.publicMessage : "").toContain(
      '"llama3.2" on the AI provider "ollama"'
    );
  });

  it("is refused when the role's fallback has no price, though its own model has one", () => {
    const error = thrownBy(() =>
      runEstimateMicroUsd(
        {
          task: TASK,
          role: {
            provider: "openai",
            model: "gpt-6.2-sol",
            fallback: {
              provider: "ollama",
              model: "llama3.2",
              tested: "untested",
            },
          },
        },
        PROVIDERS,
        [],
        DAY
      )
    );
    expect(NextlyError.is(error) ? error.code : error).toBe(
      "AI_MODEL_NOT_PRICED"
    );
  });

  it("goes ahead at the dearer of the two once the owner prices the local model at zero", () => {
    expect(
      runEstimateMicroUsd(
        {
          task: TASK,
          role: {
            provider: "openai",
            model: "gpt-6.2-sol",
            fallback: {
              provider: "ollama",
              model: "llama3.2",
              tested: "untested",
            },
          },
        },
        PROVIDERS,
        [
          {
            provider: "ollama",
            model: "llama3.2",
            inMicroUsdPerMillion: 0,
            outMicroUsdPerMillion: 0,
          },
        ],
        DAY
      )
    ).toBe(14_000);
  });
});
