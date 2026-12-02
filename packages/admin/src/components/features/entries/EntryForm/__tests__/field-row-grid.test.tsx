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

import { FieldRowGrid } from "../FieldRow";

/** A field as the entry form's wrapper draws it: with its own width class. */
const Field = ({ name }: { name: string }) => (
  <div data-field={name} className="w-1/2">
    {name}
  </div>
);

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
    // Each field is a direct child, the child the full-width override
    // reaches, so its own w-1/2 never halves its column again.
    for (const name of ["first", "last"]) {
      expect(
        container.querySelector(`[data-field="${name}"]`)?.parentElement
      ).toBe(columns);
    }
    expect(columns.className).toContain("[&>*]:!w-full");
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

  it("stacks its fields until the row is 640 px wide, measured on the row, not the window", () => {
    const { container } = render(
      <FieldRowGrid weights={[50, 50]}>
        <Field name="a" />
        <Field name="b" />
      </FieldRowGrid>
    );
    const row = container.querySelector('[data-slot="field-row"]');
    expect(row?.className).toContain("@container/field-row");
    const columns = columnsOf(container);
    expect(columns.className).toContain("grid-cols-1");
    expect(columns.className).toContain(
      "@min-[640px]/field-row:[grid-template-columns:var(--field-row-columns)]"
    );
  });
});
