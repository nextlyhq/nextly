/**
 * The site's `cache` settings, checked where the config is sanitized: the
 * bound on a `use cache` read's wait for a fill is one second when unset, any
 * whole number of milliseconds from 0 to a minute when set, and refused at
 * boot otherwise, naming the setting, so no read meets a wait that times out
 * at once or never.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { sanitizeConfig } from "../../../shared/types/config";
import {
  DEFAULT_FILL_WAIT_MS,
  MAX_FILL_WAIT_MS,
  sanitizeCacheConfig,
} from "../cache-config";

describe("the cache settings", () => {
  it("default the fill wait to one second", () => {
    expect(sanitizeCacheConfig(undefined)).toEqual({ fillWaitMs: 1_000 });
    expect(sanitizeCacheConfig({})).toEqual({
      fillWaitMs: DEFAULT_FILL_WAIT_MS,
    });
    expect(sanitizeConfig({}).cache).toEqual({ fillWaitMs: 1_000 });
  });

  it("keep a whole number of milliseconds from 0 to a minute", () => {
    for (const fillWaitMs of [0, 250, MAX_FILL_WAIT_MS]) {
      expect(sanitizeConfig({ cache: { fillWaitMs } }).cache).toEqual({
        fillWaitMs,
      });
    }
  });

  it.each([
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    MAX_FILL_WAIT_MS + 1,
  ])("refuse %s, naming the setting", fillWaitMs => {
    let thrown: unknown;
    try {
      sanitizeConfig({ cache: { fillWaitMs } });
    } catch (error) {
      thrown = error;
    }
    expect(NextlyError.is(thrown)).toBe(true);
    expect((thrown as NextlyError).code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify((thrown as NextlyError).publicData)).toContain(
      "cache.fillWaitMs"
    );
  });
});
