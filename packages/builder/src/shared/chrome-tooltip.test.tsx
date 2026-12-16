// @vitest-environment jsdom

/**
 * The editor chrome's tooltip: it closes as the pointer moves onto the canvas
 * frame, stays for keyboard focus, opens below its control, and is the one
 * tooltip the builder's chrome draws.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { moduleSpecifierRefs } from "@nextlyhq/module-specifiers";
import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  Checkbox,
  RadioGroup,
  RadioGroupItem,
  Switch,
  TooltipProvider,
} from "@nextlyhq/ui";
import type { Node as AstNode } from "oxc-parser";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChromeTooltip } from "./chrome-tooltip";
import { TEST_MODULE, collectModules, modulePath } from "../source-modules";

afterEach(cleanup);

function renderTip(): HTMLElement {
  render(
    <TooltipProvider delayDuration={300}>
      <ChromeTooltip content="Reset">
        <button type="button">reset</button>
      </ChromeTooltip>
    </TooltipProvider>
  );
  return screen.getByRole("button", { name: "reset" });
}

/** A frame the pointer can move into, as the canvas is. */
function enterFrame(): void {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  fireEvent.pointerOver(frame);
  frame.remove();
}

describe("ChromeTooltip", () => {
  it("closes a pointer-opened tooltip when the pointer moves into a frame", () => {
    vi.useFakeTimers();
    try {
      const button = renderTip();
      fireEvent.pointerMove(button, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByRole("tooltip").textContent).toBe("Reset");

      enterFrame();

      expect(screen.queryByRole("tooltip")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes when the pointer enters a frame inside the document its control is in", () => {
    // The shell can itself be drawn in a frame: the canvas frame's events then
    // reach that inner document, never the outer one.
    const host = document.createElement("iframe");
    document.body.append(host);
    const inner = host.contentDocument;
    if (inner === null) throw new Error("the host frame has no document");
    const container = inner.createElement("div");
    inner.body.append(container);
    vi.useFakeTimers();
    try {
      render(
        <TooltipProvider delayDuration={300}>
          <ChromeTooltip content="Reset">
            <button type="button">reset</button>
          </ChromeTooltip>
        </TooltipProvider>,
        { container }
      );
      const button = inner.querySelector("button");
      if (button === null) throw new Error("no trigger rendered");
      fireEvent.pointerMove(button, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByRole("tooltip")).not.toBeNull();

      const canvas = inner.createElement("iframe");
      inner.body.append(canvas);
      fireEvent.pointerOver(canvas);

      expect(screen.queryByRole("tooltip")).toBeNull();
    } finally {
      vi.useRealTimers();
      host.remove();
    }
  });

  it("keeps a keyboard-focused control's tooltip when the pointer moves into a frame", async () => {
    const button = renderTip();
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => button.focus());
    expect(button.matches(":focus-visible")).toBe(true);
    await screen.findByRole("tooltip");

    enterFrame();

    expect(screen.getByRole("tooltip")).toBeTruthy();
  });

  it("does not open on the focus its control's own popup hands back, until the pointer moves on it or a later focus", async () => {
    // The control keeps its tooltip closed while its popup is open, as a
    // Design row does while its editor is, and the popup closing hands
    // focus back to it.
    function Held({ popup }: { popup: boolean }): React.JSX.Element {
      return (
        <TooltipProvider delayDuration={0}>
          <ChromeTooltip content="Brand" popupOpen={popup}>
            <button type="button">brand</button>
          </ChromeTooltip>
        </TooltipProvider>
      );
    }
    const wait = (ms: number) =>
      act(async () => {
        await new Promise(resolve => window.setTimeout(resolve, ms));
      });
    const { rerender } = render(<Held popup />);
    const button = screen.getByRole("button", { name: "brand" });
    rerender(<Held popup={false} />);
    await act(async () => {
      button.focus();
    });
    await wait(50);
    expect(screen.queryByRole("tooltip")).toBeNull();
    // The pointer moving on it brings the tooltip back.
    fireEvent.pointerMove(button, { pointerType: "mouse" });
    expect((await screen.findByRole("tooltip")).textContent).toBe("Brand");

    // Focus already on it as the popup closes: closed, and held.
    rerender(<Held popup />);
    rerender(<Held popup={false} />);
    await wait(50);
    expect(screen.queryByRole("tooltip")).toBeNull();
    // A later focus, as Tab away and back is, opens it again.
    await wait(450);
    await act(async () => {
      button.blur();
      button.focus();
    });
    await wait(50);
    expect(screen.queryByRole("tooltip")).not.toBeNull();
  });

  it("keeps a disabled tooltip's later focus working: only a popup's close holds it", async () => {
    // A control whose tooltip is offered once there is something to say
    // (a value cut short) opens it on the first focus after.
    function Offered({ cut }: { cut: boolean }): React.JSX.Element {
      return (
        <TooltipProvider delayDuration={0}>
          <ChromeTooltip content="A long value" disabled={!cut}>
            <button type="button">value</button>
          </ChromeTooltip>
        </TooltipProvider>
      );
    }
    const { rerender } = render(<Offered cut={false} />);
    rerender(<Offered cut />);
    const button = screen.getByRole("button", { name: "value" });
    await act(async () => {
      button.focus();
    });
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "A long value"
    );
  });

  it("opens below its control unless told otherwise", async () => {
    // Above, it covered the value of the row before.
    const button = renderTip();
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => button.focus());
    await screen.findByRole("tooltip");
    const content = document.querySelector("[data-side]");
    expect(content?.getAttribute("data-side")).toBe("bottom");
  });
});

