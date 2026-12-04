/**
 * The options editor's opt-in for a shuffled list: a "Keep in place" box on
 * each option's row, so a choice holds its place while the others move. A
 * surface that doesn't ask for it (a collection's select, or a form's list
 * that isn't shuffled) is unchanged.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  FieldOptionsEditor,
  withOptionIds,
  type FieldOption,
} from "./FieldOptionsEditor";

const OPTIONS: FieldOption[] = [
  { id: "a", label: "North", value: "north" },
  { id: "b", label: "None of these", value: "none", keepInPlace: true },
];

describe("keeping an option in place", () => {
  it("offers a box on each row, named by its option, ticked where kept", () => {
    render(
      <FieldOptionsEditor
        options={OPTIONS}
        onOptionsChange={() => {}}
        keepInPlace
      />
    );
    expect(
      screen.getByRole("checkbox", { name: "Keep in place: North" })
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Keep in place: None of these" })
    ).toBeChecked();
    // The words are visible beside the box, not only in its name.
    expect(screen.getAllByText("Keep in place")).toHaveLength(2);
  });

  it("keeps an option in place on a tick, and stores nothing once unticked", async () => {
    const onOptionsChange = vi.fn();
    render(
      <FieldOptionsEditor
        options={OPTIONS}
        onOptionsChange={onOptionsChange}
        keepInPlace
      />
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Keep in place: North" })
    );
    expect(onOptionsChange).toHaveBeenLastCalledWith([
      { id: "a", label: "North", value: "north", keepInPlace: true },
      OPTIONS[1],
    ]);
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Keep in place: None of these" })
    );
    // Off is no key at all, as an option saved before the setting is.
    expect(onOptionsChange).toHaveBeenLastCalledWith([
      OPTIONS[0],
      { id: "b", label: "None of these", value: "none" },
    ]);
  });

  it("can't be changed on a read-only surface", () => {
    render(
      <FieldOptionsEditor
        options={OPTIONS}
        onOptionsChange={() => {}}
        keepInPlace
        disabled
      />
    );
    expect(
      screen.getByRole("checkbox", { name: "Keep in place: North" })
    ).toBeDisabled();
  });

  it("offers nothing where the surface doesn't ask, the option's place kept", () => {
    render(<FieldOptionsEditor options={OPTIONS} onOptionsChange={() => {}} />);
    // Must-be-found: the rows are drawn.
    expect(
      screen.getAllByRole("textbox", { name: "Option label" })
    ).toHaveLength(2);
    expect(screen.queryByText("Keep in place")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("carries an option kept in place on the plain pairs a surface stores", () => {
    expect(
      withOptionIds([
        { label: "North", value: "north" },
        { label: "None", value: "none", keepInPlace: true },
      ])
    ).toEqual([
      { id: "opt_seed_0", label: "North", value: "north" },
      { id: "opt_seed_1", label: "None", value: "none", keepInPlace: true },
    ]);
  });
});
