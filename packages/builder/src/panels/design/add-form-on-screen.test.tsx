// @vitest-environment jsdom

/**
 * "Add …" makes exactly what its form shows, or nothing: a field emptied, or
 * left holding a value that was refused, never adds the value held before it,
 * whatever else in the form is changed after.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { fill, openAddForm, press } from "./add-form.fixture";
import { RecentColoursStore } from "./recent-colours";
import { TokensPanel } from "./tokens-panel";

afterEach(cleanup);

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

const SITE: SiteTokenSet = {
  tokens: [
    { name: "color.brand", kind: "color", values: { light: "#1d2b6b" } },
    { name: "font-size.body", kind: "dimension", values: { light: "16px" } },
    { name: "line-height.body", kind: "number", values: { light: "1.5" } },
    { name: "radius.md", kind: "dimension", values: { light: "8px" } },
    {
      name: "shadow.soft",
      kind: "shadow",
      values: { light: "0 1px 2px rgb(0 0 0 / 0.1)" },
    },
  ],
};

/** Every set the panel wrote, in order. */
let writes: SiteTokenSet[] = [];
beforeEach(() => {
  writes = [];
});

function Host({ recent = null }: { recent?: string | null }) {
  const [set, setSet] = React.useState(SITE);
  const latest = React.useRef(set);
  const store = React.useMemo(
    () => ({ read: () => recent, write: () => undefined }),
    [recent]
  );
  return (
    <RecentColoursStore.Provider value={store}>
      <TokensPanel
        tokens={set}
        currentTokens={() => latest.current}
        onChange={next => {
          latest.current = next;
          setSet(next);
          writes.push(next);
        }}
      />
    </RecentColoursStore.Provider>
  );
}

const button = (name: string): HTMLElement =>
  screen.getByRole("button", { name });
const field = (form: HTMLElement, name: string): HTMLInputElement =>
  within(form).getByRole("textbox", { name });

/** The values of what the panel added, in order. */
const addedValues = (): (string | undefined)[] =>
  (writes.at(-1)?.tokens ?? [])
    .slice(SITE.tokens.length)
    .map(token => token.values.light);

/** The form is still open with nothing added. */
function nothingAdded(title: string): void {
  expect(writes).toEqual([]);
  expect(screen.queryByRole("dialog", { name: title })).not.toBeNull();
}

describe("a size emptied after it held one", () => {
  const open = async (): Promise<HTMLElement> => {
    render(<Host />);
    const form = await openAddForm(button("Add radius"), "New radius");
    fill(form, "Value", "12");
    return form;
  };

  it("stays empty and is not added, which the form says", async () => {
    const form = await open();
    fill(form, "Value", "");
    expect(field(form, "Value").value).toBe("");
    await press(form, "Add radius");
    expect(within(form).getByText("Type a value first.")).toBeDefined();
    nothingAdded("New radius");
    fill(form, "Value", "20");
    await press(form, "Add radius");
    expect(addedValues()).toEqual(["20px"]);
  });

  it("is not added while the field is still being typed in, pressed or by Enter", async () => {
    const form = await open();
    const value = field(form, "Value");
    act(() => value.focus());
    fireEvent.change(value, { target: { value: "" } });
    await press(form, "Add radius");
    nothingAdded("New radius");
    act(() => value.focus());
    fireEvent.keyDown(value, { key: "Enter" });
    nothingAdded("New radius");
  });

  it("marks the field that is empty, not the one beside it", async () => {
    render(<Host />);
    const form = await openAddForm(button("Add type size"), "New type size");
    fill(form, "Size", "20");
    fill(form, "Line height", "1.4");
    fill(form, "Size", "");
    await press(form, "Add type size");
    nothingAdded("New type size");
    expect(field(form, "Size").getAttribute("aria-invalid")).toBe("true");
    expect(field(form, "Line height").getAttribute("aria-invalid")).toBeNull();
  });
});

