// @vitest-environment jsdom

/**
 * The Colours tab's foot: "+ Add color", "New group", "Paste colors…" and
 * the "Show built-in colors" switch, in that order, after the last group; on
 * the Colours tab only. "Paste colors…" isn't offered to a reader.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { addThrough } from "./add-form.fixture";
import { TokensPanel } from "./tokens-panel";
import type { VariableGroup } from "./tokens-studio";

afterEach(cleanup);

beforeAll(() => {
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

const SITE: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      kind: "color",
      group: "Brand",
      values: { light: "#1d2b6b" },
    },
    {
      name: "color.text",
      kind: "color",
      group: "Text",
      values: { light: "#3b3f46" },
    },
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
  ],
} as SiteTokenSet;

function Panel({
  groups,
  readOnly = false,
}: {
  groups: readonly VariableGroup[];
  readOnly?: boolean;
}): React.JSX.Element {
  return (
    <TokensPanel
      tokens={SITE}
      currentTokens={() => SITE}
      onChange={() => undefined}
      groups={groups}
      readOnly={readOnly}
    />
  );
}

const follows = (a: Element, b: Element): boolean =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe("the Colours tab's foot", () => {
  it("holds Add color, New group, Paste colors… and the switch, in order, after the last group", () => {
    render(<Panel groups={["colours"]} />);
    const foot = document.querySelector(".nx-colours-foot");
    expect(foot).not.toBeNull();
    const add = screen.getByRole("button", { name: "Add color" });
    const group = screen.getByRole("button", { name: "New group" });
    const setting = screen.getByRole("switch", {
      name: "Show built-in colors",
    });
    const paste = screen.getByRole("button", { name: "Paste colors…" });
    for (const part of [add, group, paste, setting]) {
      expect(foot?.contains(part)).toBe(true);
    }
    expect(follows(add, group)).toBe(true);
    expect(follows(group, paste)).toBe(true);
    expect(follows(paste, setting)).toBe(true);
    expect(paste.getAttribute("aria-haspopup")).toBe("dialog");
    const last = screen.getByRole("button", { name: "Add color to Text" });
    expect(follows(last, add)).toBe(true);
    expect(add.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("offers no Paste colors to a reader", () => {
    render(<Panel groups={["colours"]} readOnly />);
    expect(screen.queryByRole("button", { name: "Paste colors…" })).toBeNull();
  });

  it("is not drawn on another tab", () => {
    render(<Panel groups={["spacing"]} />);
    expect(document.querySelector(".nx-colours-foot")).toBeNull();
  });

  it.each(["Used on this page", "Unused"])(
    "draws a group made with New group while %s lists no colour",
    async filterName => {
      render(
        <TokensPanel
          tokens={SITE}
          currentTokens={() => SITE}
          onChange={() => undefined}
          groups={["colours"]}
          usedOnPage={new Set()}
        />
      );
      const filter = screen.getByRole("radiogroup", { name: "Show colors" });
      fireEvent.click(within(filter).getByRole("radio", { name: filterName }));
      expect(
        document.querySelectorAll(".nx-vars__row[data-variable-key]")
      ).toHaveLength(0);
      await addThrough(
        screen.getByRole("button", { name: "New group" }),
        "New group",
        "Add group",
        { Name: "Accents" }
      );
      expect(
        document.querySelector('[data-colour-group="Accents"]')
      ).not.toBeNull();
    }
  );
});
