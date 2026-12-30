/**
 * Where the bar folds for a document's controls (under 44rem of room), the
 * trail gives way: the steps before the way back step aside, so the way back
 * and the page's name keep the room. The steps after the way back are part of
 * where the page sits and stay: Settings › AI › Models reads "Settings / AI /
 * Models", never "Settings / Models".
 */
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import { UNFOLDED_BAR_ONLY } from "./bar-fold";
import { BarTrail } from "./HeaderTrail";

/** The trail item holding `label`. */
function stepOf(label: string): HTMLElement {
  const item = screen.getByText(label).closest("li");
  if (item === null) throw new Error(`no trail item holds "${label}"`);
  return item;
}

/** Whether the item steps aside where the bar folds. */
function foldsAway(item: HTMLElement): boolean {
  return item.className.split(/\s+/).includes(UNFOLDED_BAR_ONLY);
}

describe("the trail where the bar folds", () => {
  it("keeps a step after the way back", () => {
    // Settings has a page of its own and AI does not, so Settings is the way
    // back and AI comes after it.
    render(
      <BarTrail
        steps={[
          { label: "Settings", href: "/admin/settings" },
          { label: "AI" },
        ]}
        current="Models"
      />
    );

    expect(foldsAway(stepOf("Settings"))).toBe(false);
    expect(foldsAway(stepOf("AI"))).toBe(false);
  });

  it("steps aside the steps before the way back", () => {
    render(
      <BarTrail
        steps={[
          { label: "Content", opensMenu: true },
          { label: "Announcements" },
          { label: "Posts", href: "/admin/collections/posts" },
        ]}
        current="A post"
      />
    );

    expect(foldsAway(stepOf("Content"))).toBe(true);
    expect(foldsAway(stepOf("Announcements"))).toBe(true);
    expect(foldsAway(stepOf("Posts"))).toBe(false);
  });

  it("keeps every step where the trail has no way back", () => {
    render(
      <BarTrail
        steps={[{ label: "Settings" }, { label: "AI" }]}
        current="Models"
      />
    );

    expect(foldsAway(stepOf("Settings"))).toBe(false);
    expect(foldsAway(stepOf("AI"))).toBe(false);
  });
});