describe("a tooltip that opens on a tap", () => {
  function renderTapTip(opensOnTap = true): HTMLElement {
    render(
      <TooltipProvider delayDuration={300}>
        <ChromeTooltip
          content="Separate names with spaces."
          opensOnTap={opensOnTap}
        >
          <input aria-label="CSS classes" />
        </ChromeTooltip>
      </TooltipProvider>
    );
    return screen.getByRole("textbox", { name: "CSS classes" });
  }

  /** A finger on the control: down, the focus it brings, up, and the click. */
  function tap(control: HTMLElement): void {
    fireEvent.pointerDown(control, { pointerType: "touch" });
    act(() => control.focus());
    fireEvent.pointerUp(control, { pointerType: "touch" });
    fireEvent.click(control);
  }

  const tips = (): HTMLElement[] => screen.queryAllByRole("tooltip");

  it("opens once on a tap, though the tap also focuses its control", async () => {
    const control = renderTapTip();
    tap(control);
    await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tips()).toHaveLength(1);
    expect(tips()[0]?.textContent).toBe("Separate names with spaces.");
  });

  it("stays open after the click a tap ends with", async () => {
    const control = renderTapTip();
    tap(control);
    await screen.findByRole("tooltip", {}, { timeout: 2000 });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(tips()).toHaveLength(1);
  });

  it("closes on a second tap", async () => {
    const control = renderTapTip();
    tap(control);
    await screen.findByRole("tooltip", {}, { timeout: 2000 });
    tap(control);
    expect(tips()).toHaveLength(0);
  });

  it("still closes on a mouse click, as every chrome tooltip does", async () => {
    const control = renderTapTip();
    fireEvent.pointerMove(control);
    await screen.findByRole("tooltip", {}, { timeout: 2000 });
    fireEvent.pointerDown(control, { pointerType: "mouse" });
    fireEvent.pointerUp(control, { pointerType: "mouse" });
    fireEvent.click(control);
    expect(tips()).toHaveLength(0);
  });

  it("closes on a tap outside", async () => {
    const control = renderTapTip();
    tap(control);
    await screen.findByRole("tooltip", {}, { timeout: 2000 });
    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    expect(tips()).toHaveLength(0);
  });

  it("stays closed on a tap for a tooltip not asked to open on one", () => {
    // Every other caller keeps hover and keyboard focus alone, as before.
    const control = renderTapTip(false);
    tap(control);
    expect(tips()).toHaveLength(0);
  });

  it("still opens on keyboard focus, as every chrome tooltip does", async () => {
    const control = renderTapTip();
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => control.focus());
    await screen.findByRole("tooltip", {}, { timeout: 2000 });
  });
});

