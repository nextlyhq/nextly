// Why: lock the General tab contract — name input is disabled for system
// fields (only label is editable) and wherever the surface fixes it, with the
// reason; the name follows the label only while the field is unsaved; required
// and width write through onChange; readOnly disables every input.
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import type { BuilderField } from "@admin/components/features/schema-builder/types";
import { GeneralTab } from "../GeneralTab";

const userTextarea: BuilderField = {
  id: "f-1",
  name: "excerpt",
  label: "Excerpt",
  type: "textarea",
  isSystem: false,
  validation: {},
  admin: { width: "100%" },
};

const systemTitle: BuilderField = {
  id: "system_title",
  name: "title",
  label: "Title",
  type: "text",
  isSystem: true,
  validation: { required: true },
  admin: { width: "100%" },
};

function Controlled(props: {
  initial: BuilderField;
  readOnly?: boolean;
  saved?: boolean;
  nameFixedReason?: string;
  onChange?: (next: BuilderField) => void;
}) {
  const [field, setField] = useState<BuilderField>(props.initial);
  return (
    <GeneralTab
      field={field}
      readOnly={props.readOnly}
      saved={props.saved ?? false}
      nameFixedReason={props.nameFixedReason}
      onChange={next => {
        setField(next);
        props.onChange?.(next);
      }}
    />
  );
}

describe("GeneralTab", () => {
  it("disables Name for system fields, Label remains editable", () => {
    render(<Controlled initial={systemTitle} />);
    expect(
      screen.getByRole("textbox", { name: /^Name in the database and API/ })
    ).toBeDisabled();
    expect(screen.getByLabelText(/^label$/i)).not.toBeDisabled();
  });

  it("emits a name change for user fields", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial={userTextarea} onChange={onChange} />);
    const input = screen.getByRole("textbox", {
      name: /^Name in the database and API/,
    });
    await user.clear(input);
    await user.type(input, "summary");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.name).toBe("summary");
  });

  it("toggles validation.required via the Required switch", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial={userTextarea} onChange={onChange} />);
    await user.click(screen.getByRole("switch", { name: /required/i }));
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.validation?.required).toBe(true);
  });

  it("disables the name where the surface fixes it, and says why", () => {
    render(
      <Controlled
        initial={userTextarea}
        nameFixedReason="A user field's name is fixed once it is created."
      />
    );
    const name = screen.getByRole("textbox", {
      name: /^Name in the database and API/,
    });
    expect(name).toBeDisabled();
    expect(name).toHaveAccessibleDescription(
      /a user field's name is fixed once it is created/i
    );
  });

  it("does not follow the label with a name the surface fixes", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const draft: BuilderField = {
      ...userTextarea,
      label: "Excerpt",
      name: "excerpt",
    };
    render(
      <Controlled
        initial={draft}
        nameFixedReason="Fixed."
        onChange={onChange}
      />
    );
    await user.type(screen.getByLabelText(/^label$/i), "s");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.name).toBe("excerpt");
  });

  it("chooses the width from a radio group and writes it to admin.width", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial={userTextarea} onChange={onChange} />);
    const widths = screen.getByRole("radiogroup", {
      name: "Width in the form",
    });
    expect(widths).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "50%" }));
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.admin?.width).toBe("50%");
  });

  it("disables every input in readOnly mode", () => {
    render(<Controlled initial={userTextarea} readOnly />);
    expect(
      screen.getByRole("textbox", { name: /^Name in the database and API/ })
    ).toBeDisabled();
    expect(screen.getByLabelText(/^label$/i)).toBeDisabled();
    expect(screen.getByLabelText(/help text/i)).toBeDisabled();
    expect(screen.getByRole("switch", { name: /required/i })).toBeDisabled();
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).toBeDisabled();
    }
  });
});

