// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useShortcuts } from "@nextlyhq/ui";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PreferenceStore } from "../shell-state";
import { BuilderShell, useShellIsActive } from "../shell/builder-shell";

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

  it("holds the keys that act on the selected block while the page is hidden, and gives them back on close", () => {
    const deleted = vi.fn();
    function BlockKeys() {
      useShortcuts(
        [{ keys: "Delete", description: "Delete block", run: deleted }],
        { name: "test-block-keys" }
      );
      return null;
    }
    render(
      <BuilderShell
        store={memoryStore()}
        inspector={
          <>
            <BlockKeys />
            <StyleGuideButton />
          </>
        }
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Style guide" }));
    fireEvent.keyDown(document.body, { key: "Delete" });
    expect(deleted).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Style guide" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "Delete" });
    expect(deleted).toHaveBeenCalledTimes(1);
  });

  it("holds Enter, which would open the hidden block's text, and leaves a button's Enter to the button", () => {
    const edited = vi.fn();
    function EditKey() {
      useShortcuts(
        [
          {
            keys: "Enter",
            description: "Edit the selected block's text",
            whenTyping: false,
            run: edited,
          },
        ],
        { name: "test-edit-key" }
      );
      return null;
    }
    render(
      <BuilderShell
        store={memoryStore()}
        inspector={
          <>
            <EditKey />
            <StyleGuideButton />
          </>
        }
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Style guide" }));
    const heading = screen.getByRole("heading", { name: "Style guide" });
    const notPrevented = fireEvent.keyDown(heading, { key: "Enter" });
    expect(edited).not.toHaveBeenCalled();
    // Not prevented: a focused button still acts on its own Enter.
    expect(notPrevented).toBe(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(edited).toHaveBeenCalledTimes(1);
  });

  it("leaves Escape to an editor open over it, and not to one that is closed", () => {
    render(shell());
    fireEvent.click(screen.getByRole("button", { name: "Style guide" }));
    const editor = document.createElement("div");
    editor.setAttribute("role", "dialog");
    editor.setAttribute("data-state", "open");
    document.body.append(editor);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByRole("region", { name: "Style guide" })).toBeTruthy();
    editor.setAttribute("data-state", "closed");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Style guide" })).toBeNull();
    editor.remove();
  });

  it("lets go of an item asked for and never opened when it closes", async () => {
    let answers = 0;
    function Late() {
      useStyleGuideAnswer(
        () => true,
        () => {
          answers += 1;
        }
      );
      return null;
    }
    function Host({ late }: { readonly late: boolean }) {
      return (
        <BuilderShell
          store={memoryStore()}
          inspector={
            <>
              <StyleGuideButton />
              <AskFor item={COLOUR} />
              {late ? <Late /> : null}
            </>
          }
        />
      );
    }
    const { rerender } = render(<Host late={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Style guide" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "ask" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Style guide" }));
    rerender(<Host late />);
    expect(answers).toBe(0);
  });

  it("stands the hidden page's own listeners down while it is open, its clipboard among them", () => {
    function PageListener() {
      return (
        <p>{useShellIsActive() ? "page listening" : "page standing down"}</p>
      );
    }
    render(
      <BuilderShell store={memoryStore()} inspector={<StyleGuideButton />}>
        <PageListener />
      </BuilderShell>
    );
    expect(screen.getByText("page listening")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Style guide" }));
    expect(screen.getByText("page standing down")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Style guide" }));
    expect(screen.getByText("page listening")).toBeTruthy();
  });
});
