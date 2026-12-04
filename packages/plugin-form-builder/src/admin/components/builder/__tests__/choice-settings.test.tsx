// @vitest-environment jsdom

/**
 * A choice field's own settings in the Form Builder, beside its choices: a
 * dropdown's placeholder and whether it starts empty, and a description line
 * under a radio list's or a several-choice dropdown's options. Run against
 * the real view, so each setting is read from the SAVED fields, through the
 * panel and the mapping between a form field and the panel's.
 *
 * @module admin/components/builder/__tests__/choice-settings.test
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

const LOCATION: AnyFormField = {
  type: "select",
  name: "location",
  label: "Location",
  options: [
    { label: "North", value: "north" },
    { label: "South", value: "south" },
  ],
};

const PLAN: AnyFormField = {
  type: "radio",
  name: "plan",
  label: "Plan",
  options: [
    { label: "Pay by the hour", value: "hourly" },
    {
      label: "Fixed price",
      value: "fixed",
      description: "One price for the whole job",
    },
  ],
} as AnyFormField;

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

describe("a dropdown's placeholder and empty first choice", () => {
  it("saves the placeholder typed under its choices", async () => {
    const { user, saved } = view([LOCATION]);
    await open(user, "Location");
    const placeholder = screen.getByRole("textbox", { name: "Placeholder" });
    expect(placeholder).toHaveAttribute("placeholder", "Choose…");
    expect(
      screen.getByText(
        "Shown until a choice is made. Not sent with the answer."
      )
    ).toBeInTheDocument();
    await user.type(placeholder, "Select a location");

    await save(user);
    expect(saved()[0]).toStrictEqual({
      ...LOCATION,
      placeholder: "Select a location",
    });
  });

  it("starts empty until switched off, which turns the placeholder off with it", async () => {
    const { user, saved } = view([
      { ...LOCATION, placeholder: "Select a location" } as AnyFormField,
    ]);
    await open(user, "Location");
    const startEmpty = screen.getByRole("switch", { name: "Start empty" });
    expect(startEmpty).toBeChecked();
    expect(
      screen.getByText(
        "Visitors must pick. Off: it opens on the default choice, or the first one."
      )
    ).toBeInTheDocument();
    await user.click(startEmpty);
    expect(screen.getByRole("textbox", { name: "Placeholder" })).toBeDisabled();

    await save(user);
    expect(saved()[0]).toMatchObject({
      placeholder: "Select a location",
      startEmpty: false,
    });

    // On again: absent, as a dropdown saved before the setting is.
    await user.click(screen.getByRole("switch", { name: "Start empty" }));
    expect(screen.getByRole("textbox", { name: "Placeholder" })).toBeEnabled();
    await save(user);
    expect(saved()[0]).not.toHaveProperty("startEmpty");
  });

  it("offers no description on a one-choice dropdown's options", async () => {
    const { user } = view([LOCATION]);
    await open(user, "Location");
    // Must-be-found: its options are drawn.
    expect(screen.getByDisplayValue("North")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Add description/ })
    ).not.toBeInTheDocument();
  });

  it("offers descriptions and no placeholder once it takes several choices", async () => {
    const { user } = view([LOCATION]);
    await open(user, "Location");
    await user.click(
      screen.getByRole("checkbox", { name: "Allow several choices" })
    );
    expect(
      screen.getByRole("button", { name: "Add description to North" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Placeholder" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("switch", { name: "Start empty" })
    ).not.toBeInTheDocument();
  });
});

describe("a radio list's option descriptions", () => {
  it("adds a description under an option, and saves it with the option", async () => {
    const { user, saved } = view([PLAN]);
    await open(user, "Plan");
    expect(
      screen.queryByRole("textbox", { name: "Placeholder" })
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: "Add description to Pay by the hour",
      })
    );
    await user.type(
      screen.getByRole("textbox", {
        name: "Description of Pay by the hour",
      }),
      "Billed in 15-minute steps"
    );

    await save(user);
    expect(saved()[0]).toStrictEqual({
      ...PLAN,
      options: [
        {
          label: "Pay by the hour",
          value: "hourly",
          description: "Billed in 15-minute steps",
        },
        {
          label: "Fixed price",
          value: "fixed",
          description: "One price for the whole job",
        },
      ],
    });
  });

  it("removes a description, leaving the option as it was", async () => {
    const { user, saved } = view([PLAN]);
    await open(user, "Plan");
    await user.click(
      screen.getByRole("button", {
        name: "Remove the description of Fixed price",
      })
    );

    await save(user);
    expect((saved()[0] as { options: unknown[] }).options[1]).toStrictEqual({
      label: "Fixed price",
      value: "fixed",
    });
  });

  it("keeps a stored description through an edit of something else", async () => {
    const { user, saved } = view([PLAN]);
    await open(user, "Plan");
    const label = screen.getByRole("textbox", { name: "Label" });
    await user.clear(label);
    await user.type(label, "Pricing");

    await save(user);
    expect(saved()[0]).toStrictEqual({ ...PLAN, label: "Pricing" });
  });
});

describe("a choice field's pictures, Other choice and layout", () => {
  it("draws its choices with images, set under each choice, three to a row", async () => {
    const { user, saved } = view([PLAN]);
    await open(user, "Plan");
    const pictures = screen.getByRole("radiogroup", { name: "Pictures" });
    expect(
      screen.getByRole("radio", { name: "None" }).getAttribute("aria-checked")
    ).toBe("true");
    expect(
      screen.queryByRole("button", { name: "Add image to Pay by the hour" })
    ).not.toBeInTheDocument();
    await user.click(within(pictures).getByRole("radio", { name: "Images" }));
    // Each choice offers its image where it is edited.
    expect(
      screen.getByRole("button", { name: "Add image to Pay by the hour" })
    ).toBeInTheDocument();

    await save(user);
    // Images suggest three to a row, until the author lays them out otherwise.
    expect(saved()[0]).toStrictEqual({
      ...PLAN,
      choicePictures: "images",
      choiceLayout: "3-columns",
    });
  });

  it("keeps a choice's image with it when the list is edited", async () => {
    const pictured = {
      ...PLAN,
      choicePictures: "images",
      options: [
        { label: "Pay by the hour", value: "hourly", image: "m1" },
        { label: "Fixed price", value: "fixed" },
      ],
    } as AnyFormField;
    const { user, saved } = view([pictured]);
    await open(user, "Plan");
    await user.type(screen.getByDisplayValue("Fixed price"), "!");
    await save(user);
    expect((saved()[0] as { options: unknown[] }).options[0]).toStrictEqual({
      label: "Pay by the hour",
      value: "hourly",
      image: "m1",
    });
  });

  it("adds an Other choice with its own words, and takes it away", async () => {
    const { user, saved } = view([PLAN]);
    await open(user, "Plan");
    await user.click(
      screen.getByRole("button", { name: "Add “Other” choice" })
    );
    const label = screen.getByRole("textbox", { name: "Other choice's words" });
    expect(label).toHaveAttribute("placeholder", "Other");
    expect(
      screen.getByRole("textbox", { name: "Other box's example text" })
    ).toHaveAttribute("placeholder", "Please say");
    await user.type(label, "Something else");

    await save(user);
    expect(saved()[0]).toStrictEqual({
      ...PLAN,
      otherChoice: { label: "Something else" },
    });

    await user.click(
      screen.getByRole("button", { name: "Remove the Other choice" })
    );
    await save(user);
    expect(saved()[0]).toStrictEqual(PLAN);
  });

  it("lays its choices out in columns or in a row, and back to a list", async () => {
    const { user, saved } = view([PLAN]);
    await open(user, "Plan");
    const layout = screen.getByRole("radiogroup", { name: "Layout" });
    for (const name of ["List", "2 columns", "3 columns", "Inline"]) {
      expect(within(layout).getByRole("radio", { name })).toBeInTheDocument();
    }
    await user.click(within(layout).getByRole("radio", { name: "Inline" }));
    await save(user);
    expect(saved()[0]).toStrictEqual({ ...PLAN, choiceLayout: "inline" });

    // A list is the default, stored as nothing.
    await user.click(within(layout).getByRole("radio", { name: "List" }));
    await save(user);
    expect(saved()[0]).toStrictEqual(PLAN);
  });

  it("offers none of them on a one-choice dropdown", async () => {
    const { user } = view([LOCATION]);
    await open(user, "Location");
    expect(screen.getByDisplayValue("North")).toBeInTheDocument();
    expect(
      screen.queryByRole("radiogroup", { name: "Pictures" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radiogroup", { name: "Layout" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add “Other” choice" })
    ).not.toBeInTheDocument();
  });
});

describe("a choice field's default, marked on its row", () => {
  it("makes one choice of a dropdown the default, and saves it", async () => {
    const { user, saved } = view([LOCATION]);
    await open(user, "Location");
    // One place sets it: the panel's own Default value is not drawn.
    expect(screen.queryByText("Default value")).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("radio", { name: "Make South the default" })
    );
    await save(user);
    expect(saved()[0]).toMatchObject({ defaultValue: "south" });

    await user.click(screen.getByRole("button", { name: "Clear default" }));
    await save(user);
    expect(saved()[0]).not.toHaveProperty("defaultValue");
  });

  it("ticks several defaults once the dropdown takes several, and keeps the first if it stops", async () => {
    const { user, saved } = view([{ ...LOCATION, defaultValue: "north" }]);
    await open(user, "Location");
    await user.click(
      screen.getByRole("checkbox", { name: "Allow several choices" })
    );
    // The one default carries over as the first of several.
    expect(
      screen.getByRole("checkbox", { name: "Make North a default" })
    ).toBeChecked();
    await user.click(
      screen.getByRole("checkbox", { name: "Make South a default" })
    );
    await save(user);
    expect(saved()[0]).toMatchObject({
      allowMultiple: true,
      defaultValue: ["north", "south"],
    });

    await user.click(
      screen.getByRole("checkbox", { name: "Allow several choices" })
    );
    await save(user);
    expect(saved()[0]).toMatchObject({ defaultValue: "north" });
  });

  it("marks a radio list's default on its row", async () => {
    const { user, saved } = view([
      { ...PLAN, defaultValue: "fixed" } as AnyFormField,
    ]);
    await open(user, "Plan");
    expect(
      screen.getByRole("radio", { name: "Make Fixed price the default" })
    ).toBeChecked();
    await user.click(
      screen.getByRole("radio", { name: "Make Pay by the hour the default" })
    );
    await save(user);
    expect(saved()[0]).toMatchObject({ defaultValue: "hourly" });
  });
});

describe("a choice field's values", () => {
  it("keeps them out of sight until Show values is on", async () => {
    const { user } = view([LOCATION]);
    await open(user, "Location");
    // Must-be-found: the labels are drawn.
    expect(screen.getByDisplayValue("North")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("north")).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Show values" }));
    expect(screen.getByDisplayValue("north")).toBeInTheDocument();
  });
});

describe("a choice field's shuffle and number of picks", () => {
  const DAYS: AnyFormField = {
    ...LOCATION,
    name: "days",
    label: "Days",
    allowMultiple: true,
  } as AnyFormField;

  it("shuffles a radio list's choices once switched on, and stops again", async () => {
    const { user, saved } = view([PLAN]);
    await open(user, "Plan");
    const shuffle = screen.getByRole("checkbox", { name: /Shuffle choices/ });
    await user.click(shuffle);
    await save(user);
    expect(saved()[0]).toMatchObject({ shuffleChoices: true });

    await user.click(screen.getByRole("checkbox", { name: /Shuffle choices/ }));
    await save(user);
    expect(saved()[0]).not.toHaveProperty("shuffleChoices");
  });

  it("keeps a choice in place from its row, offered only while the choices shuffle", async () => {
    const { user, saved } = view([PLAN]);
    await open(user, "Plan");
    // Must-be-found: the choices are drawn, with no box while unshuffled.
    expect(screen.getByDisplayValue("Fixed price")).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: /^Keep in place/ })
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: /Shuffle choices/ }));
    await user.click(
      screen.getByRole("checkbox", { name: "Keep in place: Fixed price" })
    );
    await save(user);
    expect(saved()[0]).toMatchObject({
      shuffleChoices: true,
      options: [
        { label: "Pay by the hour", value: "hourly" },
        {
          label: "Fixed price",
          value: "fixed",
          description: "One price for the whole job",
          keepInPlace: true,
        },
      ],
    });
    expect(
      (saved()[0] as { options: object[] }).options[0]
    ).not.toHaveProperty("keepInPlace");

    // Shuffle off: the box is gone, and the choice's place kept, unread,
    // for when the choices shuffle again.
    await user.click(screen.getByRole("checkbox", { name: /Shuffle choices/ }));
    expect(
      screen.queryByRole("checkbox", { name: /^Keep in place/ })
    ).not.toBeInTheDocument();
    await save(user);
    expect(saved()[0]).not.toHaveProperty("shuffleChoices");
    expect((saved()[0] as { options: object[] }).options[1]).toMatchObject({
      keepInPlace: true,
    });
  });

  it("saves the fewest and most picks a dropdown taking several asks for", async () => {
    const { user, saved } = view([DAYS]);
    await open(user, "Days");
    await user.type(
      screen.getByRole("spinbutton", { name: "Fewest picks" }),
      "1"
    );
    await user.type(
      screen.getByRole("spinbutton", { name: "Most picks" }),
      "2"
    );
    await save(user);
    expect(saved()[0]).toMatchObject({ choiceLimits: { min: 1, max: 2 } });

    // Both cleared: no limits at all, stored as nothing.
    await user.clear(screen.getByRole("spinbutton", { name: "Fewest picks" }));
    await user.clear(screen.getByRole("spinbutton", { name: "Most picks" }));
    await save(user);
    expect(saved()[0]).not.toHaveProperty("choiceLimits");
  });

  it("says when the picks asked for can't be met", async () => {
    const { user } = view([DAYS]);
    await open(user, "Days");
    await user.type(
      screen.getByRole("spinbutton", { name: "Fewest picks" }),
      "2"
    );
    await user.type(
      screen.getByRole("spinbutton", { name: "Most picks" }),
      "1"
    );
    expect(
      screen.getByText("The most picks can't be fewer than the fewest.")
    ).toBeInTheDocument();
  });

  it("offers no number of picks on a one-choice dropdown or a radio list", async () => {
    const { user } = view([LOCATION, PLAN]);
    await open(user, "Location");
    // Must-be-found: its choices are drawn.
    expect(screen.getByDisplayValue("North")).toBeInTheDocument();
    expect(
      screen.queryByRole("spinbutton", { name: "Fewest picks" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: /Shuffle choices/ })
    ).not.toBeInTheDocument();
  });
});
