/**
 * The price list the package ships, the owner's prices over it, and a cost
 * worked out from them in whole micro-dollars, never a float.
 */
import { describe, expect, it } from "vitest";

import { runEstimateMicroUsd } from "./check";
import { costMicroUsd, formatUsd, microToUsd, usdToMicro } from "./money";
import { priceOf } from "./price-store";
import { listedPrice, PRICE_LIST } from "./prices";

/** Dollars per million tokens, as a pricing page lists them, in micro-dollars. */
function usd(inUsd: number, outUsd: number) {
  return {
    inMicroUsdPerMillion: Math.round(inUsd * 1_000_000),
    outMicroUsdPerMillion: Math.round(outUsd * 1_000_000),
  };
}

const DAY = "2026-12-17";
const PROVIDERS = [
  { id: "openai", kind: "openai" as const },
  { id: "local", kind: "openai-compatible" as const },
  { id: "azure", kind: "azure" as const },
];

describe("the price list", () => {
  it("lists each model at its standard-tier price, read on 2026-12-15", () => {
    const expected: Record<
      "openai" | "anthropic" | "google" | "mistral",
      Record<string, [number, number]>
    > = {
      openai: {
        "gpt-6.3-astra": [8, 40],
        "gpt-6.2-astra": [8, 40],
        "gpt-6-astra": [10, 50],
        "gpt-6.2-sol": [2, 10],
        "gpt-6.1-sol": [2, 10],
        "gpt-6-sol": [2, 10],
        "gpt-6.1-terra": [1, 5],
        "gpt-6-luna": [0.1, 0.5],
        "text-embedding-3-small": [0.02, 0],
        "text-embedding-3-large": [0.13, 0],
        "gpt-image-2.6-sunburst": [5, 30],
        "gpt-image-2.6-flare": [5, 30],
      },
      anthropic: {
        "claude-fable-5-2": [8, 40],
        "claude-opus-5-5": [4, 20],
        "claude-sonnet-5-5": [2, 10],
        "claude-haiku-5-5": [0.1, 0.5],
      },
      google: {
        "gemini-3.5-flash-lite": [0.3, 2.5],
        "gemini-embedding-2": [0.2, 0],
        "gemini-3.1-flash-image": [0.5, 60],
      },
      mistral: {
        "mistral-large-latest": [0.7, 2.1],
        "mistral-small-latest": [0.15, 0.6],
        "mistral-embed": [0.1, 0],
      },
    };
    for (const kind of ["openai", "anthropic", "google", "mistral"] as const) {
      expect(PRICE_LIST[kind].checked, kind).toBe("2026-12-15");
      expect(PRICE_LIST[kind].sources, kind).toHaveLength(1);
      for (const [model, [inUsd, outUsd]] of Object.entries(expected[kind])) {
        expect(listedPrice(kind, model, DAY), model).toEqual(
          usd(inUsd, outUsd)
        );
      }
    }
    expect(Object.keys(PRICE_LIST.openai.models)).toHaveLength(12);
    expect(Object.keys(PRICE_LIST.anthropic.models)).toHaveLength(4);
    expect(Object.keys(PRICE_LIST.google.models)).toHaveLength(4);
    expect(Object.keys(PRICE_LIST.mistral.models)).toHaveLength(3);
  });

  it("prices gemini-3.8-flash by the period in effect on the run's UTC day", () => {
    expect(listedPrice("google", "gemini-3.8-flash", "2026-12-31")).toEqual(
      usd(0.75, 3.75)
    );
    expect(listedPrice("google", "gemini-3.8-flash", "2027-01-01")).toEqual(
      usd(1.5, 7.5)
    );
  });

  it("lists nothing for Azure, Bedrock, the gateway or an OpenAI-compatible service", () => {
    for (const kind of [
      "azure",
      "bedrock",
      "gateway",
      "openai-compatible",
    ] as const) {
      expect(PRICE_LIST[kind].models, kind).toEqual({});
      expect(PRICE_LIST[kind].note, kind).toBeTruthy();
    }
    expect(listedPrice("openai", "gpt-unknown", DAY)).toBeNull();
    // A name inherited from every object is no model.
    expect(listedPrice("openai", "constructor", DAY)).toBeNull();
  });
});

