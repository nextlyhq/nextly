/**
 * Whether a save kept back part of a proposed value, judged from what the
 * save stored beside the value from before: a part the proposal changed
 * that comes back exactly as it was is refused, at a leaf or a container.
 */
import { describe, expect, it } from "vitest";

import { COMPONENT_META_KEYS } from "../../field-groups/services/field-group-utils";
import { savedKeptBack } from "../ai-contract";

describe("a part the proposal changed, stored as it was before", () => {
  it("is kept back at a leaf, at any depth, and in a list row matched by its id", () => {
    expect(savedKeptBack("new", "old", "old")).toBe(true);
    expect(
      savedKeptBack(
        { seo: { title: "new" } },
        { seo: { title: "old" } },
        {
          seo: { title: "old" },
        }
      )
    ).toBe(true);
    expect(
      savedKeptBack(
        [{ id: 2, label: "new" }],
        [
          { id: 1, label: "one" },
          { id: 2, label: "old" },
        ],
        [
          { id: 2, label: "old" },
          { id: 1, label: "one" },
        ]
      )
    ).toBe(true);
  });

  it("is kept back at a container the proposal clears or shrinks, stored whole as it was", () => {
    expect(savedKeptBack({}, { keep: "me" }, { keep: "me" })).toBe(true);
    expect(savedKeptBack([], [{ id: 1 }], [{ id: 1 }])).toBe(true);
    expect(savedKeptBack({ a: 1 }, { a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(
      savedKeptBack([{ id: 1 }], [{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])
    ).toBe(true);
  });

  it("judges a list of plain values as a whole, whatever order it is read or sorted in", () => {
    // Added to, and stored in another order: stored, not put back.
    expect(savedKeptBack(["x", "y"], ["y"], ["y", "x"])).toBe(false);
    // Reordered only, and sorted back: the same values, nothing changed.
    expect(savedKeptBack(["x", "y"], ["y", "x"], ["y", "x"])).toBe(false);
    // Cleared, and stored as it was: put back.
    expect(savedKeptBack([], ["old"], ["old"])).toBe(true);
    // Changed, and stored as it was in another order: put back.
    expect(savedKeptBack(["new"], ["a", "b"], ["b", "a"])).toBe(true);
  });

  it("is kept back where the proposal leaves a key out and the save put it back, beside a sibling it did change", () => {
    expect(
      savedKeptBack(
        { title: "new" },
        { title: "old", guarded: "keep" },
        { title: "new", guarded: "keep" }
      )
    ).toBe(true);
    // In a list row's group too.
    expect(
      savedKeptBack(
        [{ id: 1, part: { title: "new" } }],
        [{ id: 1, part: { title: "old", guarded: "keep" } }],
        [{ id: 1, part: { title: "new", guarded: "keep" } }]
      )
    ).toBe(true);
    // A key left out that the save cleared, as it stores a group as sent.
    expect(
      savedKeptBack(
        { title: "new" },
        { title: "old", note: "x" },
        { title: "new" }
      )
    ).toBe(false);
  });

  it("pairs rows sharing an id occurrence by occurrence", () => {
    // Stored exactly as proposed: nothing kept back.
    expect(
      savedKeptBack(
        [
          { id: 7, label: "old" },
          { id: 7, label: "new" },
        ],
        [
          { id: 7, label: "old" },
          { id: 7, label: "second" },
        ],
        [
          { id: 7, label: "old" },
          { id: 7, label: "new" },
        ]
      )
    ).toBe(false);
    // The second row's change put back, beside another row's change kept.
    expect(
      savedKeptBack(
        [
          { id: 7, label: "a" },
          { id: 7, label: "b2" },
          { id: 8, label: "c2" },
        ],
        [
          { id: 7, label: "a" },
          { id: 7, label: "b" },
          { id: 8, label: "c" },
        ],
        [
          { id: 7, label: "a" },
          { id: 7, label: "b" },
          { id: 8, label: "c2" },
        ]
      )
    ).toBe(true);
  });

  it("is kept back where the proposal drops a list row the save put back, beside a row it did change", () => {
    expect(
      savedKeptBack(
        [{ id: "b", label: "new" }],
        [
          { id: "a", label: "protected" },
          { id: "b", label: "old" },
        ],
        [
          { id: "a", label: "protected" },
          { id: "b", label: "new" },
        ]
      )
    ).toBe(true);
    // In a group's list too.
    expect(
      savedKeptBack(
        { rows: [{ id: "b", label: "new" }] },
        {
          rows: [
            { id: "a", label: "protected" },
            { id: "b", label: "old" },
          ],
        },
        {
          rows: [
            { id: "a", label: "protected" },
            { id: "b", label: "new" },
          ],
        }
      )
    ).toBe(true);
    // The control: a dropped row the save removed is not kept back.
    expect(
      savedKeptBack(
        [{ id: "b", label: "new" }],
        [
          { id: "a", label: "plain" },
          { id: "b", label: "old" },
        ],
        [{ id: "b", label: "new" }]
      )
    ).toBe(false);
  });

  it("counts no key a stored field-group instance carries of its own as one the proposal removed", () => {
    // A field-group instance reads back with its row's id and timestamps,
    // which a proposal never sends and the save keeps.
    expect(
      savedKeptBack(
        { label: "new label" },
        {
          id: "row-1",
          created_at: "2026-12-23T16:43:51.000Z",
          updated_at: "2026-12-23T16:43:51.000Z",
          label: "old label",
        },
        {
          id: "row-1",
          created_at: "2026-12-23T16:43:51.000Z",
          updated_at: "2026-12-23T16:43:51.000Z",
          label: "new label",
        }
      )
    ).toBe(false);
    // Every key core counts as an instance's own rather than authored data
    // (`COMPONENT_META_KEYS`), whatever its spelling, on an instance read
    // back in either spelling of its row's timestamps.
    const instances = [
      { id: "row-1", created_at: "t", updated_at: "t" },
      { id: "row-1", createdAt: "t", updatedAt: "t" },
    ];
    for (const instance of instances) {
      for (const key of COMPONENT_META_KEYS) {
        expect(
          savedKeptBack(
            { label: "new" },
            { ...instance, label: "old", [key]: "kept" },
            { ...instance, label: "new", [key]: "kept" }
          ),
          key
        ).toBe(false);
      }
    }
    // The control: an authored child left out and put back is still kept back.
    expect(
      savedKeptBack(
        { label: "new" },
        { label: "old", code: "kept" },
        { label: "new", code: "kept" }
      )
    ).toBe(true);
  });

  it("judges a date by its instant, never as an object with no keys", () => {
    // Changed, and stored as it was: put back.
    expect(
      savedKeptBack(
        new Date("2026-02-01"),
        new Date("2026-01-01"),
        new Date("2026-01-01")
      )
    ).toBe(true);
    // The control: stored at the proposed instant, as another object.
    expect(
      savedKeptBack(
        new Date("2026-02-01"),
        new Date("2026-01-01"),
        new Date("2026-02-01")
      )
    ).toBe(false);
  });

  it("counts rows sharing an id by how many the proposal sent, where one is dropped", () => {
    // One of two rows sharing an id dropped, and the other trimmed by a hook:
    // stored as the save should, nothing kept back.
    expect(
      savedKeptBack(
        [{ id: "same", label: " new " }],
        [
          { id: "same", label: "old" },
          { id: "same", label: "second" },
        ],
        [{ id: "same", label: "new" }]
      )
    ).toBe(false);
    // The dropped one put back: one more row with the id than sent.
    expect(
      savedKeptBack(
        [{ id: "same", label: " new " }],
        [
          { id: "same", label: "old" },
          { id: "same", label: "second" },
        ],
        [
          { id: "same", label: "new" },
          { id: "same", label: "second" },
        ]
      )
    ).toBe(true);
    // The control: both kept, both sent, nothing kept back.
    expect(
      savedKeptBack(
        [
          { id: "same", label: " new " },
          { id: "same", label: "second" },
        ],
        [
          { id: "same", label: "old" },
          { id: "same", label: "second" },
        ],
        [
          { id: "same", label: "new" },
          { id: "same", label: "second" },
        ]
      )
    ).toBe(false);
  });

  it("is kept back where the proposal empties a list and the save put a row back", () => {
    expect(
      savedKeptBack(
        [],
        [
          { id: "a", label: "protected" },
          { id: "b", label: "plain" },
        ],
        [{ id: "a", label: "protected" }]
      )
    ).toBe(true);
    // The control: the list stored empty, as proposed.
    expect(
      savedKeptBack(
        [],
        [
          { id: "a", label: "plain" },
          { id: "b", label: "plain" },
        ],
        []
      )
    ).toBe(false);
  });

  it("counts a field named like a store's own key as authored, outside a field-group instance", () => {
    // A plain group's own `createdAt` and `id`, left out and put back.
    expect(
      savedKeptBack(
        { title: "new" },
        { title: "old", createdAt: "authored" },
        { title: "new", createdAt: "authored" }
      )
    ).toBe(true);
    expect(
      savedKeptBack(
        { title: "new" },
        { title: "old", id: "authored" },
        { title: "new", id: "authored" }
      )
    ).toBe(true);
    // A list row's id is the store's: a row sent without it, paired by its
    // place, keeps nothing back.
    expect(
      savedKeptBack(
        [{ label: "new" }],
        [{ id: 1, label: "old" }],
        [{ id: 1, label: "new" }]
      )
    ).toBe(false);
  });

  it("is not kept back where the save stored the proposal, or a value of a hook's own", () => {
    expect(savedKeptBack("new", "old", "new")).toBe(false);
    expect(savedKeptBack("  new  ", "old", "new")).toBe(false);
    expect(savedKeptBack({}, { keep: "me" }, {})).toBe(false);
    expect(savedKeptBack([], [{ id: 1 }], [])).toBe(false);
    // A part the proposal didn't change counts for nothing.
    expect(savedKeptBack({ a: "same" }, { a: "same" }, { a: "same" })).toBe(
      false
    );
  });
});
