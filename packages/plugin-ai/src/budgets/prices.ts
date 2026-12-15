import type { AIProviderKind } from "../options";

import type { TokenPrice } from "./money";

/**
 * A model's price from a day on: micro-dollars per million tokens, in and
 * out. `since` (`YYYY-MM-DD`, UTC) is the first day it applies; a period
 * without one applies from the start, until the next period's `since`.
 */
export interface PricePeriod extends TokenPrice {
  readonly since?: string;
}

/** One provider kind's prices as its own pricing page listed them, on a date. */
export interface ProviderPriceList {
  /** The day the sources were read, as `YYYY-MM-DD`. */
  readonly checked: string;
  /** Where the prices were read: the provider's own pricing pages. */
  readonly sources: readonly string[];
  /** Each model's prices, as the provider spells the model, by period. */
  readonly models: Readonly<Record<string, readonly PricePeriod[]>>;
  /** Why a kind lists no prices, when it doesn't, in plain words. */
  readonly note?: string;
}

/**
 * A price as micro-dollars per million tokens, in and out: $0.10 per million
 * is 100_000. Written as whole numbers, never derived from a float.
 */
function perMillion(inMicro: number, outMicro: number): PricePeriod {
  return { inMicroUsdPerMillion: inMicro, outMicroUsdPerMillion: outMicro };
}

/** One period's price for a model whose price hasn't changed. */
function always(inMicro: number, outMicro: number): readonly PricePeriod[] {
  return [perMillion(inMicro, outMicro)];
}

const NOT_LISTED =
  "A deployment's model is named by the owner, and its rates weren't verified, so nothing is listed: give each model a price in the AI settings.";

/**
 * The dated price list the package ships: for each provider kind, the
 * standard-tier price of each model its pricing page listed on the day it was
 * read, in micro-dollars per million tokens. Every cost the ledger records
 * and every budget check is an estimate from it, or from a price the owner
 * set for a model in the AI settings, which wins over it (a model run
 * locally can be given a price of zero).
 *
 * It is data, read on the date given, so it ages: a provider's price change
 * reaches a site with the next release that updates it, or sooner through the
 * owner's own price. What isn't modelled: prompt caching discounts, batch
 * rates, and a long prompt's higher rate (Anthropic charges more for prompts
 * over 100,000 tokens); the standard rate is used for every token.
 */
export const PRICE_LIST: Readonly<Record<AIProviderKind, ProviderPriceList>> =
  {
    openai: {
      checked: "2026-12-15",
      sources: ["https://developers.openai.com/api/docs/pricing"],
      models: {
        "gpt-6.3-astra": always(8_000_000, 40_000_000),
        "gpt-6.2-astra": always(8_000_000, 40_000_000),
        "gpt-6-astra": always(10_000_000, 50_000_000),
        "gpt-6.2-sol": always(2_000_000, 10_000_000),
        "gpt-6.1-sol": always(2_000_000, 10_000_000),
        "gpt-6-sol": always(2_000_000, 10_000_000),
        "gpt-6.1-terra": always(1_000_000, 5_000_000),
        "gpt-6-luna": always(100_000, 500_000),
        "text-embedding-3-small": always(20_000, 0),
        "text-embedding-3-large": always(130_000, 0),
        // Text in and image out. An image sent in is $8 per million tokens,
        // counted here at the text rate, so a run with one is under-estimated.
        "gpt-image-2.6-sunburst": always(5_000_000, 30_000_000),
        "gpt-image-2.6-flare": always(5_000_000, 30_000_000),
      },
    },
    anthropic: {
      checked: "2026-12-15",
      sources: ["https://platform.claude.com/docs/en/about-claude/pricing"],
      // A prompt over 100,000 tokens costs more on Haiku 5.5 ($0.50 in and
      // $2.50 out per million), which isn't modelled: such a run is
      // estimated at the standard rate.
      models: {
        "claude-fable-5-2": always(8_000_000, 40_000_000),
        "claude-opus-5-5": always(4_000_000, 20_000_000),
        "claude-sonnet-5-5": always(2_000_000, 10_000_000),
        "claude-haiku-5-5": always(100_000, 500_000),
      },
    },
    google: {
      checked: "2026-12-15",
      sources: ["https://aistudio.google.com/docs/pricing"],
      models: {
        // Its price doubles from 1 January 2027.
        "gemini-3.8-flash": [
          perMillion(750_000, 3_750_000),
          { since: "2027-01-01", ...perMillion(1_500_000, 7_500_000) },
        ],
        "gemini-3.5-flash-lite": always(300_000, 2_500_000),
        "gemini-embedding-2": always(200_000, 0),
        // Text in and image out.
        "gemini-3.1-flash-image": always(500_000, 60_000_000),
      },
    },
    mistral: {
      checked: "2026-12-15",
      sources: ["https://docs.mistral.ai/inference/pricing"],
      models: {
        // Large 4 and Small 4, which the "latest" names point to.
        "mistral-large-latest": always(700_000, 2_100_000),
        "mistral-small-latest": always(150_000, 600_000),
        "mistral-embed": always(100_000, 0),
      },
    },
    azure: { checked: "2026-12-15", sources: [], models: {}, note: NOT_LISTED },
    bedrock: {
      checked: "2026-12-15",
      sources: [],
      models: {},
      note: NOT_LISTED,
    },
    gateway: {
      checked: "2026-12-15",
      sources: [],
      models: {},
      note: NOT_LISTED,
    },
    "openai-compatible": {
      checked: "2026-12-15",
      sources: [],
      models: {},
      note: "A service speaking OpenAI's API serves whatever models it runs, often on the owner's own machine, so nothing is listed: give each model a price in the AI settings, zero for one run locally.",
    },
  };

/**
 * The listed price of `model` on `kind` on `day` (`YYYY-MM-DD`, UTC): the
 * period with the latest `since` on or before that day. Null when the list
 * has no price for the model then.
 */
export function listedPrice(
  kind: AIProviderKind,
  model: string,
  day: string
): TokenPrice | null {
  const periods = Object.prototype.hasOwnProperty.call(
    PRICE_LIST[kind].models,
    model
  )
    ? PRICE_LIST[kind].models[model]
    : undefined;
  let found: PricePeriod | null = null;
  for (const period of periods ?? []) {
    // Dates as `YYYY-MM-DD` compare as text in date order.
    const starts = period.since ?? "";
    if (starts <= day && (found === null || starts >= (found.since ?? ""))) {
      found = period;
    }
  }
  return found === null
    ? null
    : {
        inMicroUsdPerMillion: found.inMicroUsdPerMillion,
        outMicroUsdPerMillion: found.outMicroUsdPerMillion,
      };
}
