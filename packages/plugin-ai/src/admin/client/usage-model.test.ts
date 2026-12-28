/**
 * The price table's rows: each listed model's price is the one billing uses
 * today, and a model a role runs on that neither the list nor the owner
 * prices still has a row, so its first price can be set.
 */
import { describe, expect, it } from "vitest";

import type { PricesAnswer, SettingsStatus } from "../contract";

import { priceRows } from "./usage-model";

const PER_MILLION = { inMicroUsdPerMillion: 1, outMicroUsdPerMillion: 2 };

describe("priceRows", () => {
  it("shows a listed model's price from the period in effect today, as billing does, not a later one", () => {
    const prices = {
      list: {
        google: {
          models: {
            "gemini-x": [
              PER_MILLION,
              {
                since: "2999-01-01",
                inMicroUsdPerMillion: 10,
                outMicroUsdPerMillion: 20,
              },
            ],
          },
        },
      },
      overrides: [],
    } as unknown as PricesAnswer;
    const [row] = priceRows([{ id: "google", kind: "google" }], prices);
    expect(row?.listed).toEqual(PER_MILLION);
  });

  it("offers a row for a model a role runs on that neither the list nor the owner prices, its fallback's too", () => {
    const prices = {
      list: { "openai-compatible": { models: {} } },
      overrides: [],
    } as unknown as PricesAnswer;
    const roles = {
      writer: {
        role: "writer",
        provider: "local",
        model: "stub-writer",
        setIn: "config",
        secondProvider: false,
        fallback: { provider: "local", model: "stub-small" },
      },
      fast: {
        role: "fast",
        provider: "local",
        model: "stub-writer",
        setIn: "settings",
        secondProvider: false,
      },
    } as unknown as SettingsStatus["roles"];
    const rows = priceRows(
      [{ id: "local", kind: "openai-compatible" }],
      prices,
      roles
    );
    expect(rows).toEqual([
      {
        provider: "local",
        model: "stub-writer",
        listed: undefined,
        own: undefined,
      },
      {
        provider: "local",
        model: "stub-small",
        listed: undefined,
        own: undefined,
      },
    ]);
  });
});
