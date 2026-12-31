/**
 * The options editor's two opt-ins for a form's choices: the default marked
 * on its own row, and the stored values tucked behind a "Show values" switch.
 * A surface that asks for neither (a collection's select) is unchanged.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { FieldOptionsEditor, type FieldOption } from "./FieldOptionsEditor";

const OPTIONS: FieldOption[] = [
  { id: "a", label: "North", value: "north" },
  { id: "b", label: "South", value: "south" },
];

describe("the default, marked on its option's row", () => {
  it("marks the one default of a one-choice field, and moves it on a click", async () => {
    const onDefaultsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={OPTIONS}
        onOptionsChange={() => {}}
        defaults={{ several: false, chosen: ["south"], onDefaultsChange }}
      />
    );
    const north = screen.getByRole("radio", { name: "Make North the default" });
    const south = screen.getByRole("radio", { name: "Make South the default" });
    expect(south).toBeChecked();
    expect(north).not.toBeChecked();

    await userEvent.click(north);
    expect(onDefaultsChange).toHaveBeenCalledWith(["north"]);
  });

  it("ticks several defaults where the field takes several", async () => {
    const onDefaultsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={OPTIONS}
        onOptionsChange={() => {}}
        defaults={{ several: true, chosen: ["north"], onDefaultsChange }}
      />
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Make South a default" })
    );
    expect(onDefaultsChange).toHaveBeenCalledWith(["north", "south"]);
  });

  it("clears the default with one button, shown only while one is set", async () => {
    const onDefaultsChange = vi.fn();
    const { rerender } = render(
      <FieldOptionsEditor
        options={OPTIONS}
        onOptionsChange={() => {}}
        defaults={{ several: false, chosen: [], onDefaultsChange }}
      />
    );
    expect(screen.queryByRole("button", { name: "Clear default" })).toBeNull();
    rerender(
      <FieldOptionsEditor
        options={OPTIONS}
        onOptionsChange={() => {}}
        defaults={{ several: false, chosen: ["north"], onDefaultsChange }}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Clear default" })
    );
    expect(onDefaultsChange).toHaveBeenCalledWith([]);
  });

  it("can't make an option with no value yet the default", () => {
    render(
      <FieldOptionsEditor
        options={[...OPTIONS, { id: "c", label: "", value: "" }]}
        onOptionsChange={() => {}}
        defaults={{ several: false, chosen: [], onDefaultsChange: vi.fn() }}
      />
    );
    expect(
      screen.getByRole("radio", { name: "Make option the default" })
    ).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: "Make North the default" })
    ).toBeEnabled();
  });

  it("draws no marker where the surface does not ask for one", () => {
    render(<FieldOptionsEditor options={OPTIONS} onOptionsChange={() => {}} />);
    // Must-be-found: the rows are drawn.
    expect(screen.getByDisplayValue("North")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("Show values", () => {
  it("keeps the values out of sight until the switch is on", async () => {
    render(
      <FieldOptionsEditor
        options={OPTIONS}
        onOptionsChange={() => {}}
        valuesSwitch
      />
    );
    // Must-be-found: the labels are drawn.
    expect(screen.getByDisplayValue("North")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("north")).toBeNull();

    await userEvent.click(screen.getByRole("switch", { name: "Show values" }));
    expect(screen.getByDisplayValue("north")).toBeInTheDocument();
  });

  it("starts on when a value is not the one its label would give", () => {
    render(
      <FieldOptionsEditor
        options={[{ id: "a", label: "North", value: "N-01" }]}
        onOptionsChange={() => {}}
        valuesSwitch
      />
    );
    expect(screen.getByRole("switch", { name: "Show values" })).toBeChecked();
    expect(screen.getByDisplayValue("N-01")).toBeInTheDocument();
  });

  it("keeps colliding values in sight", () => {
    render(
      <FieldOptionsEditor
        options={[
          { id: "a", label: "North", value: "north" },
          { id: "b", label: "North", value: "north" },
        ]}
        onOptionsChange={() => {}}
        valuesSwitch
      />
    );
    expect(screen.getAllByDisplayValue("north")).toHaveLength(2);
    expect(screen.getByRole("switch", { name: "Show values" })).toBeDisabled();
  });

  it("shows values as always where the surface does not ask for the switch", () => {
    render(<FieldOptionsEditor options={OPTIONS} onOptionsChange={() => {}} />);
    expect(screen.getByDisplayValue("north")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
