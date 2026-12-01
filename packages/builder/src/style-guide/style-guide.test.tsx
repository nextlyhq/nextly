// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PreferenceStore } from "../shell-state";
import { BuilderShell } from "../shell/builder-shell";

import { StyleGuideButton } from "./style-guide-button";
import {
  useStyleGuide,
  useStyleGuideAnswer,
  type StyleGuideItem,
} from "./style-guide-state";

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

/** A Design part listing one row, which opens its editor when asked. */
function DesignRow({ item }: { readonly item: StyleGuideItem }) {
  const [open, setOpen] = React.useState(false);
  useStyleGuideAnswer(
    asked => JSON.stringify(asked) === JSON.stringify(item),
    () => setOpen(true)
  );
  return <p>{open ? "editor open" : "editor closed"}</p>;
}

/** Asks for an item, as a click on it in the guide does. */
function AskFor({ item }: { readonly item: StyleGuideItem }) {
  const { openItem } = useStyleGuide();
  return (
    <button type="button" onClick={() => openItem(item)}>
      ask
    </button>
  );
}

const COLOUR: StyleGuideItem = {
  kind: "variable",
  identity: "color.primary",
  tab: "colours",
  fold: "colour-group:Brand",
};

function shell(): React.JSX.Element {
  return (
    <BuilderShell
      store={memoryStore()}
      renderPanel={(panel, view) => (
        <div>
          <p>{`${panel} panel on ${view.current ?? "its default"}`}</p>
          {panel === "design" ? <DesignRow item={COLOUR} /> : null}
        </div>
      )}
      inspector={
        <>
          <StyleGuideButton />
          <AskFor item={COLOUR} />
        </>
      }
    >
      <div data-testid="page">the page</div>
    </BuilderShell>
  );
}

describe("the style guide in the editor", () => {
  it("takes the canvas's place while open, keeping the page drawn underneath, hidden and out of reach", () => {
    render(shell());
    const page = screen.getByTestId("page");
    const button = screen.getByRole("button", { name: "Style guide" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(screen.getByRole("region", { name: "Style guide" })).toBeTruthy();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    // The same element, never drawn again: what the host holds in it stays.
    expect(document.querySelector("[data-testid=page]")).toBe(page);
    const behind = page.closest("[data-style-guide-behind]");
    expect(behind?.hasAttribute("inert")).toBe(true);
    expect((behind as HTMLElement | null)?.style.visibility).toBe("hidden");
  });

  it("closes on Escape, brings the page back as it was and gives focus back to what opened it", () => {
    render(shell());
    const page = screen.getByTestId("page");
    const button = screen.getByRole("button", { name: "Style guide" });
    button.focus();
    fireEvent.click(button);
    const guide = screen.getByRole("region", { name: "Style guide" });
    fireEvent.keyDown(guide, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Style guide" })).toBeNull();
    expect(screen.getByTestId("page")).toBe(page);
    expect(page.closest("[data-style-guide-behind]")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("opens Design on the item's tab, and the part listing the item opens its editor", async () => {
    render(shell());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "ask" }));
    });
    expect(screen.getByText("design panel on colours")).toBeTruthy();
    expect(screen.getByText("editor open")).toBeTruthy();
  });

  it("answers a request once: Design drawn again later opens nothing", async () => {
    let answers = 0;
    function Counting() {
      useStyleGuideAnswer(
        () => true,
        () => {
          answers += 1;
        }
      );
      return null;
    }
    function Host({ shown }: { readonly shown: boolean }) {
      return (
        <BuilderShell
          store={memoryStore()}
          inspector={
            <>
              <AskFor item={COLOUR} />
              {shown ? <Counting /> : null}
            </>
          }
        />
      );
    }
    const { rerender } = render(<Host shown />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "ask" }));
    });
    rerender(<Host shown={false} />);
    rerender(<Host shown />);
    expect(answers).toBe(1);
  });
});
