/**
 * The shared Direct API instance refuses trust as a default.
 *
 * The first `requireNextly(config)` builds the instance every caller shares,
 * so a default of `overrideAccess: true` there would make a hook's
 * `req.nextly` and the `nextly` import skip the rules for everyone. It is
 * refused before anything is built or reused; trust is asked for per call,
 * and an instance of one's own may still be made trusted.
 *
 * What would separate this from a plausible broken guard: one that also
 * refused the checked default (`false`), or one that ran after the singleton
 * was reused and so let a later call's trust be silently ignored rather than
 * refused.
 */
import { describe, expect, it } from "vitest";

import { Nextly, requireNextly } from "../nextly";

describe("the shared Direct API instance", () => {
  it("refuses overrideAccess: true as its default, before anything is built", () => {
    expect(() => requireNextly({ overrideAccess: true })).toThrow(
      expect.objectContaining({ code: "INVALID_INPUT" })
    );
  });

  it("does not refuse the checked default for it", () => {
    // Without services registered it refuses for that reason instead, by
    // name: the control that the trust refusal above is not refusing every
    // config.
    expect(() => requireNextly({ overrideAccess: false })).toThrow(
      expect.objectContaining({
        code: "INTERNAL_ERROR",
        publicMessage: expect.stringContaining("services not initialized"),
      })
    );
  });

  it("leaves an instance of one's own free to be trusted", () => {
    expect(new Nextly({ overrideAccess: true }).defaultConfig).toMatchObject({
      overrideAccess: true,
    });
  });

  it("reads an undefined default as checked, never as trust", () => {
    // Forwarded from an optional, `undefined` would otherwise reach every
    // reader that asks whether the default is anything but `false`.
    expect(
      new Nextly({ overrideAccess: undefined }).defaultConfig.overrideAccess
    ).toBe(false);
    expect(new Nextly().defaultConfig.overrideAccess).toBe(false);
  });
});
