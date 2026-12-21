// @vitest-environment jsdom

/**
 * A hidden field's settings in the Form Builder: where its value comes from
 * (a fixed value, or filled from the page the form is sent from) and the
 * value itself, which is the fallback once the page fills it. Run against
 * the real view, so each setting is read from the SAVED fields.
 *
 * @module admin/components/builder/__tests__/hidden-value-settings.test
 */
import { TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { AnyFormField } from "../../../../types";
import { FormBuilderView } from "../../../FormBuilderView";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// A desktop window, where the editor docks the field's settings beside the
// list, as these tests read them. Where the settings open at each width is
// pinned in field-inspector.test.tsx.
beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: query.includes("min-width"),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList
  );
});

/** The builder over a form with these fields, recording each save. */
function view(fields: AnyFormField[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
    )
  );
  const save = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <FormBuilderView
          entryId="form-1"
          initialData={{ name: "Quote", slug: "quote", fields }}
          onSave={save}
        />
      </TooltipProvider>
    </QueryClientProvider>
  );
  return {
    user: userEvent.setup(),
    saved: () => (save.mock.lastCall?.[0] as { fields: AnyFormField[] }).fields,
  };
}

/** Opens a field's settings by its card's header. */
async function open(user: ReturnType<typeof userEvent.setup>, label: string) {
  const toggle = (
    await screen.findAllByRole("button", {
      name: new RegExp(label),
    })
  ).find(
    button =>
      button.hasAttribute("aria-expanded") &&
      !button.hasAttribute("aria-haspopup")
  );
  if (!toggle) throw new Error(`no card for ${label}`);
  await user.click(toggle);
}

async function save(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Save" }));
}

const CAMPAIGN: AnyFormField = {
  type: "hidden",
  name: "campaign",
  label: "Campaign",
  defaultValue: "none",
};

/** Picks `option` in the "Value from" dropdown. */
async function valueFrom(
  user: ReturnType<typeof userEvent.setup>,
  option: string
) {
  await user.click(screen.getByRole("combobox", { name: "Value from" }));
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("a hidden field's value", () => {
  it("is a fixed value until chosen otherwise", async () => {
    const { user, saved } = view([CAMPAIGN]);
    await open(user, "Campaign");
    expect(
      screen.getByRole("combobox", { name: "Value from" })
    ).toHaveTextContent("Fixed value");
    expect(screen.getByRole("textbox", { name: "Value" })).toHaveValue("none");
    expect(
      screen.queryByRole("textbox", { name: "Parameter name" })
    ).toBeNull();

    const value = screen.getByRole("textbox", { name: "Value" });
    await user.clear(value);
    await user.type(value, "website");
    await save(user);
    expect(saved()[0]).toStrictEqual({ ...CAMPAIGN, defaultValue: "website" });
  });

  it("is filled from a parameter of the page's address, its value the fallback", async () => {
    const { user, saved } = view([CAMPAIGN]);
    await open(user, "Campaign");
    await valueFrom(user, "Address parameter");
    await user.type(
      screen.getByRole("textbox", { name: "Parameter name" }),
      "utm_campaign"
    );
    expect(screen.getByRole("textbox", { name: "Fallback value" })).toHaveValue(
      "none"
    );

    await save(user);
    expect(saved()[0]).toStrictEqual({
      ...CAMPAIGN,
      prefill: { source: "query", param: "utm_campaign" },
    });
  });

  it("is filled from the page's path, and back to a fixed value drops it", async () => {
    const { user, saved } = view([CAMPAIGN]);
    await open(user, "Campaign");
    await valueFrom(user, "Page path");
    await save(user);
    expect(saved()[0]).toStrictEqual({
      ...CAMPAIGN,
      prefill: { source: "path" },
    });

    await valueFrom(user, "Fixed value");
    await save(user);
    expect(saved()[0]).toStrictEqual(CAMPAIGN);
  });

  it("keeps the parameter typed while another source is chosen, and marks a name it can't read", async () => {
    const { user, saved } = view([CAMPAIGN]);
    await open(user, "Campaign");
    await valueFrom(user, "Address parameter");
    const name = screen.getByRole("textbox", { name: "Parameter name" });
    await user.type(name, "utm source");
    expect(name).toHaveAttribute("aria-invalid", "true");
    await user.clear(name);
    await user.type(name, "utm_source");
    expect(name).not.toHaveAttribute("aria-invalid");

    await valueFrom(user, "Page title");
    await valueFrom(user, "Address parameter");
    expect(screen.getByRole("textbox", { name: "Parameter name" })).toHaveValue(
      "utm_source"
    );
    await save(user);
    expect(saved()[0]).toStrictEqual({
      ...CAMPAIGN,
      prefill: { source: "query", param: "utm_source" },
    });
  });

  it("reads a stored prefill back into its settings", async () => {
    const { user } = view([
      {
        ...CAMPAIGN,
        prefill: { source: "query", param: "gclid" },
      } as AnyFormField,
    ]);
    await open(user, "Campaign");
    expect(
      screen.getByRole("combobox", { name: "Value from" })
    ).toHaveTextContent("Address parameter");
    expect(screen.getByRole("textbox", { name: "Parameter name" })).toHaveValue(
      "gclid"
    );
  });
});
