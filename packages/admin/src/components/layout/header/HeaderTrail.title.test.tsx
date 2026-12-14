/**
 * The trail's last item names the page on screen, and the bar cuts that name
 * short when it does not fit. The span keeps the whole name for assistive
 * technology; these tests hold it to also carrying it as a native tooltip,
 * so a pointer user can read a name the bar truncates.
 */
import { describe, expect, it } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import { BarTrail } from "./HeaderTrail";

/** A page name longer than a narrow bar can show whole. */
const LONG_TITLE =
  "Quarterly investor relations and editorial planning calendar";

describe("the trail's current page", () => {
  it("carries its whole name in a tooltip where the bar cuts it short", () => {
    expect(LONG_TITLE).toHaveLength(60);
    render(
      <BarTrail
        steps={[{ label: "Posts", href: "/admin/collections/posts" }]}
        current={LONG_TITLE}
      />
    );

    const page = screen.getByText(LONG_TITLE);
    expect(page).toHaveAttribute("aria-current", "page");
    expect(page).toHaveAttribute("title", LONG_TITLE);
  });

  it("carries a short name in a tooltip too, not only long ones", () => {
    render(
      <BarTrail
        steps={[{ label: "Posts", href: "/admin/collections/posts" }]}
        current="Spring is here"
      />
    );

    const page = screen.getByText("Spring is here");
    expect(page).toHaveAttribute("aria-current", "page");
    expect(page).toHaveAttribute("title", "Spring is here");
  });
});
