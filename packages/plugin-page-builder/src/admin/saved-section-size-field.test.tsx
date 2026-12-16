// @vitest-environment jsdom
/**
 * The Saved sections admin form's size, as an author meets it: "One block",
 * "A few blocks" and "A full-width band", never the stored values as names
 * and never "Section" or "Page". A row already stored as a page keeps its
 * size, shown as "A whole page", and saves unchanged; nothing new can take
 * it.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm, type FieldValues } from "react-hook-form";
import { afterEach, describe, expect, it } from "vitest";

const { SavedSectionSizeField } = await import("./saved-section-size-field");

afterEach(cleanup);

/** The form's values, as the last render saw them. */
let values: FieldValues = {};

function Form({ initial }: { initial: FieldValues }) {
  const form = useForm({ defaultValues: initial });
  values = form.watch();
  return <SavedSectionSizeField name="granularity" control={form.control} />;
}

/** The sizes shown, by their names. */
function shownSizes(): (string | null)[] {
  return screen
    .getAllByRole("radio")
    .map(
      radio =>
        document.querySelector(`label[for="${radio.id}"]`)?.textContent ?? null
    );
}

describe("a saved section's size in the admin form", () => {
  it("offers One block, A few blocks and A full-width band to a new row", () => {
    render(<Form initial={{ granularity: "" }} />);
    expect(shownSizes()).toEqual([
      "One block",
      "A few blocks",
      "A full-width band",
    ]);
    // Neither a stored value nor "Section" or "Page" as a size's name.
    expect(document.body.textContent).not.toMatch(
      /\b(?:element|group|section)\b/i
    );
    expect(document.body.textContent).not.toMatch(/\bPage\b/);
  });

  it("writes the stored value of the size chosen", async () => {
    render(<Form initial={{ granularity: "" }} />);
    await userEvent.click(
      screen.getByRole("radio", { name: "A full-width band" })
    );
    expect(values.granularity).toBe("section");
  });

  it("shows a row stored as a page as A whole page, and keeps it", () => {
    render(<Form initial={{ granularity: "page" }} />);
    expect(shownSizes()).toEqual([
      "One block",
      "A few blocks",
      "A full-width band",
      "A whole page",
    ]);
    expect(
      screen
        .getByRole("radio", { name: "A whole page" })
        .getAttribute("aria-checked")
    ).toBe("true");
    // Untouched, the row saves what it holds.
    expect(values.granularity).toBe("page");
  });

  it("offers A whole page to no other row", async () => {
    render(<Form initial={{ granularity: "group" }} />);
    expect(screen.queryByRole("radio", { name: "A whole page" })).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "One block" }));
    expect(values.granularity).toBe("element");
  });
});
