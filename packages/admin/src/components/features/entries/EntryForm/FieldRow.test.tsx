/**
 * What a row of fields owes the widest content any of them can hold: a box.
 *
 * Field rows lay their fields on proportional grid tracks (`100fr`,
 * `50fr 50fr`, …). A bare `Nfr` track is `minmax(auto, Nfr)`, and that
 * `auto` minimum is the item's min-content — which a Code field can make
 * enormous: CodeMirror renders its document with `white-space: pre`, so one
 * long unwrapped line contributes its full width, the track grows past the
 * form panel, and the editor's content paints outside the field's border.
 *
 * The row therefore zeroes every item's automatic minimum (`min-w-0`), the
 * same cure flexbox/grid layouts give any scroll-container child: the track
 * sizes to its proportional share alone, and the wide line scrolls inside
 * CodeMirror's own scroller instead of widening the page.
 *
 * Asserted on the row's class contract rather than on laid-out geometry —
 * jsdom does no track sizing — with the field mounted so the selector has
 * the real child it addresses.
 */
import { cleanup, render } from "@testing-library/react";
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it } from "vitest";

import type { CodeFieldConfig } from "nextly/config";

import { FieldRow } from "./FieldRow";

const codeField: CodeFieldConfig = {
  type: "code",
  name: "snippet",
  label: "Snippet",
};

/** A field the form never draws. */
const hiddenField: CodeFieldConfig = {
  type: "code",
  name: "bookkeeping",
  label: "Bookkeeping",
  admin: { hidden: true },
};

/** Mounts the row inside a real form context, as the entry form does. */
function RowHarness({ fields = [codeField] }: { fields?: CodeFieldConfig[] }) {
  const form = useForm();
  return (
    <FormProvider {...form}>
      <FieldRow fields={fields} />
    </FormProvider>
  );
}

function row(fields?: CodeFieldConfig[]) {
  return render(<RowHarness fields={fields} />);
}

describe("FieldRow", () => {
  it("gives each field a column with a zero minimum width, so content cannot widen the track", () => {
    const { container } = row();
    const column = container.querySelector<HTMLElement>(
      '[data-slot="field-row-column"]'
    );
    if (!column) throw new Error("field row column not found");
    // Both halves of the column contract, as one: the field spans its column
    // (!w-full) AND the column may shrink below its content's width (min-w-0)
    // — the second is what keeps a long code line inside the field's border.
    expect(column.className).toContain("[&>*]:!w-full");
    expect(column.className).toContain("min-w-0");
  });

  it("takes a row whose fields all draw nothing out of the layout", () => {
    // A hidden field draws nothing, so its column is empty, and a row with no
    // column holding anything is hidden rather than leaving the form's row
    // gap behind it.
    const grid = row([hiddenField]).container.querySelector<HTMLElement>(
      '[data-slot="field-row-columns"]'
    );
    if (!grid) throw new Error("field row grid not found");
    const columns = grid.querySelectorAll('[data-slot="field-row-column"]');
    expect(columns).toHaveLength(1);
    expect(columns[0]?.matches(":empty")).toBe(true);
    expect(grid.className).toContain(
      "[&:not(:has(>[data-slot=field-row-column]:not(:empty)))]:hidden"
    );
    cleanup();
    // The control: a row with a field drawn has a column holding it.
    const shown = row().container.querySelector(
      '[data-slot="field-row-column"]'
    );
    expect(shown?.matches(":empty")).toBe(false);
  });
});
