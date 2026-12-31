// @vitest-environment jsdom

/**
 * Preview runs the form as a visitor meets it: its conditions show and hide
 * fields as the answers change, the site's own checks refuse what the site
 * would, hidden fields can be shown, and a submission shows what comes next
 * while saving and sending nothing.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { AnyFormField } from "../../../types";
import { FormBuilderProvider } from "../../context/FormBuilderContext";

import {
  FormPreview,
  PREVIEW_FORM_WIDTH_PX,
  PREVIEW_PAGE_INSET_PX,
} from "./FormPreview";

/** The width below which every surface stacks a form's fields, shared. */
const { stackBelowPx } = JSON.parse(
  // Resolved as a path: a jsdom file's global URL is jsdom's, which Node's
  // file reading refuses.
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../../admin/src/lib/forms/field-width-cases.json"
    ),
    "utf8"
  )
) as { stackBelowPx: number };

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

const COMPANY: AnyFormField = {
  type: "text",
  name: "company",
  label: "Company",
};
/** Asked only once Company is answered. */
const ROLE: AnyFormField = {
  type: "text",
  name: "role",
  label: "Your role",
  conditionalLogic: {
    enabled: true,
    action: "show",
    operator: "AND",
    conditions: [{ field: "company", comparison: "isNotEmpty" }],
  },
};
const EMAIL: AnyFormField = {
  type: "email",
  name: "email",
  label: "Email",
  required: true,
};
const SOURCE: AnyFormField = {
  type: "hidden",
  name: "source",
  label: "Source",
  defaultValue: "website",
};

function view(fields: AnyFormField[]) {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  render(
    <FormBuilderProvider
      initialData={{
        fields,
        settings: {
          confirmationType: "message",
          successMessage: "Thanks, we'll be in touch.",
        },
      }}
    >
      <FormPreview fields={fields} formData={{ name: "Contact" }} />
    </FormBuilderProvider>
  );
  return { user: userEvent.setup(), fetchMock };
}

const submit = () => screen.getByRole("button", { name: "Submit" });

