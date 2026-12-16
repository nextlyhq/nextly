/**
 * The settings the site's code and an admin share: screen sizes, the CSS
 * variable prefix, the fluid text range and the dark mode switch. Each is
 * read as three values (the code's, the admin's saved change, and whether the
 * code locks it), by one function, and the merge every surface reads uses it.
 */
import {
  fluidValue,
  type BreakpointSet,
  type NamedClass,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  codeSiteStyle,
  resolveSiteStyle,
  siteCssPrefix,
  siteSetting,
  type SiteStyleData,
  type SiteStyleOptions,
} from "./site-style";
import { readSiteStyleRecord } from "./site-style-record";

const TABLET_1024: BreakpointSet = {
  viewport: [{ id: "tablet", label: "Tablet", maxWidth: 1024 }],
  container: [],
};
const TABLET_1000: BreakpointSet = {
  viewport: [{ id: "tablet", label: "Tablet", maxWidth: 1000 }],
  container: [],
};
const TABLET_960: BreakpointSet = {
  viewport: [{ id: "tablet", label: "Tablet", maxWidth: 960 }],
  container: [],
};

/** A code tier stating `breakpoints`, locked or not. */
function code(breakpoints: BreakpointSet, locked = false): SiteStyleData {
  return codeSiteStyle({
    breakpoints: locked ? { value: breakpoints, locked: true } : breakpoints,
  });
}

describe("one setting, read as the code's value, the admin's change and the lock", () => {
  it("uses the code's value where the admin changed nothing", () => {
    const read = siteSetting("breakpoints", code(TABLET_1024), undefined);
    expect(read).toEqual({
      value: TABLET_1024,
      code: TABLET_1024,
      stored: undefined,
      changed: false,
      locked: false,
    });
  });

  it("uses the admin's change over the code's value, and says it changed", () => {
    const read = siteSetting("breakpoints", code(TABLET_1024), {
      breakpoints: TABLET_1000,
    });
    expect(read.value).toEqual(TABLET_1000);
    expect(read.code).toEqual(TABLET_1024);
    expect(read.changed).toBe(true);
    expect(read.locked).toBe(false);
  });

  it("goes back to the code's value once the admin's change is removed", () => {
    // "Use the code value" stores nothing: an empty set is nothing stored.
    const read = siteSetting("breakpoints", code(TABLET_1024), {
      breakpoints: { viewport: [], container: [] },
    });
    expect(read.value).toEqual(TABLET_1024);
    expect(read.changed).toBe(false);
  });

  it("does not call a saved value equal to the code's a change", () => {
    const read = siteSetting("breakpoints", code(TABLET_1024), {
      breakpoints: TABLET_1024,
    });
    expect(read.changed).toBe(false);
  });

  it("says nothing changed where the code sets no value", () => {
    const read = siteSetting("prefix", codeSiteStyle({}), {
      tokens: { tokens: [], prefix: "--brand-" },
    });
    expect(read.value).toBe("--brand-");
    expect(read.code).toBeUndefined();
    expect(read.changed).toBe(false);
  });

  it("uses the code's value where the code locks it, whatever is stored", () => {
    const read = siteSetting("breakpoints", code(TABLET_1024, true), {
      breakpoints: TABLET_1000,
    });
    expect(read.value).toEqual(TABLET_1024);
    expect(read.stored).toEqual(TABLET_1000);
    expect(read.changed).toBe(false);
    expect(read.locked).toBe(true);
  });

  it("uses a new code value where the admin has not changed the setting", () => {
    const read = siteSetting("breakpoints", code(TABLET_960), undefined);
    expect(read.value).toEqual(TABLET_960);
    expect(read.changed).toBe(false);
  });

  it("keeps the admin's change over a new code value, and still says so", () => {
    const read = siteSetting("breakpoints", code(TABLET_960), {
      breakpoints: TABLET_1000,
    });
    expect(read.value).toEqual(TABLET_1000);
    expect(read.code).toEqual(TABLET_960);
    expect(read.changed).toBe(true);
  });
});

describe("the merge every surface reads", () => {
  const stored: SiteStyleData = {
    breakpoints: TABLET_1000,
    tokens: {
      tokens: [],
      prefix: "--acme-",
      fluidRange: { min: 400, max: 1200 },
      darkMode: "media",
    },
  };
  const options: SiteStyleOptions = {
    breakpoints: TABLET_1024,
    tokens: {
      tokens: [],
      prefix: "--brand-",
      fluidRange: { min: 360, max: 1280 },
      darkMode: "attribute",
    },
  };

  it("lays the admin's changes over the code's values", () => {
    const merged = resolveSiteStyle(codeSiteStyle(options), stored);
    expect(merged.breakpoints).toEqual(TABLET_1000);
    expect(merged.tokens?.prefix).toBe("--acme-");
    expect(merged.tokens?.fluidRange).toEqual({ min: 400, max: 1200 });
    expect(merged.tokens?.darkMode).toBe("media");
  });

  it("keeps each locked setting at the code's value", () => {
    const locked = codeSiteStyle({
      breakpoints: { value: TABLET_1024, locked: true },
      tokens: {
        tokens: [],
        prefix: { value: "--brand-", locked: true },
        fluidRange: { value: { min: 360, max: 1280 }, locked: true },
        darkMode: { value: "attribute", locked: true },
      },
    });
    const merged = resolveSiteStyle(locked, stored);
    expect(merged.breakpoints).toEqual(TABLET_1024);
    expect(merged.tokens?.prefix).toBe("--brand-");
    expect(merged.tokens?.fluidRange).toEqual({ min: 360, max: 1280 });
    expect(merged.tokens?.darkMode).toBe("attribute");
    // Merged again over the stored record, the locks still hold.
    expect(resolveSiteStyle(merged, stored).breakpoints).toEqual(TABLET_1024);
  });

  it("locks one setting and leaves the others to the admin", () => {
    const merged = resolveSiteStyle(
      codeSiteStyle({
        ...options,
        tokens: {
          ...options.tokens,
          tokens: [],
          prefix: { value: "--brand-", locked: true },
        },
      }),
      stored
    );
    expect(merged.tokens?.prefix).toBe("--brand-");
    expect(merged.breakpoints).toEqual(TABLET_1000);
    expect(merged.tokens?.darkMode).toBe("media");
  });

  it("says which tier the prefix comes from, and whether it is locked", () => {
    expect(siteCssPrefix(codeSiteStyle(options), stored)).toMatchObject({
      current: "--acme-",
      code: "--brand-",
      stored: "--acme-",
      changed: true,
    });
    const locked = siteCssPrefix(
      codeSiteStyle({
        tokens: { tokens: [], prefix: { value: "--brand-", locked: true } },
      }),
      stored
    );
    expect(locked).toMatchObject({ current: "--brand-", locked: true });
    expect(locked).not.toHaveProperty("changed");
  });
});