describe("GeneralTab -- PR E1 Label-first + Name auto-derive", () => {
  const blank: BuilderField = {
    id: "fnew",
    name: "",
    label: "",
    type: "text",
    isSystem: false,
    validation: {},
  };

  it("renders Label BEFORE Name in the DOM", () => {
    render(<Controlled initial={blank} />);
    const labelInput = screen.getByLabelText(/^Label$/);
    const nameInput = screen.getByRole("textbox", {
      name: /^Name in the database and API/,
    });
    expect(labelInput.compareDocumentPosition(nameInput)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("auto-derives Name from Label (snake_case) while Name is still auto", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial={blank} onChange={onChange} />);
    await user.type(screen.getByLabelText(/^Label$/), "Blog Post");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.label).toBe("Blog Post");
    expect(last.name).toBe("blog_post");
  });

  it("derives punctuation in the Label away rather than underscoring it", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial={blank} onChange={onChange} />);
    await user.type(screen.getByLabelText(/^Label$/), "phone no.");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.label).toBe("phone no.");
    expect(last.name).toBe("phone_no");
  });

  it("keeps following the Label for a name minted under the previous rule", async () => {
    // A field whose label was "phone no." derived "phone_no_" before
    // punctuation runs collapsed. That stored name is legal and stays as it
    // is, but it must still read as AUTO-derived — otherwise the first label
    // edit after the rule change would treat it as manually overridden and
    // strand the name while the label moves on.
    const user = userEvent.setup();
    const onChange = vi.fn();
    const seeded: BuilderField = {
      ...blank,
      label: "phone no.",
      name: "phone_no_",
    };
    render(<Controlled initial={seeded} onChange={onChange} />);
    await user.type(screen.getByLabelText(/^Label$/), "!");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.label).toBe("phone no.!");
    expect(last.name).toBe("phone_no");
  });

  it("does not treat a manual repeated-underscore name as automatic", async () => {
    // `line__item` is a legal name the save path preserves verbatim as the
    // field's identity; the label "Line Item" derives to `line_item`, and a
    // comparison through normalization would call the two equal and rewrite
    // the manual name on the first label edit. Recognition must match the
    // derivations EXACTLY, never a normalized stored name.
    const user = userEvent.setup();
    const onChange = vi.fn();
    const seeded: BuilderField = {
      ...blank,
      label: "Line Item",
      name: "line__item",
    };
    render(<Controlled initial={seeded} onChange={onChange} />);
    await user.type(screen.getByLabelText(/^Label$/), "s");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.label).toBe("Line Items");
    expect(last.name).toBe("line__item");
  });

  it("keeps a saved field's name when its label changes, though the name was derived", async () => {
    // A saved field's name is its column and API key. Its label is only what
    // editors read, so relabelling "Summary" as "Excerpt" must leave the name
    // alone even though "summary" is exactly what the old label derived.
    const user = userEvent.setup();
    const onChange = vi.fn();
    const saved: BuilderField = { ...blank, label: "Summary", name: "summary" };
    render(<Controlled initial={saved} saved onChange={onChange} />);
    const labelInput = screen.getByLabelText(/^Label$/);
    await user.clear(labelInput);
    await user.type(labelInput, "Excerpt");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.label).toBe("Excerpt");
    expect(last.name).toBe("summary");
  });

  it("lets an unsaved field's derived name follow its label", async () => {
    // The positive control for the test above: the same edit on a field not
    // yet saved re-derives the name, so the test above is not passing merely
    // because nothing derives at all.
    const user = userEvent.setup();
    const onChange = vi.fn();
    const draft: BuilderField = { ...blank, label: "Summary", name: "summary" };
    render(<Controlled initial={draft} onChange={onChange} />);
    const labelInput = screen.getByLabelText(/^Label$/);
    await user.clear(labelInput);
    await user.type(labelInput, "Excerpt");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.name).toBe("excerpt");
  });

  it("leaves the earlier snake-case rule to a surface whose names are snake case", async () => {
    // "phone_no_" is what the earlier snake-case rule derived from "phone no.".
    // On a surface that derives names some other way it was typed by hand, so
    // a label edit must not take it for derived and replace it.
    const user = userEvent.setup();
    const onChange = vi.fn();
    const kebab = (label: string) =>
      label
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    const seeded: BuilderField = {
      ...blank,
      label: "phone no.",
      name: "phone_no_",
    };
    render(
      <GeneralTab field={seeded} deriveName={kebab} onChange={onChange} />
    );
    await user.type(screen.getByLabelText(/^Label$/), "!");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.name).toBe("phone_no_");
  });

  it("stops auto-deriving Name once the user manually edits Name", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const seeded: BuilderField = {
      ...blank,
      label: "Body",
      name: "body",
    };
    render(<Controlled initial={seeded} onChange={onChange} />);
    // Override Name manually.
    const nameInput = screen.getByRole("textbox", {
      name: /^Name in the database and API/,
    }) as HTMLInputElement;
    await user.clear(nameInput);
    await user.type(nameInput, "content");
    onChange.mockClear();

    // Now keep typing in Label. Name must NOT change.
    await user.type(screen.getByLabelText(/^Label$/), " text");
    const last = onChange.mock.lastCall?.[0] as BuilderField;
    expect(last.label).toBe("Body text");
    expect(last.name).toBe("content");
  });
});

