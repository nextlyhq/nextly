/**
 * The icon names the first-party plugins declare, held against this barrel.
 *
 * A plugin names its icon as a string (`appearance.icon`, a menu item's
 * `icon`), and the admin draws only what this barrel exports: a name it does
 * not carry falls back to a generic glyph without a word. A third-party name
 * has to be tolerated that way, but the first-party plugins ship beside this
 * barrel, so a name of theirs that it lacks is a mistake this test refuses.
 *
 * Each plugin's own test holds the name it declares; this one holds the other
 * end, so changing a plugin's icon fails there first and points here.
 */
import { describe, expect, it } from "vitest";

import * as Icons from "./index";

/** Each first-party plugin's declared icon names, as its package declares them. */
const DECLARED: Readonly<Record<string, readonly string[]>> = {
  "@nextlyhq/plugin-accounts": ["Contact"],
  "@nextlyhq/plugin-form-builder": ["FileText", "MessageSquare"],
  "@nextlyhq/plugin-mcp": ["Bot"],
  "@nextlyhq/plugin-page-builder": ["Layout"],
  "@nextlyhq/plugin-seo": [
    "Globe",
    "LayoutDashboard",
    "FileText",
    "AlertTriangle",
    "Route",
    "Settings",
  ],
};

const barrel = Icons as Readonly<Record<string, unknown>>;

describe("the icons first-party plugins declare", () => {
  it.each(Object.entries(DECLARED))(
    "%s: every name it declares is one the admin can draw",
    (_plugin, names) => {
      expect(names.filter(name => barrel[name] === undefined)).toEqual([]);
    }
  );

  it("does not take a missing name for a present one", () => {
    // Positive control: a lucide icon this barrel deliberately leaves out is
    // reported missing, so the case above is reading the barrel and not
    // passing everything.
    expect(barrel.Accessibility).toBeUndefined();
  });
});
