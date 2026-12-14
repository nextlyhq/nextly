// @vitest-environment jsdom
/**
 * A header & footer's admin form, as an author meets it: a "Header" picker
 * and a "Footer" picker, with no "Areas" list of rows. Each choice writes the
 * stored `areas` rows, in the shape they are stored in, so the API, the
 * transfer and every reader see what they saw before.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render as renderPlain,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm, type FieldValues } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SetAreaChoicesResponse } from "../set-area-choices-contract";

let areaChoices: Record<string, SetAreaChoicesResponse>;
/** What the server finds for an area and a search, by "area:search". */
let found: Record<string, SetAreaChoicesResponse> = {};
/** Every search the pickers asked the server for. */
const searched: string[] = [];

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: (read: { path: string; enabled?: boolean }) => {
    if (read.enabled === false) {
      return { data: undefined, error: null, refetch: vi.fn() };
    }
    const query = new URLSearchParams(read.path.split("?")[1]);
    const area = query.get("area") ?? "";
    const search = query.get("q");
    if (search !== null) searched.push(search);
    return {
      data:
        search === null
          ? areaChoices[area]
          : (found[`${area}:${search}`] ?? {
              items: [],
              meta: { area, more: false, definitions: {} },
            }),
      error: null,
      refetch: vi.fn(),
    };
  },
  useDocumentLocale: () => null,
}));

vi.mock("./header-footer-pictures", () => ({
  useSetPictures: () => (picture: readonly { componentId: string }[]) => (
    <span data-testid="picture">
      {picture.map(region => region.componentId).join("+")}
    </span>
  ),
}));

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as never;

const { LayoutAreasField } = await import("./layout-areas-field");

afterEach(cleanup);

/** The form's values, as the last render saw them. */
let values: FieldValues = {};

/** Sets an error on the form, as a refused save does. */
let setError: (path: string, message: string) => void = () => {};

function Form({
  initial,
  readOnly,
}: {
  initial: FieldValues;
  readOnly?: boolean;
}) {
  const form = useForm({ defaultValues: initial });
  values = form.watch();
  setError = (path, message) => form.setError(path, { message });
  return (
    <LayoutAreasField
      name="areas"
      control={form.control}
      {...(readOnly === undefined ? {} : { readOnly })}
    />
  );
}

function render(initial: FieldValues, readOnly?: boolean) {
  return renderPlain(
    <QueryClientProvider client={new QueryClient()}>
      <Form
        initial={initial}
        {...(readOnly === undefined ? {} : { readOnly })}
      />
    </QueryClientProvider>
  );
}

const STORED = {
  areas: [
    { id: "r1", area: "header", component: "ridgeline" },
    { id: "r2", area: "footer", component: "base" },
  ],
};

beforeEach(() => {
  areaChoices = {
    header: {
      items: [
        { id: "ridgeline", title: "Ridgeline header", marked: true },
        { id: "banner", title: "Banner", marked: false },
      ],
      meta: { area: "header", more: false, definitions: {} },
    },
    footer: {
      items: [{ id: "base", title: "Base footer", marked: true }],
      meta: { area: "footer", more: false, definitions: {} },
    },
  };
});

describe("a header & footer's admin form", () => {
  it("shows a Header picker and a Footer picker with what each holds, and no Areas list", () => {
    render(STORED);
    expect(screen.getByLabelText("Header").textContent).toContain(
      "Ridgeline header"
    );
    expect(screen.getByLabelText("Footer").textContent).toContain(
      "Base footer"
    );
    expect(document.body.textContent).not.toMatch(/\bareas?\b/i);
    expect(screen.queryByRole("button", { name: /add/i })).toBeNull();
  });

  it("writes a choice into the stored rows, keeping the other row as stored", async () => {
    render(STORED);
    await userEvent.click(screen.getByLabelText("Header"));
    await userEvent.click(screen.getByRole("option", { name: /Banner/ }));
    expect(values.areas).toEqual([
      { id: "r1", area: "header", component: "banner" },
      { id: "r2", area: "footer", component: "base" },
    ]);
  });

  it("takes the row out when None is chosen, and adds one for an empty part", async () => {
    render({ areas: [{ id: "r1", area: "header", component: "ridgeline" }] });
    expect(screen.getByLabelText("Footer").textContent).toContain("None");
    await userEvent.click(screen.getByLabelText("Footer"));
    await userEvent.click(
      within(screen.getByRole("listbox")).getByRole("option", {
        name: /Base footer/,
      })
    );
    expect(values.areas).toEqual([
      { id: "r1", area: "header", component: "ridgeline" },
      { area: "footer", component: "base" },
    ]);
    await userEvent.click(screen.getByLabelText("Header"));
    await userEvent.click(screen.getByRole("option", { name: /None/ }));
    expect(values.areas).toEqual([{ area: "footer", component: "base" }]);
  });

  it("says a refusal of a row's component under that part's picker", async () => {
    render(STORED);
    // The server names the row the refused component is in, by its index.
    act(() =>
      setError(
        "areas[1].component",
        "The footer names a component that doesn't exist. Choose another component for the footer."
      )
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "The footer names a component that doesn't exist. Choose another component for the footer."
    );
    // Under the Footer picker, not the Header's.
    expect(alert.id).toBe(
      screen.getByLabelText("Footer").getAttribute("aria-describedby")
    );
  });

  it("says a refusal of a row's part under that part's picker too", async () => {
    render(STORED);
    act(() => setError("areas[0].area", "The header is chosen twice"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The header is chosen twice");
    expect(alert.id).toBe(
      screen.getByLabelText("Header").getAttribute("aria-describedby")
    );
  });

  it("searches the server for a component past the first ones listed, and chooses it", async () => {
    // A site with more components than one answer lists: the one wanted is
    // not among them, and is found by its name on the server.
    areaChoices.header = {
      items: [{ id: "ridgeline", title: "Ridgeline header", marked: true }],
      meta: { area: "header", more: true, definitions: {} },
    };
    found = {
      "header:Zeta": {
        items: [{ id: "zeta", title: "Zeta header", marked: true }],
        meta: { area: "header", more: false, definitions: {} },
      },
    };
    render(STORED);
    await userEvent.click(screen.getByLabelText("Header"));
    await userEvent.type(
      screen.getByPlaceholderText("Search headers and components"),
      "Zeta"
    );
    await userEvent.click(
      await screen.findByRole("option", { name: /Zeta header/ })
    );
    expect(searched).toContain("Zeta");
    expect(values.areas).toEqual([
      { id: "r1", area: "header", component: "zeta" },
      { id: "r2", area: "footer", component: "base" },
    ]);
  });

  it("offers no change on a form being read", () => {
    render(STORED, true);
    expect(screen.getByLabelText("Header")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Footer")).toHaveProperty("disabled", true);
  });
});
