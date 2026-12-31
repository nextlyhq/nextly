/**
 * The Site Style Single refuses a write that stores a value of a setting the
 * site's code locks, whichever door it came through and whoever made it: the
 * Settings routes' marked writes, the Design panel's, and the server's own.
 */
import { describe, expect, it } from "vitest";

import { codeSiteStyle } from "./site-style";
import {
  SITE_SETTINGS_WRITE_CONTEXT,
  siteStyleSingle,
} from "./site-style-storage";

const TABLET_1024 = {
  viewport: [{ id: "tablet", label: "Tablet", maxWidth: 1024 }],
  container: [],
};
const TABLET_1000 = {
  viewport: [{ id: "tablet", label: "Tablet", maxWidth: 1000 }],
  container: [],
};

/** The code tier: screen sizes and the prefix locked, the fluid range not. */
const defaults = codeSiteStyle({
  breakpoints: { value: TABLET_1024, locked: true },
  tokens: {
    tokens: [],
    prefix: { value: "--brand-", locked: true },
    fluidRange: { min: 360, max: 1280 },
  },
});

/** Every hook the Single runs before validation, in order, on one write. */
async function refusal(hook: {
  data?: Record<string, unknown>;
  originalData?: Record<string, unknown>;
  user?: { id: string };
  context?: Record<string, unknown>;
}): Promise<unknown> {
  const hooks = siteStyleSingle({ defaults }).hooks?.beforeValidate ?? [];
  try {
    for (const run of hooks) await run(hook as never);
  } catch (error) {
    return error;
  }
  return undefined;
}

const author = { id: "user-1" };

describe("a write of a setting the site's code locks", () => {
  it("is refused from Settings' own door, saying the developer sets it", async () => {
    const error = await refusal({
      data: { breakpoints: TABLET_1000 },
      originalData: {},
      user: author,
      context: { ...SITE_SETTINGS_WRITE_CONTEXT },
    });
    expect(error).toMatchObject({
      code: "FORBIDDEN",
      publicMessage:
        "Screen sizes are set by your developer in the site's code, so they can't be changed here.",
    });
  });

  it("is refused from the server's own code, which no other door guard stops", async () => {
    const error = await refusal({
      data: { tokens: { tokens: [], prefix: "--acme-" } },
      originalData: {},
      context: {},
    });
    expect(error).toMatchObject({
      code: "FORBIDDEN",
      publicMessage:
        "The CSS variable prefix is set by your developer in the site's code, so it can't be changed here.",
    });
  });

  it("passes a write that leaves an older stored value as it is", async () => {
    const error = await refusal({
      data: { tokens: { tokens: [], prefix: "--acme-" } },
      originalData: { tokens: { tokens: [], prefix: "--acme-" } },
      user: author,
      context: {},
    });
    expect(error).toBeUndefined();
  });

  it("passes a write clearing the stored value, or storing the code's own", async () => {
    expect(
      await refusal({
        data: { breakpoints: null },
        originalData: { breakpoints: TABLET_1000 },
        user: author,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      })
    ).toBeUndefined();
    expect(
      await refusal({
        data: { breakpoints: TABLET_1024 },
        originalData: {},
        user: author,
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      })
    ).toBeUndefined();
  });

  it("leaves a malformed set to the field's own check, rather than failing on it", async () => {
    for (const breakpoints of [{ viewport: [] }, { viewport: "x" }, "x"]) {
      const error = await refusal({
        data: { breakpoints },
        originalData: {},
        context: { ...SITE_SETTINGS_WRITE_CONTEXT },
      });
      // Not a crash and not the lock: the shape check refuses it later.
      expect(error).toBeUndefined();
    }
  });

  it("leaves a setting the code does not lock to the admin", async () => {
    const error = await refusal({
      data: { tokens: { tokens: [], fluidRange: { min: 400, max: 1200 } } },
      originalData: {},
      user: author,
      context: {},
    });
    expect(error).toBeUndefined();
  });
});