describe("a fluid range the code locks over one stored before the lock", () => {
  it("draws the stored fluid sizes across the code's range", () => {
    const STORED = { min: 400, max: 1200 };
    const CODE = { min: 360, max: 1280 };
    const SIZES = { small: 16, large: 24 };
    const merged = resolveSiteStyle(
      codeSiteStyle({
        tokens: { tokens: [], fluidRange: { value: CODE, locked: true } },
      }),
      {
        tokens: {
          tokens: [
            {
              name: "font-size.lead",
              kind: "dimension",
              values: { light: fluidValue(SIZES, STORED) },
              fluid: SIZES,
            },
          ],
          fluidRange: STORED,
          siteText: {
            body: { fontSize: fluidValue(SIZES, STORED), fluid: SIZES },
          },
        },
      }
    );
    expect(merged.tokens?.fluidRange).toEqual(CODE);
    expect(merged.tokens?.tokens[0]?.values.light).toBe(
      fluidValue(SIZES, CODE)
    );
    expect(merged.tokens?.siteText?.body?.fontSize).toBe(
      fluidValue(SIZES, CODE)
    );
  });
});

describe("text styles saved across an earlier locked range", () => {
  it("draw across the range the code locks now, from their two sizes", () => {
    const SIZES = { small: 16, large: 32 };
    const STORED = { min: 400, max: 1200 };
    const EARLIER_LOCK = { min: 320, max: 1440 };
    const NOW = { min: 360, max: 1280 };
    const style = {
      id: "t-lead",
      slug: "lead",
      label: "Lead",
      orderIndex: 0,
      role: "text",
      // Saved while an earlier lock was in place, which nothing records.
      styles: { base: { base: { fontSize: fluidValue(SIZES, EARLIER_LOCK) } } },
      fluidSizes: { base: SIZES },
    } as NamedClass;
    const typed = {
      ...style,
      id: "t-typed",
      slug: "typed",
      styles: { base: { base: { fontSize: "20px" } } },
    } as NamedClass;
    const merged = resolveSiteStyle(
      codeSiteStyle({
        tokens: { tokens: [], fluidRange: { value: NOW, locked: true } },
      }),
      { tokens: { tokens: [], fluidRange: STORED }, classes: [style, typed] }
    );
    const byId = new Map(merged.classes?.map(entry => [entry.id, entry]));
    expect(byId.get("t-lead")?.styles.base?.base?.fontSize).toBe(
      fluidValue(SIZES, NOW)
    );
    // A size typed by hand is the author's, and stays.
    expect(byId.get("t-typed")?.styles.base?.base?.fontSize).toBe("20px");
  });
});

describe("a lock written next to its value", () => {
  it("is read as the value, with the setting listed as locked", () => {
    const style = codeSiteStyle({
      breakpoints: { value: TABLET_1024, locked: true },
      tokens: { tokens: [], prefix: { value: "--brand-", locked: true } },
    });
    expect(style.breakpoints).toEqual(TABLET_1024);
    expect(style.tokens?.prefix).toBe("--brand-");
    expect(style.locked).toEqual(["breakpoints", "prefix"]);
  });

  it("reads `locked: false` as a starting value the admin can change", () => {
    const style = codeSiteStyle({
      tokens: { tokens: [], prefix: { value: "--brand-", locked: false } },
    });
    expect(style.tokens?.prefix).toBe("--brand-");
    expect(style.locked).toBeUndefined();
  });

  it("leaves a style with no lock as it is, the same object", () => {
    const options: SiteStyleOptions = { breakpoints: TABLET_1024 };
    expect(codeSiteStyle(options)).toBe(options);
  });

  it("reads a code tier again as it is", () => {
    const once = codeSiteStyle({
      tokens: { tokens: [], prefix: { value: "--brand-", locked: true } },
    });
    expect(codeSiteStyle(once)).toEqual(once);
  });

  it("travels to the editor, which reads back only the settings it knows", () => {
    const style = codeSiteStyle({
      breakpoints: { value: TABLET_1024, locked: true },
    });
    const sent = JSON.parse(JSON.stringify(style)) as unknown;
    expect(readSiteStyleRecord(sent).locked).toEqual(["breakpoints"]);
    expect(
      readSiteStyleRecord({ locked: ["prefix", "classes", 3] }).locked
    ).toEqual(["prefix"]);
  });
});
