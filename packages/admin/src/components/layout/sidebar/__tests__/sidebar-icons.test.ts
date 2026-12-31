/**
 * One icon per place in the sidebar.
 *
 * The rail and the Settings panel are scanned by their icons before their
 * labels are read, so two places drawing the same glyph read as one place.
 * These hold the core-declared entries apart: the rail's own items and its
 * Search button, the Settings panel's destinations, and the two surfaces
 * against each other. A plugin's rail icon is the plugin's own declaration and
 * is held in that plugin's package, not here.
 */
import { describe, expect, it } from "vitest";

import { RAIL_SEARCH_ICON } from "@admin/components/shared/command-palette/PaletteSearchButton";

import { SETTINGS_NAV } from "../lib/settings-nav";
import { MAIN_MENU_ITEMS } from "../sidebar-types";

/** Every place on the rail core declares, Search included, by id. */
const railIcons: readonly (readonly [string, unknown])[] = [
  ["search", RAIL_SEARCH_ICON],
  ...MAIN_MENU_ITEMS.map(item => [item.id, item.icon] as const),
];

/** Every Settings destination, by id. */
const settingsIcons: readonly (readonly [string, unknown])[] =
  SETTINGS_NAV.flatMap(group =>
    group.items.map(item => [item.id, item.icon] as const)
  );

/** The ids that draw an icon some earlier id already drew. */
function sharedIcons(
  entries: readonly (readonly [string, unknown])[]
): string[] {
  const firstOf = new Map<unknown, string>();
  const shared: string[] = [];
  for (const [id, icon] of entries) {
    const first = firstOf.get(icon);
    if (first === undefined) firstOf.set(icon, id);
    else shared.push(`${first} and ${id}`);
  }
  return shared;
}

/**
 * The rail items that share an icon with a Settings destination on purpose,
 * as `rail id → settings id`. Each pair is one subject reached two ways, so
 * the shared glyph is a correct reading rather than a clash.
 */
const SAME_SUBJECT: ReadonlyMap<string, string> = new Map([
  // The rail's Settings item opens Settings on its General page.
  ["settings", "general"],
  // The translation worklist and the setting that adds a language are both
  // the site's languages.
  ["translations", "languages"],
]);

describe("sidebar icons", () => {
  it("draws every rail item, Search included, with its own icon", () => {
    expect(sharedIcons(railIcons)).toEqual([]);
  });

  it("draws every Settings destination with its own icon", () => {
    expect(sharedIcons(settingsIcons)).toEqual([]);
  });

  it("shares a rail item's icon with a Settings destination only for one subject", () => {
    const clashes: string[] = [];
    for (const [railId, railIcon] of railIcons) {
      for (const [settingsId, settingsIcon] of settingsIcons) {
        if (railIcon !== settingsIcon) continue;
        if (SAME_SUBJECT.get(railId) === settingsId) continue;
        clashes.push(`${railId} and ${settingsId}`);
      }
    }
    expect(clashes).toEqual([]);
  });

  it("keeps every allowed pairing real, so a stale one cannot hide a clash", () => {
    // Positive control for the case above: each pair it excuses still names a
    // rail item and a Settings destination that draw the same icon.
    for (const [railId, settingsId] of SAME_SUBJECT) {
      const rail = railIcons.find(([id]) => id === railId);
      const settings = settingsIcons.find(([id]) => id === settingsId);
      expect(rail, `rail item "${railId}"`).toBeDefined();
      expect(settings, `Settings destination "${settingsId}"`).toBeDefined();
      expect(rail?.[1]).toBe(settings?.[1]);
    }
  });
});
