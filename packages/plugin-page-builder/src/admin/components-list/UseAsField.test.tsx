// @vitest-environment jsdom
/**
 * A component's "Use as": Anywhere, Header or Footer, each one a choice in
 * the menu, so a component set to Header can be set back to Anywhere. The
 * stored values stay `header`, `footer` and empty for Anywhere.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useForm, type FieldValues } from "react-hook-form";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { UseAsField } from "./UseAsField";

let values: () => FieldValues = () => ({});

beforeAll(() => {
  // Radix Select measures and captures the pointer; jsdom does neither.
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture = () => false;
  proto.releasePointerCapture = () => {};
  proto.scrollIntoView = () => {};
});

afterEach(cleanup);

function Form({
  area,
  readOnly = false,
}: {
  area: unknown;
  readOnly?: boolean;
}) {
  const form = useForm({ defaultValues: { area } });
  values = form.getValues;
  return (
    <UseAsField
      name="area"
      control={form.control}
      field={{ label: "Use as" }}
      readOnly={readOnly}
    />
  );
}

async function choose(option: string): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Use as" }), {
      key: "Enter",
    });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("option", { name: option }));
  });
}

describe("a component's Use as", () => {
  it("offers Anywhere, Header and Footer as choices", async () => {
    render(<Form area={null} />);
    const trigger = screen.getByRole("combobox", { name: "Use as" });
    expect(trigger.textContent).toBe("Anywhere");
    await act(async () => {
      fireEvent.keyDown(trigger, { key: "Enter" });
    });
    expect(screen.getAllByRole("option").map(o => o.textContent)).toEqual([
      "Anywhere",
      "Header",
      "Footer",
    ]);
  });

  it("sets Header, then back to Anywhere", async () => {
    render(<Form area="" />);
    await choose("Header");
    expect(values().area).toBe("header");
    expect(screen.getByRole("combobox", { name: "Use as" }).textContent).toBe(
      "Header"
    );
    await choose("Anywhere");
    // Anywhere is stored as it always was: empty.
    expect(values().area).toBe("");
    expect(screen.getByRole("combobox", { name: "Use as" }).textContent).toBe(
      "Anywhere"
    );
  });

  it("shows a stored footer as Footer", () => {
    render(<Form area="footer" />);
    expect(screen.getByRole("combobox", { name: "Use as" }).textContent).toBe(
      "Footer"
    );
  });

  it("can't be changed on a document being read", () => {
    render(<Form area="header" readOnly />);
    expect(
      (screen.getByRole("combobox", { name: "Use as" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });
});
