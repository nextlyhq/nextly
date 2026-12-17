import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { dayOf } from "../ledger/month";
import type { AIProviderKind } from "../options";

import { costMicroUsd, microToUsd, type TokenPrice } from "./money";
import { listedPrice } from "./prices";
import { readSetting, writeSetting } from "./settings-row";
import { USD_AMOUNT } from "./store";

/** The settings row the owner's prices are saved under. */
export const PRICES_KEY = "price-overrides";

/**
 * A price the owner set for one provider's model, in micro-dollars per
 * million tokens, in and out. It wins over the price list's for that model,
 * whatever day, and zero is a price: a model run locally costs nothing.
 */
export interface PriceOverride extends TokenPrice {
  /** The provider's id, as the config or the AI settings name it. */
  readonly provider: string;
  readonly model: string;
}

const PRICE = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** The owner's prices as stored, parsed again whenever read. */
export const STORED_PRICES: z.ZodType<PriceOverride[]> = z
  .array(
    z.strictObject({
      provider: z.string().min(1).max(40),
      model: z.string().min(1).max(200),
      inMicroUsdPerMillion: PRICE,
      outMicroUsdPerMillion: PRICE,
    })
  )
  .max(500);

/**
 * The owner's prices, as the AI settings send them, replacing the last: in
 * US dollars per million tokens.
 */
const PRICES_BODY = z.strictObject({
  overrides: z
    .array(
      z.strictObject({
        provider: z.string().min(1).max(40),
        model: z.string().min(1).max(200),
        inUsdPerMillion: USD_AMOUNT,
        outUsdPerMillion: USD_AMOUNT,
      })
    )
    .max(500),
});

/**
 * The prices the owner set (none when they set none), or null when what is
 * saved no longer parses (edited by hand).
 */
async function storedPrices(
  db: PluginContext["db"]
): Promise<PriceOverride[] | null> {
  const saved = await readSetting(db, PRICES_KEY);
  if (saved === undefined) return [];
  const parsed = STORED_PRICES.safeParse(saved);
  return parsed.success ? parsed.data : null;
}

/**
 * The prices the owner set; none when they set none. Prices that no longer
 * parse (edited by hand) are refused rather than read as none, since a run's
 * cost would then be estimated from the list against the owner's word.
 */
export async function readPriceOverrides(
  db: PluginContext["db"]
): Promise<PriceOverride[]> {
  const prices = await storedPrices(db);
  if (prices === null) {
    throw NextlyError.serviceUnavailable({
      publicMessage:
        "The AI settings' model prices can't be read, so no AI task was run. Save the prices again in the AI settings.",
      logContext: { reason: "ai-prices-unreadable" },
    });
  }
  return prices;
}

/**
 * Saves the prices sent in `body`, replacing the last, by `actorUserId`.
 * Refuses a body that isn't prices, or prices one provider's model twice.
 */
export async function savePriceOverrides(
  db: PluginContext["db"],
  body: unknown,
  actorUserId: string | null
): Promise<PriceOverride[]> {
  const parsed = PRICES_BODY.safeParse(body);
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        'Send the prices as { "overrides": [{ "provider": "...", "model": "...", "inUsdPerMillion": dollars, "outUsdPerMillion": dollars }] }, each in US dollars per million tokens; 0 is allowed.',
      logContext: { reason: "ai-prices-invalid" },
    });
  }
  const overrides = parsed.data.overrides.map(each => ({
    provider: each.provider,
    model: each.model,
    inMicroUsdPerMillion: each.inUsdPerMillion,
    outMicroUsdPerMillion: each.outUsdPerMillion,
  }));
  const named = new Set(
    overrides.map(each => JSON.stringify([each.provider, each.model]))
  );
  if (named.size !== overrides.length) {
    throw NextlyError.invalidInput({
      message: "Give each provider's model one price: a model is priced twice.",
      logContext: { reason: "ai-prices-model-twice" },
    });
  }
  await writeSetting(db, PRICES_KEY, overrides, actorUserId);
  return overrides;
}

/** An owner's price as a route answers it: micro-dollars, and the same in dollars. */
export function priceOverrideView(override: PriceOverride): PriceOverride & {
  inUsdPerMillion: string;
  outUsdPerMillion: string;
} {
  return {
    ...override,
    inUsdPerMillion: microToUsd(override.inMicroUsdPerMillion),
    outUsdPerMillion: microToUsd(override.outMicroUsdPerMillion),
  };
}

/**
 * The price of `provider`'s `model` on `day` (`YYYY-MM-DD`, UTC): the
 * owner's own where they set one, else the price list's for the provider's
 * kind, else null. A provider `providers` (the config's) doesn't list has no
 * list price.
 */
export function priceOf(
  providers: readonly { readonly id: string; readonly kind: AIProviderKind }[],
  overrides: readonly PriceOverride[],
  provider: string,
  model: string,
  day: string
): TokenPrice | null {
  const own = overrides.find(
    each => each.provider === provider && each.model === model
  );
  if (own !== undefined) {
    return {
      inMicroUsdPerMillion: own.inMicroUsdPerMillion,
      outMicroUsdPerMillion: own.outMicroUsdPerMillion,
    };
  }
  const configured = providers.find(each => each.id === provider);
  return configured === undefined
    ? null
    : listedPrice(configured.kind, model, day);
}

/**
 * What a run that used `tokensIn` and `tokensOut` on `provider`'s `model` on
 * `at` cost, in micro-dollars from the price in effect that UTC day, or null
 * when the model has no price: the cost its ledger row records. A run with no
 * tokens (one refused or failed before the model answered) cost nothing,
 * priced or not. Prices that no longer parse give no cost rather than
 * refusing: the run has already been paid for and done, and its row is
 * better kept without a cost than lost.
 */
export async function runCostMicroUsd(
  db: PluginContext["db"],
  providers: readonly { readonly id: string; readonly kind: AIProviderKind }[],
  used: {
    readonly provider: string;
    readonly model: string;
    readonly tokensIn: number;
    readonly tokensOut: number;
  },
  at: Date
): Promise<number | null> {
  if (used.tokensIn === 0 && used.tokensOut === 0) return 0;
  const overrides = await storedPrices(db);
  if (overrides === null) return null;
  const price = priceOf(
    providers,
    overrides,
    used.provider,
    used.model,
    dayOf(at)
  );
  return price === null
    ? null
    : costMicroUsd(used.tokensIn, used.tokensOut, price);
}