/**
 * Bounded, as every source scan is: it takes every way a module loads
 * `@nextlyhq/ui` from the repository's own specifier reader, and a module that
 * loads it some other way, through a variable holding the specifier or a
 * second package that re-exports the parts, walks past it. It catches the
 * import a new control reaches for without thinking, which is the one that
 * stuck over the canvas.
 */
describe("the builder's chrome tooltips", () => {
  // The package's source folder, one above this test's own.
  const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
  const fromSrc = (file: string): string =>
    modulePath(SRC_DIR, file, relative, sep);
  const PARTS = new Set(["Tooltip", "TooltipTrigger", "TooltipContent"]);

  /** A module-export name's text, an identifier or a string literal. */
  function nameOf(node: AstNode): string {
    if (node.type === "Identifier") return node.name;
    return node.type === "Literal" ? String(node.value) : "";
  }

  /**
   * Every tooltip part a module reaches from `@nextlyhq/ui`. Named imports and
   * named re-exports are read by name. Any other way the module loads it, as
   * the repository's own reader finds them (a namespace import, `export *`,
   * `import()`, `require()`, `import x = require()`, a JSDoc import), reaches
   * the parts by property where no scan can follow, so it counts as reaching
   * them all.
   */
  function partsImported(text: string, file: string): string[] {
    const found: string[] = [];
    let byName = 0;
    walk(parseSource(text, file).program, (node: AstNode) => {
      if (
        (node.type !== "ImportDeclaration" &&
          node.type !== "ExportNamedDeclaration") ||
        node.source?.value !== "@nextlyhq/ui"
      ) {
        return;
      }
      // A type-only declaration draws nothing: `import type` and `export type`
      // reach no tooltip at runtime, and the reader below does not count them.
      const kind =
        node.type === "ImportDeclaration" ? node.importKind : node.exportKind;
      if (kind === "type") return;
      const specifiers = node.specifiers ?? [];
      if (specifiers.some(one => one.type === "ImportNamespaceSpecifier")) {
        return;
      }
      byName += 1;
      for (const specifier of specifiers) {
        const typeOnly =
          (specifier.type === "ImportSpecifier" &&
            specifier.importKind === "type") ||
          (specifier.type === "ExportSpecifier" &&
            specifier.exportKind === "type");
        if (typeOnly) continue;
        const name =
          specifier.type === "ImportSpecifier"
            ? nameOf(specifier.imported)
            : specifier.type === "ExportSpecifier"
              ? nameOf(specifier.local)
              : "";
        if (PARTS.has(name)) found.push(name);
      }
    });
    // Every runtime load the repository's reader finds; type-only references
    // (`typeof import()`, `import type * as`) erase at build and draw nothing.
    const loads = moduleSpecifierRefs(text, file).filter(
      ref => ref.specifier === "@nextlyhq/ui" && !ref.typeOnly
    ).length;
    if (loads > byName) found.push("loaded another way");
    return found;
  }

  const files = collectModules(
    SRC_DIR,
    at => readdirSync(at, { withFileTypes: true }),
    join
  ).filter(file => !TEST_MODULE.test(file));
  const importers = files
    .filter(file => partsImported(readFileSync(file, "utf8"), file).length > 0)
    .map(file => fromSrc(file));

  it("are drawn by ChromeTooltip alone", () => {
    expect(importers).toEqual(["shared/chrome-tooltip.tsx"]);
  });

  it("reads the files it claims to", () => {
    // The positive control: a scan that read nothing would also find no
    // other importer.
    expect(importers).toContain("shared/chrome-tooltip.tsx");
    expect(files.map(file => fromSrc(file))).toEqual(
      expect.arrayContaining([
        "shell/editor-rail.tsx",
        "inspector/style-inspector/icon-choice-field.tsx",
      ])
    );
  });
});