describe("a run's cost", () => {
  it("is ceil((tokens in × in + tokens out × out) / 1,000,000) in micro-dollars", () => {
    // 2,000 × $2/M + 1,000 × $10/M = $0.004 + $0.01 = 14,000 micro-dollars.
    expect(costMicroUsd(2_000, 1_000, usd(2, 10))).toBe(14_000);
    // A part of a micro-dollar is rounded up, never down.
    expect(costMicroUsd(1, 0, usd(0.1, 0.5))).toBe(1);
    expect(costMicroUsd(0, 0, usd(0.1, 0.5))).toBe(0);
  });

  it("stays exact where the product passes the largest safe float integer", () => {
    const dear = {
      inMicroUsdPerMillion: 99_999_999_999_999,
      outMicroUsdPerMillion: 0,
    };
    // 10M × 99,999,999,999,999 is past 2^53; the quotient is not.
    expect(costMicroUsd(10_000_000, 0, dear)).toBe(999_999_999_999_990);
  });
});

describe("a run's price", () => {
  it("is the list's for the provider's kind, or the owner's for that model, which wins", () => {
    expect(priceOf(PROVIDERS, [], "openai", "gpt-6.2-sol", DAY)).toEqual(
      usd(2, 10)
    );
    const own = {
      provider: "openai",
      model: "gpt-6.2-sol",
      ...usd(1.5, 6),
    };
    expect(priceOf(PROVIDERS, [own], "openai", "gpt-6.2-sol", DAY)).toEqual(
      usd(1.5, 6)
    );
  });

  it("is none for a model nobody priced, and zero where the owner set zero", () => {
    expect(priceOf(PROVIDERS, [], "local", "llama3.2", DAY)).toBeNull();
    expect(priceOf(PROVIDERS, [], "azure", "my-deployment", DAY)).toBeNull();
    expect(
      priceOf(
        PROVIDERS,
        [{ provider: "local", model: "llama3.2", ...usd(0, 0) }],
        "local",
        "llama3.2",
        DAY
      )
    ).toEqual(usd(0, 0));
  });
});

describe("a run's estimate", () => {
  const run = (model: string) => ({
    task: { owner: "@acme/seo", name: "meta" },
    role: { provider: "openai", model },
  });

  it("prices the default tokens at the list's price, and at the owner's where set", () => {
    // 2,000 in × $2/M + 1,000 out × $10/M.
    expect(runEstimateMicroUsd(run("gpt-6.2-sol"), PROVIDERS, [], DAY)).toBe(
      14_000
    );
    expect(
      runEstimateMicroUsd(
        run("gpt-6.2-sol"),
        PROVIDERS,
        [{ provider: "openai", model: "gpt-6.2-sol", ...usd(1, 1) }],
        DAY
      )
    ).toBe(3_000);
  });
});

describe("a dollar amount", () => {
  it("is read as whole micro-dollars from decimal text, never through a float", () => {
    expect(usdToMicro("0.10")).toBe(100_000);
    expect(usdToMicro(12.5)).toBe(12_500_000);
    expect(usdToMicro("0.000001")).toBe(1);
    expect(usdToMicro(0)).toBe(0);
  });

  it("is refused negative, past six decimal places, or as anything else", () => {
    expect(usdToMicro("-1")).toBeNull();
    expect(usdToMicro("0.0000001")).toBeNull();
    expect(usdToMicro("1e3")).toBeNull();
    expect(usdToMicro("")).toBeNull();
  });

  it("is shown exact in an answer, and rounded up to the cent in a message", () => {
    expect(microToUsd(12_500_000)).toBe("12.5");
    expect(microToUsd(1)).toBe("0.000001");
    expect(formatUsd(12_500_000)).toBe("$12.50");
    expect(formatUsd(1)).toBe("$0.01");
    expect(formatUsd(1_234_000_000)).toBe("$1,234.00");
  });
});