// A field cannot be kept without a name, so Name is marked required where it
// can be typed. A label is optional — the record editor names a field with no
// label by its name — and says so rather than looking forgotten.
describe("GeneralTab — what a field must have", () => {
  const requiredMark = (input: HTMLElement) =>
    (input as HTMLInputElement).labels?.[0]?.querySelector(
      '[aria-hidden="true"]'
    ) ?? null;

  it("marks an editable Name required, and Label not", () => {
    render(<Controlled initial={userTextarea} />);
    const name = screen.getByRole("textbox", {
      name: /^Name in the database and API/,
    });
    expect(name).toBeRequired();
    expect(requiredMark(name)).toHaveTextContent("*");

    const label = screen.getByRole("textbox", { name: "Label" });
    expect(label).not.toBeRequired();
    expect(requiredMark(label)).toBeNull();
    expect(
      screen.getByText(/left blank, the name is shown/i)
    ).toBeInTheDocument();
  });

  it("does not mark a Name that cannot be changed", () => {
    render(<Controlled initial={systemTitle} />);
    const name = screen.getByRole("textbox", {
      name: /^Name in the database and API/,
    });
    expect(name).toBeDisabled();
    expect(name).not.toBeRequired();
    expect(requiredMark(name)).toBeNull();
  });

  it("lays the tab out as the board does: Label, Name, Help text, Required, Width", () => {
    render(<Controlled initial={userTextarea} />);
    const order = [
      screen.getByRole("textbox", { name: "Label" }),
      screen.getByRole("textbox", { name: /^Name in the database and API/ }),
      screen.getByRole("textbox", { name: "Help text" }),
      screen.getByRole("switch", { name: "Required" }),
      screen.getByRole("radiogroup", { name: "Width in the form" }),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
    expect(screen.queryByText(/^Description$/)).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("Shown under the field")).toBe(
      screen.getByRole("textbox", { name: "Help text" })
    );
  });

  it("draws Required as a card that says what it stops, in the surface's words", () => {
    render(
      <GeneralTab
        field={userTextarea}
        onChange={() => {}}
        words={{
          labelHelp: "What visitors see above the field.",
          requiredHelp: "Visitors can't submit the form without it",
          defaultValueHelp: "Filled in when a visitor opens the form.",
          hiddenHelp: "Not shown.",
        }}
      />
    );
    const required = screen.getByRole("switch", { name: "Required" });
    expect(required).toHaveAccessibleDescription(
      "Visitors can't submit the form without it"
    );
    expect(
      screen.getByText("What visitors see above the field.")
    ).toBeInTheDocument();
  });

  it("uses the neutral words where the surface names none", () => {
    render(<GeneralTab field={userTextarea} onChange={() => {}} />);
    expect(
      screen.getByText(
        "What people see above the field. Left blank, the name is shown."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "Required" })
    ).toHaveAccessibleDescription("It can't be saved without a value");
    expect(screen.queryByText(/record editor|entry/i)).not.toBeInTheDocument();
  });

  it.each(["25%", "33%", "50%", "66%", "75%", "100%"] as const)(
    "offers six widths on one row, with a field stored at %s shown chosen",
    width => {
      render(
        <GeneralTab
          field={{ ...userTextarea, admin: { width } }}
          onChange={() => {}}
        />
      );
      const row = screen.getByRole("radiogroup", { name: "Width in the form" });
      const widths = screen.getAllByRole("radio");
      expect(widths.map(each => each.textContent)).toEqual([
        "25%",
        "33%",
        "50%",
        "66%",
        "75%",
        "100%",
      ]);
      // One row of buttons: a flex row that does not wrap.
      expect(row.className).toMatch(/(^|\s)flex(\s|$)/);
      expect(row.className).not.toMatch(/flex-wrap/);
      expect(screen.getByRole("radio", { name: width })).toBeChecked();
      expect(
        widths.filter(each => each.getAttribute("aria-checked") === "true")
      ).toHaveLength(1);
    }
  );

  it("draws the host's name action beside the name", () => {
    render(
      <GeneralTab
        field={userTextarea}
        onChange={() => {}}
        nameAction={<button type="button">Rename…</button>}
      />
    );
    const name = screen.getByRole("textbox", {
      name: /^Name in the database and API/,
    });
    expect(name.parentElement).toContainElement(
      screen.getByRole("button", { name: "Rename…" })
    );
  });

  it("draws a fixed name at full text colour, and placeholders at the muted colour, not faded", () => {
    render(
      <Controlled initial={userTextarea} saved nameFixedReason="Fixed." />
    );
    const name = screen.getByRole("textbox", {
      name: /^Name in the database and API/,
    });
    expect(name).toBeDisabled();
    // jsdom applies no styles, so this reads the classes: the disabled state
    // keeps the text whole (the base input fades it to half).
    expect(name.className).toMatch(/disabled:opacity-100/);
    expect(name.className).toMatch(/disabled:text-foreground/);
    expect(
      screen.getByRole("textbox", { name: "Help text" }).className
    ).toMatch(/placeholder:opacity-100/);
  });
});
