import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { layOutStacked, recordDragRegion } from "@admin/__tests__/helpers/drag";

import {
  FieldOptionsEditor,
  withOptionIds,
  type FieldOption,
} from "./FieldOptionsEditor";

// The library's picker, stood in by one that picks "m1" at a press, and the
// item read, answered at once: what the editor does with a pick is what these
// cover, not the library.
/** The type of the file the stand-in picker hands back, per test. */
const picked = vi.hoisted(() => ({ mimeType: "image/png" }));
vi.mock("@admin/components/features/media-library/MediaPickerDialog", () => ({
  MediaPickerDialog: ({
    open,
    onSelect,
    accept,
  }: {
    open: boolean;
    onSelect: (media: { id: string; mimeType: string }[]) => void;
    accept?: string;
  }) =>
    open ? (
      <button
        type="button"
        data-accept={accept}
        onClick={() => onSelect([{ id: "m1", mimeType: picked.mimeType }])}
      >
        Pick m1
      </button>
    ) : null,
}));
vi.mock("@admin/hooks/queries/useMedia", () => ({
  useMediaItem: (id?: string) => ({
    data: id
      ? { id, url: `/uploads/${id}.webp`, thumbnailUrl: null }
      : undefined,
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const optionsOf = (...pairs: [string, string][]): FieldOption[] =>
  pairs.map(([label, value], index) => ({
    id: `id_${index}`,
    label,
    value,
  }));

describe("FieldOptionsEditor", () => {
  it("renders a label + value row per option", () => {
    render(
      <FieldOptionsEditor
        options={optionsOf(["Draft", "draft"], ["Published", "published"])}
        onOptionsChange={() => {}}
      />
    );
    expect(screen.getByDisplayValue("Draft")).toBeInTheDocument();
    expect(screen.getByDisplayValue("published")).toBeInTheDocument();
  });

  it("puts the columns' captions above the option inputs, not after them", () => {
    render(
      <FieldOptionsEditor
        options={optionsOf(["Draft", "draft"], ["Published", "published"])}
        onOptionsChange={() => {}}
      />
    );
    const captions = screen.getByTestId("field-options-captions");
    expect(captions).toHaveTextContent("Label (displayed)");
    expect(captions).toHaveTextContent("Value (stored)");
    for (const input of [
      screen.getByDisplayValue("Draft"),
      screen.getByDisplayValue("published"),
    ]) {
      expect(
        captions.compareDocumentPosition(input) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
  });

  it("adds an empty option", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={optionsOf(["Draft", "draft"])}
        onOptionsChange={onOptionsChange}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /add/i }));
    const next = onOptionsChange.mock.calls[0][0] as FieldOption[];
    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({ label: "", value: "" });
  });

  it("auto-derives the value from the label while it still tracks the label", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={optionsOf(["", ""])}
        onOptionsChange={onOptionsChange}
      />
    );
    fireEvent.change(screen.getByLabelText("Option label"), {
      target: { value: "In Review" },
    });
    const next = onOptionsChange.mock.calls[0][0] as FieldOption[];
    // Slug-with-underscores, so the stored value is a safe identifier.
    expect(next[0]).toMatchObject({ label: "In Review", value: "in_review" });
  });

  it("leaves a hand-edited value alone when the label later changes", () => {
    const onOptionsChange = vi.fn();
    const options = optionsOf(["Draft", "custom_value"]);
    render(
      <FieldOptionsEditor options={options} onOptionsChange={onOptionsChange} />
    );
    fireEvent.change(screen.getByLabelText("Option label"), {
      target: { value: "Draft Two" },
    });
    const next = onOptionsChange.mock.calls[0][0] as FieldOption[];
    expect(next[0]).toMatchObject({
      label: "Draft Two",
      value: "custom_value",
    });
  });

  it("removes an option", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={optionsOf(["Draft", "draft"], ["Published", "published"])}
        onOptionsChange={onOptionsChange}
      />
    );
    const removeButtons = screen.getAllByRole("button", {
      name: /remove option/i,
    });
    fireEvent.click(removeButtons[0]);
    const next = onOptionsChange.mock.calls[0][0] as FieldOption[];
    expect(next).toHaveLength(1);
    expect(next[0].value).toBe("published");
  });

  it("reports every duplicate stored value as a group", () => {
    render(
      <FieldOptionsEditor
        options={optionsOf(
          ["A", "same"],
          ["B", "same"],
          ["C", "other"],
          ["D", "other"]
        )}
        onOptionsChange={() => {}}
      />
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(`"same"`);
    expect(alert).toHaveTextContent(`"other"`);
  });

  it("shows an empty state and no duplicate alert when there are no options", () => {
    render(<FieldOptionsEditor options={[]} onOptionsChange={() => {}} />);
    expect(screen.getByText(/no options yet/i)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("hides the import affordance when allowImport is false", () => {
    render(
      <FieldOptionsEditor
        options={[]}
        onOptionsChange={() => {}}
        allowImport={false}
      />
    );
    expect(
      screen.queryByRole("button", { name: /import/i })
    ).not.toBeInTheDocument();
  });

  it("imports CSV rows, auto-generating missing values, and appends them", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={optionsOf(["Existing", "existing"])}
        onOptionsChange={onOptionsChange}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /import/i }));
    fireEvent.change(screen.getByLabelText("CSV options"), {
      target: { value: "Draft,draft\nArchived" },
    });
    fireEvent.click(screen.getByRole("button", { name: /import options/i }));
    const next = onOptionsChange.mock.calls[0][0] as FieldOption[];
    expect(next).toHaveLength(3);
    expect(next[1]).toMatchObject({ label: "Draft", value: "draft" });
    expect(next[2]).toMatchObject({ label: "Archived", value: "archived" });
  });

  it("splits CSV on the first comma only, so the value keeps later commas", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor options={[]} onOptionsChange={onOptionsChange} />
    );
    fireEvent.click(screen.getByRole("button", { name: /import/i }));
    fireEvent.change(screen.getByLabelText("CSV options"), {
      target: { value: "Label,a,b,c" },
    });
    fireEvent.click(screen.getByRole("button", { name: /import options/i }));
    const next = onOptionsChange.mock.calls[0][0] as FieldOption[];
    // No token dropped: everything after the first comma is the value.
    expect(next[0]).toMatchObject({ label: "Label", value: "a,b,c" });
  });

  it("rejects a CSV row with a blank label", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor options={[]} onOptionsChange={onOptionsChange} />
    );
    fireEvent.click(screen.getByRole("button", { name: /import/i }));
    fireEvent.change(screen.getByLabelText("CSV options"), {
      target: { value: ",some_value" },
    });
    fireEvent.click(screen.getByRole("button", { name: /import options/i }));
    expect(screen.getByText(/non-empty string/i)).toBeInTheDocument();
    expect(onOptionsChange).not.toHaveBeenCalled();
  });

  it("imports a JSON array of objects and appends them", async () => {
    const user = userEvent.setup();
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor options={[]} onOptionsChange={onOptionsChange} />
    );
    await user.click(screen.getByRole("button", { name: /^import$/i }));
    await user.click(screen.getByRole("tab", { name: /^json$/i }));
    fireEvent.change(screen.getByLabelText("JSON options"), {
      target: { value: `[{"label":"Draft","value":"draft"},"Archived"]` },
    });
    await user.click(screen.getByRole("button", { name: /import options/i }));
    const next = onOptionsChange.mock.calls[0][0] as FieldOption[];
    expect(next[0]).toMatchObject({ label: "Draft", value: "draft" });
    expect(next[1]).toMatchObject({ label: "Archived", value: "archived" });
  });

  it("surfaces a readable error for malformed JSON import", async () => {
    const user = userEvent.setup();
    render(<FieldOptionsEditor options={[]} onOptionsChange={() => {}} />);
    await user.click(screen.getByRole("button", { name: /^import$/i }));
    await user.click(screen.getByRole("tab", { name: /^json$/i }));
    fireEvent.change(screen.getByLabelText("JSON options"), {
      target: { value: "{ not an array }" },
    });
    await user.click(screen.getByRole("button", { name: /import options/i }));
    expect(screen.getByText(/invalid json format/i)).toBeInTheDocument();
  });

  it("rejects malformed JSON option objects instead of importing blank rows", async () => {
    const user = userEvent.setup();
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor options={[]} onOptionsChange={onOptionsChange} />
    );
    await user.click(screen.getByRole("button", { name: /^import$/i }));
    await user.click(screen.getByRole("tab", { name: /^json$/i }));
    fireEvent.change(screen.getByLabelText("JSON options"), {
      target: { value: `[{}]` },
    });
    await user.click(screen.getByRole("button", { name: /import options/i }));
    expect(screen.getByText(/non-empty string label/i)).toBeInTheDocument();
    expect(onOptionsChange).not.toHaveBeenCalled();
  });

  it("surfaces an error when a JSON empty array yields no options", async () => {
    const user = userEvent.setup();
    render(<FieldOptionsEditor options={[]} onOptionsChange={() => {}} />);
    await user.click(screen.getByRole("button", { name: /^import$/i }));
    await user.click(screen.getByRole("tab", { name: /^json$/i }));
    fireEvent.change(screen.getByLabelText("JSON options"), {
      target: { value: "[]" },
    });
    await user.click(screen.getByRole("button", { name: /import options/i }));
    expect(screen.getByText(/no options found/i)).toBeInTheDocument();
  });

  it("disables the editing affordances in read-only mode", () => {
    render(
      <FieldOptionsEditor
        options={optionsOf(["Draft", "draft"])}
        onOptionsChange={() => {}}
        disabled
      />
    );
    expect(screen.getByRole("button", { name: /^add$/i })).toBeDisabled();
    expect(screen.getByLabelText("Option label")).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /remove option/i })
    ).toBeDisabled();
  });
});