describe("a control under the chrome's tooltip", () => {
  /** The attributes a control draws its state by, and its classes. */
  const drawn = (element: Element) => ({
    state: element.getAttribute("data-state"),
    checked: element.getAttribute("aria-checked"),
    pressed: element.getAttribute("aria-pressed"),
    className: element.getAttribute("class"),
  });

  /** One control's look alone, and under a tooltip, found by role and name. */
  function alongside(control: React.ReactElement, role: string, name: string) {
    // A radio item is drawn in its group, which stays outside the tooltip
    // so the item itself is what the tooltip's trigger hands its props.
    const inGroup = (inner: React.ReactElement) =>
      role === "radio" && control.type === RadioGroupItem ? (
        <RadioGroup value="a" aria-label="Pick">
          {inner}
        </RadioGroup>
      ) : (
        inner
      );
    const bare = render(inGroup(control));
    const alone = drawn(bare.getByRole(role, { name }));
    bare.unmount();
    const tipped = render(
      <TooltipProvider delayDuration={300}>
        {inGroup(
          <ChromeTooltip content="flex-wrap: wrap">{control}</ChromeTooltip>
        )}
      </TooltipProvider>
    );
    const underTip = drawn(tipped.getByRole(role, { name }));
    tipped.unmount();
    return { alone, underTip };
  }

  it.each([
    [
      "a switch that is on",
      <Switch key="s" aria-label="Wrap" checked />,
      "switch",
      "Wrap",
    ],
    [
      "a switch that is off",
      <Switch key="s" aria-label="Wrap" checked={false} />,
      "switch",
      "Wrap",
    ],
    [
      "a checkbox that is ticked",
      <Checkbox key="c" aria-label="Tick" checked />,
      "checkbox",
      "Tick",
    ],
    [
      "a radio that is chosen",
      <RadioGroupItem key="r" value="a" aria-label="First" />,
      "radio",
      "First",
    ],
    [
      "a segmented choice that is chosen",
      <button key="b" type="button" role="radio" aria-checked="true">
        Fit
      </button>,
      "radio",
      "Fit",
    ],
    [
      "a toggle that is pressed",
      <button key="t" type="button" aria-pressed="true">
        Bold
      </button>,
      "button",
      "Bold",
    ],
  ] as const)("keeps the drawn state of %s", (_, control, role, name) => {
    const { alone, underTip } = alongside(control, role, name);
    expect(underTip).toEqual(alone);
  });
});

describe("a control's own ref under the chrome's tooltip", () => {
  it("calls the clean-up its callback ref returns when the control goes", () => {
    const attached: (HTMLElement | null)[] = [];
    const cleanup = vi.fn();
    const { unmount } = render(
      <TooltipProvider delayDuration={300}>
        <ChromeTooltip content="flex-wrap: wrap">
          <button
            type="button"
            ref={element => {
              attached.push(element);
              return cleanup;
            }}
          >
            wrap
          </button>
        </ChromeTooltip>
      </TooltipProvider>
    );
    expect(attached.at(-1)).toBeInstanceOf(HTMLButtonElement);
    unmount();
    expect(cleanup).toHaveBeenCalled();
    // Cleaned up, not called again with nothing in its place.
    expect(attached).not.toContain(null);
  });

  it("still empties an object ref when the control goes", () => {
    const ref = React.createRef<HTMLButtonElement>();
    const { unmount } = render(
      <TooltipProvider delayDuration={300}>
        <ChromeTooltip content="flex-wrap: wrap">
          <button type="button" ref={ref}>
            wrap
          </button>
        </ChromeTooltip>
      </TooltipProvider>
    );
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
    unmount();
    expect(ref.current).toBeNull();
  });
});
