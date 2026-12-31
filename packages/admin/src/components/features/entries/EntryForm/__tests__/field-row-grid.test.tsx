/**
 * One row of a form's fields: each field a column of the row itself, so its
 * own width setting is overridden once and a half-width field is half the row
 * at any depth; and the row its own container, stacking every field while it
 * is narrower than 640 px.
 *
 * A page here has no layout, so these hold the structure that makes both
 * true: the columns the row is given, the field as the grid's direct child
 * (the child the full-width override reaches), and the container query.
 *
 * @module components/features/entries/EntryForm/__tests__/field-row-grid.test
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  ALWAYS_AT_WIDTHS,
  ENTRY_FORM_CONTAINER,
  FieldRowGrid,
} from "../FieldRow";

/** A field as the entry form's wrapper draws it: with its own width class. */
const Field = ({ name }: { name: string }) => (
  <div data-field={name} className="w-1/2">
    {name}
  </div>
);

/** A field that draws nothing: hidden, or its condition unmet. */
const DrawsNothing = () => null;

function columnsOf(container: HTMLElement): HTMLElement {
  const columns = container.querySelector<HTMLElement>(
    '[data-slot="field-row-columns"]'
  );
  if (!columns) throw new Error("no row columns drawn");
  return columns;
}

describe("FieldRowGrid", () => {
  it("gives each field its share of the row, as columns of the row itself", () => {
    const { container } = render(
      <FieldRowGrid weights={[50, 50]}>
        <Field name="first" />
        <Field name="last" />
      </FieldRowGrid>
    );
    const columns = columnsOf(container);
    expect(columns.style.getPropertyValue("--field-row-columns")).toBe(
      "50fr 50fr"
    );
    // Each field is the direct child of its own column, the child the
    // full-width override reaches, so its own w-1/2 never halves its column.
    for (const name of ["first", "last"]) {
      const column = container.querySelector(
        `[data-field="${name}"]`
      )?.parentElement;
      expect(column).toHaveAttribute("data-slot", "field-row-column");
      expect(column?.className).toContain("[&>*]:!w-full");
      expect(column?.parentElement).toBe(columns);
    }
  });

  it("leaves the rest of a row that is not full empty", () => {
    const { container } = render(
      <FieldRowGrid weights={[50]}>
        <Field name="only" />
      </FieldRowGrid>
    );
    expect(
      columnsOf(container).style.getPropertyValue("--field-row-columns")
    ).toBe("50fr 50fr");
  });

  it("keeps a column for a field that draws nothing, so the next field keeps its width", () => {
    const { container } = render(
      <FieldRowGrid weights={[66, 33]}>
        <DrawsNothing />
        <Field name="narrow" />
      </FieldRowGrid>
    );
    const columns = columnsOf(container);
    const drawn = columns.querySelectorAll('[data-slot="field-row-column"]');
    expect(drawn).toHaveLength(2);
    expect(drawn[0]?.matches(":empty")).toBe(true);
    // The narrow field stays in the second, 33-wide column.
    expect(drawn[1]?.querySelector('[data-field="narrow"]')).not.toBeNull();
  });

  it("stacks its fields until the form is 640 px wide, measured on the form, not the window or the row", () => {
    const { container } = render(
      <FieldRowGrid weights={[50, 50]}>
        <Field name="a" />
        <Field name="b" />
      </FieldRowGrid>
    );
    expect(ENTRY_FORM_CONTAINER).toBe("@container/entry-form");
    const columns = columnsOf(container);
    expect(columns.className).toContain("grid-cols-1");
    expect(columns.className).toContain(
      "@min-[640px]/entry-form:[grid-template-columns:var(--field-row-columns)]"
    );
  });

  it("keeps its fields at their widths inside a container marked always-at-widths, however narrow", () => {
    const { container } = render(
      <div {...ALWAYS_AT_WIDTHS}>
        <FieldRowGrid weights={[50, 50]}>
          <Field name="a" />
          <Field name="b" />
        </FieldRowGrid>
      </div>
    );
    expect(ALWAYS_AT_WIDTHS).toEqual({ "data-form-widths": "always" });
    expect(columnsOf(container).className).toContain(
      "[[data-form-widths=always]_&]:[grid-template-columns:var(--field-row-columns)]"
    );
  });

  it("takes an empty column out of a stacked row, so it leaves no gap, and keeps it while side by side", () => {
    const { container } = render(
      <FieldRowGrid weights={[50, 50]}>
        <DrawsNothing />
        <Field name="shown" />
      </FieldRowGrid>
    );
    const empty = columnsOf(container).querySelector(
      '[data-slot="field-row-column"]:empty'
    );
    expect(empty).not.toBeNull();
    expect(empty?.className).toContain("empty:hidden");
    expect(empty?.className).toContain("@min-[640px]/entry-form:empty:block");
    expect(empty?.className).toContain(
      "[[data-form-widths=always]_&]:empty:block"
    );
  });
});