describe("the preview", () => {
  it("shows a field once the answer its condition reads is given", async () => {
    const { user } = view([COMPANY, ROLE]);
    expect(screen.queryByRole("textbox", { name: "Your role" })).toBeNull();

    await user.type(screen.getByRole("textbox", { name: "Company" }), "Acme");

    expect(screen.getByRole("textbox", { name: "Your role" })).toBeVisible();
  });

  it("refuses what the site refuses, with the site's own message", async () => {
    const { user } = view([EMAIL]);
    await user.type(
      screen.getByRole("textbox", { name: /Email/ }),
      "not-an-email"
    );
    await user.click(submit());

    // The checks are the submission's own, so a malformed address is
    // refused here exactly as the site refuses it.
    expect(screen.queryByText("Thanks, we'll be in touch.")).toBeNull();
    expect(screen.getByText(/valid email/i)).toBeVisible();
  });

  it("asks for a required answer left empty", async () => {
    const { user } = view([EMAIL]);
    await user.click(submit());
    expect(screen.queryByText("Thanks, we'll be in touch.")).toBeNull();
    // Said under the field, as the site says it, not merely withheld.
    expect(screen.getByText(/required/i)).toBeVisible();
  });

  it("shows what comes next on a good submission, and sends nothing", async () => {
    const { user, fetchMock } = view([EMAIL, COMPANY, ROLE]);
    await user.type(
      screen.getByRole("textbox", { name: /Email/ }),
      "ada@example.com"
    );
    await user.click(submit());

    expect(screen.getByText("Thanks, we'll be in touch.")).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("checks only the fields a visitor sees", async () => {
    // A required field a condition hides is not on the visitor's page, so it
    // cannot hold the submission back here.
    const { user } = view([COMPANY, { ...ROLE, required: true }]);
    await user.click(submit());
    expect(screen.getByText("Thanks, we'll be in touch.")).toBeVisible();
  });

  it("shows hidden fields on request, each saying why it is hidden", async () => {
    const { user } = view([COMPANY, ROLE, SOURCE]);
    expect(screen.queryByText(/Hidden field:/)).toBeNull();
    expect(screen.queryByText(/Hidden by a condition:/)).toBeNull();

    await user.click(
      screen.getByRole("switch", { name: "Show hidden fields" })
    );

    expect(screen.getByText(/Hidden field:/)).toBeVisible();
    expect(screen.getByText(/Hidden by a condition:/)).toBeVisible();
  });

  it("draws the form at a phone's width on request", async () => {
    const { user } = view([COMPANY]);
    const desktop = screen.getByRole("button", { name: "Desktop" });
    const phone = screen.getByRole("button", { name: "Phone" });
    expect(desktop).toHaveAttribute("aria-pressed", "true");

    await user.click(phone);

    expect(phone).toHaveAttribute("aria-pressed", "true");
    expect(desktop).toHaveAttribute("aria-pressed", "false");
    expect(
      document.querySelector('[data-preview-device="phone"]')
    ).not.toBeNull();
  });

  it("starts again on Reset", async () => {
    const { user } = view([COMPANY, ROLE]);
    await user.type(screen.getByRole("textbox", { name: "Company" }), "Acme");
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByRole("textbox", { name: "Company" })).toHaveValue("");
    expect(screen.queryByRole("textbox", { name: "Your role" })).toBeNull();
  });
});

describe("the preview's fields at their widths", () => {
  const FIRST: AnyFormField = {
    type: "text",
    name: "first",
    label: "Full name",
    admin: { width: "50%" },
  };
  const MAIL: AnyFormField = {
    type: "email",
    name: "mail",
    label: "Email",
    admin: { width: "50%" },
  };
  const MESSAGE: AnyFormField = {
    type: "textarea",
    name: "message",
    label: "Message",
  };

  /** The row element a field's control is drawn in. */
  const rowOf = (name: string) =>
    screen.getByRole("textbox", { name }).closest("[data-preview-row]");
  /** The box the rows read the form's width from: the form itself. */
  const form = () =>
    document.querySelector<HTMLElement>("[data-preview-device]");
  /**
   * The form's width: its page's width less the page's padding and border,
   * since the form is the page's padding-free content.
   */
  const formWidth = () =>
    Number.parseFloat(form()?.parentElement?.style.maxWidth ?? "") -
    PREVIEW_PAGE_INSET_PX;

  it("puts two 50% fields in one row and a full-width field in its own", () => {
    view([FIRST, MAIL, MESSAGE]);
    const pair = rowOf("Full name");
    expect(pair).not.toBeNull();
    expect(rowOf("Email")).toBe(pair);
    expect(rowOf("Message")).not.toBe(pair);
    expect(
      (pair as HTMLElement).style.getPropertyValue("--preview-row-columns")
    ).toBe("50fr 50fr");
    expect(
      (rowOf("Message") as HTMLElement).style.getPropertyValue(
        "--preview-row-columns"
      )
    ).toBe("100fr");
    // Side by side only from the shared width of form up, one under another
    // below it; the class names the same width the shared table does.
    expect(pair?.className).toContain(
      `@min-[${stackBelowPx}px]/form-preview:[grid-template-columns:var(--preview-row-columns)]`
    );
  });

  it("draws the desktop form wide enough for fields side by side, and the phone's narrow enough to stack them", async () => {
    const { user } = view([FIRST, MAIL, MESSAGE]);
    // The rows read the form's own box, which carries no padding of its own,
    // so the width they measure is the form's width.
    expect(form()?.className).toContain("@container/form-preview");
    expect(form()?.className).not.toMatch(/(^|\s)p[xy]?-/);
    expect(formWidth()).toBe(PREVIEW_FORM_WIDTH_PX.desktop);
    expect(formWidth()).toBeGreaterThanOrEqual(stackBelowPx);

    await user.click(screen.getByRole("button", { name: "Phone" }));

    expect(formWidth()).toBe(PREVIEW_FORM_WIDTH_PX.phone);
    expect(formWidth()).toBeLessThan(stackBelowPx);
    // The rows are the same at both sizes: only the page's width decides
    // whether they sit side by side.
    expect(rowOf("Email")).toBe(rowOf("Full name"));
  });

  it("keeps the place of a field its condition hides, as the site does", async () => {
    const ROLE_HALF: AnyFormField = { ...ROLE, admin: { width: "50%" } };
    const { user } = view([FIRST, ROLE_HALF, MESSAGE]);
    const pair = rowOf("Full name") as HTMLElement;
    const role = pair.querySelector('[data-preview-column="role"]');
    expect(role).not.toBeNull();
    expect(role).toBeEmptyDOMElement();
    expect(pair.style.getPropertyValue("--preview-row-columns")).toBe(
      "50fr 50fr"
    );

    // Shown on request, in the place it kept.
    await user.click(
      screen.getByRole("switch", { name: "Show hidden fields" })
    );
    expect(role).not.toBeEmptyDOMElement();
  });
});

describe("the preview's choice extras", () => {
  const COLOUR = {
    type: "radio",
    name: "colour",
    label: "Colour",
    required: true,
    options: [
      { label: "Red", value: "red" },
      { label: "Blue", value: "blue" },
    ],
    otherChoice: { label: "Something else" },
    choiceLayout: "2-columns",
  } as AnyFormField;

  it("lays a radio list's choices out as the page does", () => {
    view([COLOUR]);
    const group = screen.getByRole("radiogroup");
    expect(group.className).toContain("@min-[640px]/form-preview:grid-cols-2");
  });

  it("keeps what is typed in the Other box as the answer", async () => {
    const { user } = view([COLOUR]);
    expect(
      screen.getByRole("radio", { name: "Something else" })
    ).toBeInTheDocument();
    await user.type(
      screen.getByRole("textbox", { name: "Something else" }),
      "Green"
    );
    // Typing picks Other, as the page counts it.
    expect(screen.getByRole("radio", { name: "Something else" })).toBeChecked();
    await user.click(submit());
    expect(screen.getByText("Thanks, we'll be in touch.")).toBeVisible();
  });

  const EXTRAS = {
    type: "select",
    name: "extras",
    label: "Extras",
    allowMultiple: true,
    options: [
      { label: "Milk", value: "milk" },
      { label: "Sugar", value: "sugar" },
    ],
    otherChoice: {},
    choiceLayout: "inline",
  } as AnyFormField;

  it("draws a set of checkboxes with its layout and Other, as the page does", async () => {
    const { user } = view([EXTRAS]);
    const group = screen.getByRole("group", { name: "Extras" });
    expect(group.className).toContain("flex-wrap");
    await user.click(screen.getByRole("checkbox", { name: "Milk" }));
    await user.type(screen.getByRole("textbox", { name: "Other" }), "Honey");
    // Typing ticks Other, beside the picks.
    expect(screen.getByRole("checkbox", { name: "Other" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Milk" })).toBeChecked();
    await user.click(submit());
    expect(screen.getByText("Thanks, we'll be in touch.")).toBeVisible();
  });

  it("keeps Other's words whole, even where they begin with a choice's value", async () => {
    const { user } = view([COLOUR, EXTRAS]);
    const colour = screen.getAllByRole("textbox", {
      name: "Something else",
    })[0];
    await user.type(colour!, "redwood");
    expect(colour).toHaveValue("redwood");
    expect(screen.getByRole("radio", { name: "Something else" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Red" })).not.toBeChecked();

    const extras = screen.getByRole("textbox", { name: "Other" });
    await user.type(extras, "milky");
    expect(extras).toHaveValue("milky");
    expect(screen.getByRole("checkbox", { name: "Milk" })).not.toBeChecked();
  });

  it("clears Other's words and tick on Reset", async () => {
    const { user } = view([COLOUR, EXTRAS]);
    await user.type(
      screen.getAllByRole("textbox", { name: "Something else" })[0]!,
      "Green"
    );
    await user.type(screen.getByRole("textbox", { name: "Other" }), "Honey");
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(
      screen.getAllByRole("textbox", { name: "Something else" })[0]
    ).toHaveValue("");
    expect(
      screen.getByRole("radio", { name: "Something else" })
    ).not.toBeChecked();
    expect(screen.getByRole("textbox", { name: "Other" })).toHaveValue("");
    expect(screen.getByRole("checkbox", { name: "Other" })).not.toBeChecked();
    // A pick after the reset brings no cleared Other answer back.
    await user.click(screen.getByRole("checkbox", { name: "Milk" }));
    expect(screen.getByRole("checkbox", { name: "Other" })).not.toBeChecked();
  });

  it("draws a choice's icon from the admin's own icon set", async () => {
    view([
      {
        type: "radio",
        name: "mood",
        label: "Mood",
        choicePictures: "icons",
        options: [{ label: "Love", value: "love", icon: "lucide:heart" }],
      } as AnyFormField,
    ]);
    const choice = screen.getByRole("radio", { name: "Love" }).parentElement;
    // The icon set is loaded when a form first shows an icon.
    await waitFor(() => expect(choice?.querySelector("svg")).not.toBeNull(), {
      timeout: 10_000,
    });
  }, 20_000);

  it("asks for the Other answer where Other is picked and nothing typed", async () => {
    const { user } = view([COLOUR]);
    await user.click(screen.getByRole("radio", { name: "Something else" }));
    await user.click(submit());
    expect(
      screen.getByText("Please say what your other answer is.")
    ).toBeVisible();
  });
});
