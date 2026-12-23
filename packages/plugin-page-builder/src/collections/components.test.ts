/**
 * A component's area hint is read as what the component is used as.
 *
 * The stored values stay `header`, `footer` and empty; only the words an
 * author reads change. Empty means the component suits anywhere on a page,
 * so the form's control offers "Anywhere" as a choice of its own beside
 * Header and Footer, and writes empty for it (`admin/components-list/
 * UseAsField`).
 *
 * @module collections/components.test
 */
import { describe, expect, it } from "vitest";

import { layoutAreaOptions } from "./areas";
import { componentsCollection, USE_AS_FIELD_COMPONENT } from "./components";

function areaField(): Record<string, unknown> {
  const field = componentsCollection().fields.find(
    each => "name" in each && each.name === "area"
  );
  if (field === undefined) throw new Error("expected an area field");
  return field as unknown as Record<string, unknown>;
}

describe("a component's area hint", () => {
  it('is labelled "Use as", storing Header and Footer, drawn by the control that offers Anywhere too', () => {
    const field = areaField();
    expect(field.label).toBe("Use as");
    expect(
      (field.options as { label: string }[]).map(option => option.label)
    ).toEqual(["Header", "Footer"]);
    expect(field.admin).toEqual({ component: USE_AS_FIELD_COMPONENT });
    expect(USE_AS_FIELD_COMPONENT).toBe(
      "@nextlyhq/plugin-page-builder/admin#UseAsField"
    );
  });

  it("keeps the stored values", () => {
    expect(layoutAreaOptions()).toEqual([
      { label: "Header", value: "header" },
      { label: "Footer", value: "footer" },
    ]);
  });
});
