/**
 * How a proposal is judged against the caller's own read of its field, row
 * by row for a list: the shapes here are as `fieldShapeOf` builds them from
 * a repeater whose rows declare an `id` of their own.
 */
import { describe, expect, it } from "vitest";

import { shownWithin, type ValueShape } from "./visibility";

const ONE: ValueShape = { kind: "value" };

/** A list's rows: an id, a visibility, and a secret read on public rows. */
const ROWS: ValueShape = {
  kind: "fields",
  children: new Map([
    ["id", ONE],
    ["visibility", ONE],
    ["secret", ONE],
  ]),
};

describe("a proposed list row, judged by the read's rows with its id", () => {
  it("is judged by what every row sharing its id shows, whichever comes last", () => {
    const privateRow = { id: 7, visibility: "private" };
    const publicRow = { id: 7, visibility: "public", secret: "open" };
    const leak = [{ id: 7, visibility: "private", secret: "restricted" }];
    // A repeater keeps the ids its rows declare, so two rows may share one:
    // a secret one of them leaves out is held back, in either order.
    expect(shownWithin(leak, [privateRow, publicRow], ROWS)).toBe(false);
    expect(shownWithin(leak, [publicRow, privateRow], ROWS)).toBe(false);
    // The control: the same row without that secret is shown.
    expect(
      shownWithin(
        [{ id: 7, visibility: "private" }],
        [privateRow, publicRow],
        ROWS
      )
    ).toBe(true);
  });

  it("is judged by its own row where one row alone holds its id", () => {
    const shown = [
      { id: 1, visibility: "public", secret: "open" },
      { id: 2, visibility: "private" },
    ];
    expect(
      shownWithin([{ id: 1, visibility: "public", secret: "new" }], shown, ROWS)
    ).toBe(true);
    expect(
      shownWithin(
        [{ id: 2, visibility: "private", secret: "leak" }],
        shown,
        ROWS
      )
    ).toBe(false);
  });
});

/** A list's rows, each holding a list of children, each child its secret. */
const PARENTS: ValueShape = {
  kind: "fields",
  children: new Map<string, ValueShape>([
    ["id", ONE],
    ["children", ROWS],
  ]),
};

describe("a proposed row with no id, holding a list of its own", () => {
  it("is shown only where each row of the read shows it, each judged alone", () => {
    // The second parent's child leaves its secret out: a child the first
    // parent shows lends nothing to the second.
    const shown = [
      {
        id: "a",
        children: [{ id: "x", visibility: "public", secret: "open" }],
      },
      { id: "b", children: [{ id: "y", visibility: "private" }] },
    ];
    expect(
      shownWithin(
        [
          {
            children: [{ id: "x", visibility: "public", secret: "restricted" }],
          },
        ],
        shown,
        PARENTS
      )
    ).toBe(false);
    // The control: the child shown with its secret under both parents.
    expect(
      shownWithin(
        [{ children: [{ id: "x", visibility: "public", secret: "new" }] }],
        [
          {
            id: "a",
            children: [{ id: "x", visibility: "public", secret: "open" }],
          },
          {
            id: "b",
            children: [{ id: "x", visibility: "public", secret: "open" }],
          },
        ],
        PARENTS
      )
    ).toBe(true);
  });

  it("is judged the same two lists down", () => {
    const DEEP: ValueShape = {
      kind: "fields",
      children: new Map<string, ValueShape>([
        ["id", ONE],
        ["parents", PARENTS],
      ]),
    };
    const shown = [
      {
        id: "top",
        parents: [
          {
            id: "a",
            children: [{ id: "x", visibility: "public", secret: "open" }],
          },
          { id: "b", children: [{ id: "y", visibility: "private" }] },
        ],
      },
    ];
    expect(
      shownWithin(
        [
          {
            id: "top",
            parents: [
              {
                children: [
                  { id: "x", visibility: "public", secret: "restricted" },
                ],
              },
            ],
          },
        ],
        shown,
        DEEP
      )
    ).toBe(false);
  });
});