describe("withOptionIds", () => {
  it("seeds stable ids onto plain label/value pairs", () => {
    const seeded = withOptionIds([
      { label: "Draft", value: "draft" },
      { label: "Published", value: "published" },
    ]);
    expect(seeded).toHaveLength(2);
    expect(seeded[0]).toMatchObject({ label: "Draft", value: "draft" });
    expect(seeded[0].id).toBeTruthy();
    expect(seeded[0].id).not.toBe(seeded[1].id);
  });

  it("honors a custom id prefix so two mounted editors cannot collide", () => {
    const a = withOptionIds([{ label: "X", value: "x" }], "left");
    const b = withOptionIds([{ label: "X", value: "x" }], "right");
    expect(a[0].id.startsWith("left")).toBe(true);
    expect(b[0].id.startsWith("right")).toBe(true);
  });
});

// Guards against a copy/paste regression in the sortable row: editing the
// second row's value must not touch the first row.
describe("FieldOptionsEditor row wiring", () => {
  it("edits the value of the correct row", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={optionsOf(["First", "first"], ["Second", "second"])}
        onOptionsChange={onOptionsChange}
      />
    );
    const valueInputs = screen.getAllByLabelText("Option value");
    fireEvent.change(valueInputs[1], { target: { value: "changed" } });
    const next = onOptionsChange.mock.calls[0][0] as FieldOption[];
    expect(next[1].value).toBe("changed");
    expect(next[0].value).toBe("first");
  });
  it("names each reorder handle after its option, and says what it picked up", async () => {
    // 🔴 Every handle was "Reorder option", and a drag announced the
    // generated option id. The handle names the option, and a keyboard
    // pick-up names it by label and position.
    render(
      <FieldOptionsEditor
        options={optionsOf(["Draft", "draft"], ["Published", "published"])}
        onOptionsChange={() => {}}
      />
    );
    const handles = screen.getAllByRole("button", { name: /^Reorder / });
    expect(handles.map(h => h.getAttribute("aria-label"))).toEqual([
      "Reorder Draft",
      "Reorder Published",
    ]);
    // The row is the sortable node; the handle is its first child.
    layOutStacked(handles.map(h => h.parentElement as Element));
    const heard = recordDragRegion();

    handles[1].focus();
    fireEvent.keyDown(handles[1], { code: "Space", key: " " });

    await waitFor(() =>
      expect(heard).toContain("Picked up Published, position 2 of 2.")
    );
    expect(heard.join(" ")).not.toContain("draggable item");
  });
  it("still names an option that has no label or value yet", async () => {
    // 🔴 Add, then drag before typing: both strings are empty, and an empty
    // string is not nullish, so the sentence came out as "Picked up ,". The
    // announcement falls back the way the handle does.
    render(
      <FieldOptionsEditor
        options={[
          ...optionsOf(["Draft", "draft"]),
          { id: "id_blank", label: "", value: "" },
        ]}
        onOptionsChange={() => {}}
      />
    );
    const handles = screen.getAllByRole("button", { name: /^Reorder / });
    expect(handles[1]).toHaveAttribute("aria-label", "Reorder option");
    layOutStacked(handles.map(h => h.parentElement as Element));
    const heard = recordDragRegion();

    handles[1].focus();
    fireEvent.keyDown(handles[1], { code: "Space", key: " " });

    await waitFor(() =>
      expect(heard).toContain("Picked up option, position 2 of 2.")
    );
  });
});

