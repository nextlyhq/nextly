// @vitest-environment jsdom
/**
 * The Design panel's way into the style guide: "Style guide" in its header,
 * pressed while the guide is open, and a click on an item in the guide
 * opening Design on the item's tab with the item's group unfolded.
 */
import type { PreferenceStore } from "@nextlyhq/builder";
import {
  BuilderShell,
  useStyleGuide,
  type StyleGuideItem,
} from "@nextlyhq/builder/shell";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DesignGroup, DesignPanel } from "./design-panel";

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function memoryStore(): PreferenceStore {
  let value: string | null = null;
  return {
    read: () => value,
    write: next => {
      value = next;
    },
  };
}

/** A click on an item in the guide. */
function AskFor({ item }: { readonly item: StyleGuideItem }) {
  const { openItem } = useStyleGuide();
  return (
    <button type="button" onClick={() => openItem(item)}>
      ask
    </button>
  );
}

const RADIUS: StyleGuideItem = {
  kind: "variable",
  identity: "radius.sm",
  tab: "spacing",
  fold: "radius",
};

function editor(): React.JSX.Element {
  const folds = memoryStore();
  return (
    <BuilderShell
      store={memoryStore()}
      renderPanel={(panel, view) =>
        panel === "design" ? (
          <DesignPanel
            view={view}
            foldStore={folds}
            tabs={{
              colours: () => <p>colours content</p>,
              type: () => <p>type content</p>,
              spacing: () => (
                <>
                  <DesignGroup id="spacing" heading="Spacing" count={1}>
                    <p>spacing rows</p>
                  </DesignGroup>
                  <DesignGroup id="radius" heading="Radius" count={1}>
                    <p>radius rows</p>
                  </DesignGroup>
                </>
              ),
              styles: () => <p>styles content</p>,
            }}
          />
        ) : (
          <p>{panel} panel</p>
        )
      }
      inspector={<AskFor item={RADIUS} />}
    />
  );
}

describe("the style guide from the Design panel", () => {
  it("is in the panel's header, pressed while the guide is open", async () => {
    render(editor());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "ask" }));
    });
    const panel = screen.getByRole("region", { name: "Design panel" });
    const button = within(panel).getByRole("button", { name: "Style guide" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("region", { name: "Style guide" })).toBeTruthy();
  });

  it("opens Design on an item's tab, its group unfolded, when it is clicked in the guide", async () => {
    render(editor());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "ask" }));
    });
    expect(
      screen.getByRole("tab", { name: "Spacing" }).getAttribute("aria-selected")
    ).toBe("true");
    // A first visit opens only the first group; the item's is opened too.
    expect(screen.getByText("spacing rows")).toBeTruthy();
    expect(screen.getByText("radius rows")).toBeTruthy();
  });

  it("brings the item's group into view once a search that hid it is put away", async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push((this as HTMLElement).dataset.group ?? "");
    };
    try {
      render(editor());
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "ask" }));
      });
      fireEvent.change(screen.getByRole("searchbox", { name: /^Search/ }), {
        target: { value: "zzz" },
      });
      expect(screen.queryByText("radius rows")).toBeNull();
      scrolled.length = 0;
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "ask" }));
      });
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
      });
      expect(screen.getByText("radius rows")).toBeTruthy();
      expect(scrolled).toContain("radius");
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
