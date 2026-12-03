// @vitest-environment jsdom

/**
 * The list the inspector's pickers choose from: by default a search keeps
 * the entries whose words hold it, and a picker that matches by more than
 * the words on a row hands the list its own filter.
 *
 * @module choice-list.test
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ChoiceList, type ListedChoice } from "./choice-list";

afterEach(cleanup);

beforeAll(() => {
  window.Element.prototype.scrollIntoView = function scrollIntoView(): void {};
});

const CHOICES: readonly ListedChoice[] = [
  { key: "a", label: "Paper" },
  { key: "b", label: "Ink" },
  { key: "c", label: "Paperclip" },
];

const rows = (): string[] =>
  within(screen.getByRole("listbox", { name: "Things" }))
    .queryAllByRole("option")
    .map(row => row.textContent ?? "");

const search = (text: string): void => {
  fireEvent.change(screen.getByRole("combobox", { name: "Search things" }), {
    target: { value: text },
  });
};

function List(
  props: Partial<React.ComponentProps<typeof ChoiceList<ListedChoice>>>
): React.JSX.Element {
  return (
    <ChoiceList
      choices={CHOICES}
      currentKey={undefined}
      onPick={() => undefined}
      label="Things"
      searchLabel="Search things"
      noMatch="Nothing matches."
      searchFrom={0}
      {...props}
    />
  );
}

describe("a choice list's search", () => {
  it("keeps the entries whose words hold it, without a filter of its own", () => {
    render(<List />);
    search("paper");
    expect(rows()).toEqual(["Paper", "Paperclip"]);
  });

  it("shows what a picker's own filter answers, in its order, rows of its own included", () => {
    const filter = vi.fn((choices: readonly ListedChoice[], query: string) =>
      query === ""
        ? choices
        : [{ key: "use", label: `Use ${query}` }, ...choices.slice(1, 2)]
    );
    render(<List search={{ filter }} />);
    expect(rows()).toEqual(["Paper", "Ink", "Paperclip"]);
    search("white");
    expect(rows()).toEqual(["Use white", "Ink"]);
    expect(filter).toHaveBeenLastCalledWith(CHOICES, "white");
  });

  it("picks a row the filter added with Enter, as any other", () => {
    const onPick = vi.fn();
    render(
      <List
        onPick={onPick}
        search={{
          filter: (choices, query) =>
            query === "" ? choices : [{ key: "use", label: "Use it" }],
        }}
      />
    );
    search("x");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith({ key: "use", label: "Use it" });
  });

  it("says each change of the search", () => {
    const onQuery = vi.fn();
    render(<List search={{ onQuery }} />);
    search("pa");
    search("");
    expect(onQuery.mock.calls).toEqual([["pa"], [""]]);
  });
});