describe("FieldOptionsEditor's option descriptions (opt-in)", () => {
  it("offers none where the surface did not ask for them", () => {
    render(
      <FieldOptionsEditor
        options={optionsOf(["Draft", "draft"])}
        onOptionsChange={() => {}}
      />
    );
    // Must-be-found: the row is drawn.
    expect(screen.getByDisplayValue("Draft")).toBeInTheDocument();
    // By the name the affordance has where it is offered, and no description
    // box either.
    expect(
      screen.queryByRole("button", { name: "Add description to Draft" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: /Description of/ })
    ).not.toBeInTheDocument();
  });

  it("opens a description under an option's label, and writes what is typed", () => {
    const onOptionsChange = vi.fn();
    const { rerender } = render(
      <FieldOptionsEditor
        options={optionsOf(["Pay by the hour", "hourly"])}
        onOptionsChange={onOptionsChange}
        descriptions
      />
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Add description to Pay by the hour",
      })
    );
    const opened = onOptionsChange.mock.calls[0][0] as FieldOption[];
    expect(opened[0]).toMatchObject({ value: "hourly", description: "" });

    rerender(
      <FieldOptionsEditor
        options={opened}
        onOptionsChange={onOptionsChange}
        descriptions
      />
    );
    const input = screen.getByRole("textbox", {
      name: "Description of Pay by the hour",
    });
    expect(input).toHaveAttribute(
      "placeholder",
      "A second line under the choice"
    );
    fireEvent.change(input, { target: { value: "Billed in 15-minute steps" } });
    const typed = onOptionsChange.mock.lastCall?.[0] as FieldOption[];
    expect(typed[0]).toMatchObject({
      label: "Pay by the hour",
      value: "hourly",
      description: "Billed in 15-minute steps",
    });
  });

  it("removes a description with its × button", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={[
          {
            id: "a",
            label: "Pay by the hour",
            value: "hourly",
            description: "Billed in 15-minute steps",
          },
        ]}
        onOptionsChange={onOptionsChange}
        descriptions
      />
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove the description of Pay by the hour",
      })
    );
    const next = onOptionsChange.mock.lastCall?.[0] as FieldOption[];
    expect(next[0]).toEqual({
      id: "a",
      label: "Pay by the hour",
      value: "hourly",
    });
  });

  it("carries descriptions on the plain pairs a surface stores", () => {
    expect(
      withOptionIds([
        { label: "Pay by the hour", value: "hourly", description: "Billed" },
        { label: "Fixed price", value: "fixed" },
      ])
    ).toEqual([
      {
        id: "opt_seed_0",
        label: "Pay by the hour",
        value: "hourly",
        description: "Billed",
      },
      { id: "opt_seed_1", label: "Fixed price", value: "fixed" },
    ]);
  });
});