describe("a fluid size", () => {
  it.each(["abc", "", "0"])(
    "is not added with %j for one of its sizes, and says what to type",
    async typed => {
      render(<Host />);
      const form = await openAddForm(button("Add radius"), "New radius");
      fill(form, "Value", "8");
      fireEvent.click(within(form).getByRole("radio", { name: "Fluid" }));
      fill(form, "On large screens", typed);
      const large = field(form, "On large screens");
      expect(large.getAttribute("aria-invalid")).toBe("true");
      expect(
        document.getElementById(large.getAttribute("aria-describedby") ?? "")
          ?.textContent
      ).toBe("Type two sizes in px.");
      await press(form, "Add radius");
      nothingAdded("New radius");
      fill(form, "On large screens", "12");
      expect(large.getAttribute("aria-invalid")).toBeNull();
      await press(form, "Add radius");
      expect(addedValues()).toEqual([expect.stringMatching(/^clamp\(/)]);
    }
  );
});

describe("a shadow", () => {
  const open = async (): Promise<HTMLElement> => {
    render(<Host />);
    return openAddForm(button("Add shadow"), "New shadow");
  };
  const openCss = async (): Promise<HTMLElement> => {
    const form = await open();
    await press(form, "Edit as CSS");
    return form;
  };
  const MARKED = "Correct the marked value first.";

  it("is not added with a size it refused, and says why", async () => {
    const form = await open();
    fill(form, "Blur", "-4");
    await press(form, "Add shadow");
    expect(within(form).getByRole("alert").textContent).toMatch(/^This shadow/);
    nothingAdded("New shadow");
    fill(form, "Blur", "10");
    expect(within(form).queryByRole("alert")).toBeNull();
    await press(form, "Add shadow");
    expect(addedValues()).toEqual([expect.stringMatching(/\b10px\b/)]);
  });

  it("is not added with a refused size still shown after another is changed", async () => {
    const form = await open();
    fill(form, "Blur", "-4");
    fill(form, "Down", "6");
    expect(field(form, "Blur").value).toContain("-4");
    await press(form, "Add shadow");
    expect(within(form).getByText(MARKED)).toBeDefined();
    expect(field(form, "Blur").getAttribute("aria-invalid")).toBe("true");
    nothingAdded("New shadow");
    // Put back as it was, the field shows what it holds again.
    fill(form, "Blur", "12");
    expect(within(form).queryByText(MARKED)).toBeNull();
    await press(form, "Add shadow");
    expect(addedValues()).toEqual([expect.stringMatching(/^0 6px 12px/)]);
  });

  it("is not added with a size emptied", async () => {
    const form = await open();
    fill(form, "Blur", "");
    await press(form, "Add shadow");
    expect(within(form).getByText("Type a value first.")).toBeDefined();
    nothingAdded("New shadow");
  });

  it("is added as its CSS is typed, on Enter", async () => {
    const form = await openCss();
    const css = field(form, "Value as CSS");
    act(() => css.focus());
    fireEvent.change(css, { target: { value: "0 2px 3px #ff0000" } });
    fireEvent.keyDown(css, { key: "Enter", shiftKey: true });
    expect(writes).toEqual([]);
    fireEvent.keyDown(css, { key: "Enter" });
    expect(addedValues()).toEqual(["0 2px 3px #ff0000"]);
  });

  it.each(["banana", ""])("is not added with %j as its CSS", async typed => {
    const form = await openCss();
    fill(form, "Value as CSS", typed);
    await press(form, "Add shadow");
    nothingAdded("New shadow");
  });
});

describe("a color", () => {
  it("emptied, then picked again from Recent colours, is added as shown", async () => {
    render(<Host />);
    const first = await openAddForm(button("Add color"), "Add a color");
    const held = field(first, "Color").value;
    cleanup();
    render(<Host recent={JSON.stringify([held])} />);
    const form = await openAddForm(button("Add color"), "Add a color");
    fill(form, "Color", "");
    fireEvent.click(
      within(form).getByRole("button", { name: "Pick the color" })
    );
    fireEvent.click(await within(form).findByRole("button", { name: held }));
    expect(field(form, "Color").value).toBe(held);
    await press(form, "Add color");
    await waitFor(() => expect(addedValues()).toEqual([held]));
  });
});