describe("FieldOptionsEditor's option pictures (opt-in)", () => {
  it("offers none where the surface did not ask for them", () => {
    render(
      <FieldOptionsEditor
        options={optionsOf(["Red", "red"])}
        onOptionsChange={() => {}}
      />
    );
    expect(screen.getByDisplayValue("Red")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add image to Red" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Choose an icon/ })
    ).not.toBeInTheDocument();
  });

  it("adds an image to a choice from the media library", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={optionsOf(["Red", "red"])}
        onOptionsChange={onOptionsChange}
        pictures="images"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Add image to Red" }));
    // Images only.
    const pick = screen.getByRole("button", { name: "Pick m1" });
    expect(pick).toHaveAttribute("data-accept", "image/*");
    fireEvent.click(pick);
    const next = onOptionsChange.mock.lastCall?.[0] as FieldOption[];
    expect(next[0]).toMatchObject({ label: "Red", value: "red", image: "m1" });
  });

  it("keeps a file that isn't an image off the choice, and says so", () => {
    picked.mimeType = "video/mp4";
    try {
      const onOptionsChange = vi.fn();
      render(
        <FieldOptionsEditor
          options={optionsOf(["Red", "red"])}
          onOptionsChange={onOptionsChange}
          pictures="images"
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Add image to Red" }));
      fireEvent.click(screen.getByRole("button", { name: "Pick m1" }));
      expect(onOptionsChange).not.toHaveBeenCalled();
      expect(screen.getByText("Choose an image file.")).toBeInTheDocument();
    } finally {
      picked.mimeType = "image/png";
    }
  });

  it("shows a choice's image, and changes or removes it", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={[{ id: "a", label: "Red", value: "red", image: "m0" }]}
        onOptionsChange={onOptionsChange}
        pictures="images"
      />
    );
    // Drawn through the admin's own media route, as the library draws it.
    expect(
      document.querySelector('img[src$="/uploads/m0.webp"]')
    ).not.toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Change the image of Red" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Pick m1" }));
    expect(
      (onOptionsChange.mock.lastCall?.[0] as FieldOption[])[0]
    ).toMatchObject({ image: "m1" });
    fireEvent.click(
      screen.getByRole("button", { name: "Remove the image of Red" })
    );
    expect((onOptionsChange.mock.lastCall?.[0] as FieldOption[])[0]).toEqual({
      id: "a",
      label: "Red",
      value: "red",
    });
  });

  it("gives each choice an icon field where the surface asks for icons", () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={[
          { id: "a", label: "Milk", value: "milk", icon: "lucide:milk" },
          { id: "b", label: "Sugar", value: "sugar" },
        ]}
        onOptionsChange={onOptionsChange}
        pictures="icons"
      />
    );
    // One picker per choice, and a clear where one is chosen.
    expect(screen.getAllByRole("button", { name: /Icon of/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Clear icon" }));
    expect((onOptionsChange.mock.lastCall?.[0] as FieldOption[])[0]).toEqual({
      id: "a",
      label: "Milk",
      value: "milk",
    });
  });

  it("carries pictures on the plain pairs a surface stores", () => {
    expect(
      withOptionIds([
        { label: "Red", value: "red", image: "m1" },
        { label: "Milk", value: "milk", icon: "lucide:milk" },
      ])
    ).toEqual([
      { id: "opt_seed_0", label: "Red", value: "red", image: "m1" },
      { id: "opt_seed_1", label: "Milk", value: "milk", icon: "lucide:milk" },
    ]);
  });
});
