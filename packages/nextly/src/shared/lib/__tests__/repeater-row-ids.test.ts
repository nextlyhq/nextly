/**
 * The ids a write gives repeater rows: kept where the writer sent one, and
 * otherwise kept from the stored row only where the match is unambiguous, so
 * an id never moves to another row.
 */
import { describe, expect, it } from "vitest";

import { NO_FIELD_GROUPS, type FieldGroupReach } from "../password-fields";
import {
  assignRepeaterRowIds,
  heldRowIdsOf,
  reachesRepeaterField,
} from "../repeater-row-ids";

/** A deterministic id maker, so a fresh id is told apart from a kept one. */
function counter(): () => string {
  let next = 0;
  return () => `new-${++next}`;
}

const LINES = [
  {
    name: "lines",
    type: "repeater",
    fields: [{ name: "label", type: "text" }],
  },
];

type Row = Record<string, unknown>;

function rowsOf(data: Record<string, unknown>, name = "lines"): Row[] {
  return data[name] as Row[];
}

describe("assignRepeaterRowIds", () => {
  it("keeps an id the writer sent", () => {
    const data = { lines: [{ id: "a", label: "x" }] };
    assignRepeaterRowIds(data, undefined, LINES, NO_FIELD_GROUPS, {
      newId: counter(),
    });
    expect(rowsOf(data)[0]?.id).toBe("a");
  });

  it("leaves an authored id field as it is, and gives its rows no system id", () => {
    // The schema declares `id` itself (through a layout container, too), so
    // the value is the author's: a number, a repeat or none stays so.
    const authored = [
      {
        name: "codes",
        type: "repeater",
        fields: [
          { type: "row", fields: [{ name: "id", type: "number" }] },
          {
            name: "lines",
            type: "repeater",
            fields: [{ name: "label", type: "text" }],
          },
        ],
      },
    ];
    const data = {
      codes: [
        { id: 7, lines: [{ label: "x" }] },
        { id: 7, lines: [] },
        { lines: [] },
      ],
    };
    assignRepeaterRowIds(data, undefined, authored, NO_FIELD_GROUPS, {
      newId: counter(),
    });
    const codes = rowsOf(data, "codes");
    expect(codes.map(row => row.id)).toEqual([7, 7, undefined]);
    // What a row holds is still given ids.
    expect((codes[0]?.lines as Row[])[0]?.id).toBe("new-1");
  });

  it("tells rows apart by an authored id inside a group, as by any value", () => {
    // Only the system's row ids are set aside: two rows told apart only by
    // a group's own `id` field are different rows, and swapping them gives
    // neither the other's stored id.
    const tagged = [
      {
        name: "lines",
        type: "repeater",
        fields: [
          {
            name: "meta",
            type: "group",
            fields: [{ name: "id", type: "text" }],
          },
        ],
      },
    ];
    const stored = {
      lines: [
        { id: "a", meta: { id: "x" } },
        { id: "b", meta: { id: "y" } },
      ],
    };
    const data = { lines: [{ meta: { id: "y" } }, { meta: { id: "x" } }] };
    assignRepeaterRowIds(data, stored, tagged, NO_FIELD_GROUPS, {
      newId: counter(),
    });
    expect(rowsOf(data).map(row => row.id)).toEqual(["new-1", "new-2"]);
    // Unswapped, each keeps its own.
    const same = { lines: [{ meta: { id: "x" } }, { meta: { id: "y" } }] };
    assignRepeaterRowIds(same, stored, tagged, NO_FIELD_GROUPS, {
      newId: counter(),
    });
    expect(rowsOf(same).map(row => row.id)).toEqual(["a", "b"]);
  });

  it("gives a fresh id to every row without one on a create", () => {
    const data = { lines: [{ label: "x" }, { label: "y" }] };
    assignRepeaterRowIds(data, undefined, LINES, NO_FIELD_GROUPS, {
      newId: counter(),
    });
    expect(rowsOf(data).map(row => row.id)).toEqual(["new-1", "new-2"]);
  });

  it("gives a fresh id to a row repeating an id the list already carries", () => {
    const data = {
      lines: [
        { id: "a", label: "x" },
        { id: "a", label: "x" },
      ],
    };
    assignRepeaterRowIds(
      data,
      { lines: [{ id: "a", label: "x" }] },
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(rowsOf(data).map(row => row.id)).toEqual(["a", "new-1"]);
  });

  it("keeps the stored id of an unchanged row sent without one, at its own index", () => {
    const data = { lines: [{ label: "x" }, { label: "y" }] };
    assignRepeaterRowIds(
      data,
      {
        lines: [
          { id: "a", label: "x" },
          { id: "b", label: "y" },
        ],
      },
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(rowsOf(data).map(row => row.id)).toEqual(["a", "b"]);
  });

  it("never moves an id to another row when rows sent without ids are reordered", () => {
    // Pairing by position would hand `y` the id of `x`: each moved row gets a
    // fresh id instead.
    const data = { lines: [{ label: "y" }, { label: "x" }] };
    assignRepeaterRowIds(
      data,
      {
        lines: [
          { id: "a", label: "x" },
          { id: "b", label: "y" },
        ],
      },
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(rowsOf(data)).toEqual([
      { id: "new-1", label: "y" },
      { id: "new-2", label: "x" },
    ]);
  });

  it("follows the rows when they are reordered with their ids", () => {
    const data = {
      lines: [
        { id: "b", label: "y" },
        { id: "a", label: "x" },
      ],
    };
    assignRepeaterRowIds(
      data,
      {
        lines: [
          { id: "a", label: "x" },
          { id: "b", label: "y" },
        ],
      },
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(rowsOf(data).map(row => row.id)).toEqual(["b", "a"]);
  });

  it("gives a fresh id to an edited row sent without one", () => {
    const data = { lines: [{ label: "x, edited" }] };
    assignRepeaterRowIds(
      data,
      { lines: [{ id: "a", label: "x" }] },
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(rowsOf(data)[0]?.id).toBe("new-1");
  });

  it("gives a fresh id to a row inserted ahead of the stored rows without ids", () => {
    // The new row sits where `x` was and differs from it; `x` moved down a
    // place, so neither keeps `a`.
    const data = { lines: [{ label: "new" }, { label: "x" }] };
    assignRepeaterRowIds(
      data,
      { lines: [{ id: "a", label: "x" }] },
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(rowsOf(data).map(row => row.id)).toEqual(["new-1", "new-2"]);
  });

  it("refuses a row whose id holds half of a surrogate pair, naming the row", () => {
    const data = { lines: [{ id: "\ud800x", label: "x" }] };
    expect(() =>
      assignRepeaterRowIds(data, undefined, LINES, NO_FIELD_GROUPS, {
        newId: counter(),
      })
    ).toThrow(
      expect.objectContaining({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [
            expect.objectContaining({
              code: "ROW_ID_INVALID",
              path: "lines[0]",
            }),
          ],
        },
      })
    );
  });

  it("keeps a stored row's id holding half of a surrogate pair, sent back as it was read", () => {
    // The system's own id, saved before such ids were refused: refusing it would block every save,
    // publish and restore of the entry.
    const data = { lines: [{ id: "\ud800x", label: "edited" }] };
    assignRepeaterRowIds(
      data,
      { lines: [{ id: "\ud800x", label: "x" }] },
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(rowsOf(data)[0]?.id).toBe("\ud800x");
  });

  it("refuses such an id the stored list does not carry, naming the row", () => {
    const data = { lines: [{ id: "ok" }, { id: "\udc00", label: "x" }] };
    expect(() =>
      assignRepeaterRowIds(
        data,
        { lines: [{ id: "ok" }, { id: "\ud800x" }] },
        LINES,
        NO_FIELD_GROUPS,
        { newId: counter() }
      )
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [
            expect.objectContaining({
              code: "ROW_ID_INVALID",
              path: "lines[1]",
            }),
          ],
        },
      })
    );
  });

  it("refuses a new id holding a control character, and keeps a stored one", () => {
    for (const id of [
      "a\u0000a",
      "tab\there",
      "bell\u0007",
      "del\u007F",
      "c1\u0085",
    ]) {
      expect(() =>
        assignRepeaterRowIds(
          { lines: [{ id, label: "x" }] },
          { lines: [{ id: "other", label: "x" }] },
          LINES,
          NO_FIELD_GROUPS,
          { newId: counter() }
        )
      ).toThrow(
        expect.objectContaining({
          publicData: {
            errors: [
              expect.objectContaining({
                code: "ROW_ID_INVALID",
                path: "lines[0]",
              }),
            ],
          },
        })
      );
      const kept = { lines: [{ id, label: "edited" }] };
      assignRepeaterRowIds(
        kept,
        { lines: [{ id, label: "x" }] },
        LINES,
        NO_FIELD_GROUPS,
        { newId: counter() }
      );
      expect(rowsOf(kept)[0]?.id).toBe(id);
    }
  });

  it("keeps a stored such id the list at the row's place does not hold, as one held elsewhere in the value", () => {
    // Rows that declare their own `id` pair by place, so reordering them puts a nested row beside
    // another parent's stored list; a parent without an id that gets a fresh one loses its own.
    const authored = [
      {
        name: "codes",
        type: "repeater",
        fields: [
          { name: "id", type: "number" },
          {
            name: "lines",
            type: "repeater",
            fields: [{ name: "label", type: "text" }],
          },
        ],
      },
    ];
    const data = {
      codes: [
        { id: 2, lines: [] },
        { id: 1, lines: [{ id: "x\u0007", label: "kept" }] },
      ],
    };
    assignRepeaterRowIds(
      data,
      {
        codes: [
          { id: 1, lines: [{ id: "x\u0007", label: "kept" }] },
          { id: 2, lines: [] },
        ],
      },
      authored,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(
      (data.codes[1] as { lines: Array<{ id: unknown }> }).lines[0]?.id
    ).toBe("x\u0007");
    const nested = [
      {
        name: "lines",
        type: "repeater",
        fields: [
          {
            name: "items",
            type: "repeater",
            fields: [{ name: "text", type: "text" }],
          },
        ],
      },
    ];
    const value = { lines: [{ items: [{ id: "bad\u0001", text: "one" }] }] };
    assignRepeaterRowIds(
      value,
      { lines: [{ items: [{ id: "bad\u0001", text: "one" }] }] },
      nested,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(
      (value.lines[0] as { items: Array<{ id: unknown }> }).items[0]?.id
    ).toBe("bad\u0001");
  });

  it("keeps such an id a held change being published carries (`alsoHeld`), its field groups' rows too", () => {
    // A field group placed on the document is held inline in the held change: its rows count.
    const box = [
      {
        name: "lines",
        type: "repeater",
        fields: [{ name: "label", type: "text" }],
      },
    ];
    const fields = [
      ...LINES,
      { name: "box", type: "component", component: "box" },
    ];
    const held = heldRowIdsOf(
      { lines: [], box: { id: "instance", lines: [{ id: "y\u0007" }] } },
      fields,
      slug => (slug === "box" ? box : undefined)
    );
    const data = { lines: [{ id: "y\u0007", label: "held" }] };
    assignRepeaterRowIds(data, { lines: [] }, LINES, NO_FIELD_GROUPS, {
      newId: counter(),
      alsoHeld: held,
    });
    expect(rowsOf(data)[0]?.id).toBe("y\u0007");
  });

  it("refuses such an id a JSON value or a text holds, which no row of the stored value carries", () => {
    // Content, not a row: a writer may put any `id` in it, so it vouches for no row's id.
    const fields = [
      ...LINES,
      { name: "payload", type: "json" },
      { name: "note", type: "text" },
    ];
    for (const stored of [
      { lines: [], payload: { rows: [{ id: "x\u0007" }] } },
      { lines: [], note: JSON.stringify({ id: "x\u0007" }) },
    ]) {
      expect(() =>
        assignRepeaterRowIds(
          { lines: [{ id: "x\u0007", label: "new" }] },
          stored,
          fields,
          NO_FIELD_GROUPS,
          { newId: counter() }
        )
      ).toThrow(
        expect.objectContaining({
          publicData: {
            errors: [
              expect.objectContaining({
                code: "ROW_ID_INVALID",
                path: "lines[0]",
              }),
            ],
          },
        })
      );
    }
  });

  it("gives such an id a fresh one in a copy (`renew`), and leaves a JSON value's as it is", () => {
    const fields = [...LINES, { name: "payload", type: "json" }];
    const data = {
      lines: [
        { id: "x\u0007", label: "copied" },
        { id: "ok", label: "kept" },
      ],
      payload: [{ id: "x\u0007" }],
    };
    assignRepeaterRowIds(data, undefined, fields, NO_FIELD_GROUPS, {
      newId: counter(),
      malformedIds: "renew",
    });
    expect(rowsOf(data).map(row => row.id)).toEqual(["new-1", "ok"]);
    expect(data.payload).toEqual([{ id: "x\u0007" }]);
  });

  it("keeps every such id on a restore or a field rewrite", () => {
    const data = { lines: [{ id: "\ud800x", label: "x" }] };
    assignRepeaterRowIds(data, undefined, LINES, NO_FIELD_GROUPS, {
      newId: counter(),
      malformedIds: "keep",
    });
    expect(rowsOf(data)[0]?.id).toBe("\ud800x");
  });

  it("asks only of rows: a JSON value's list holding such an id is the JSON's own", () => {
    const fields = [...LINES, { name: "payload", type: "json" }];
    const data = { payload: [{ id: "\ud800x" }], lines: [{ label: "x" }] };
    assignRepeaterRowIds(data, undefined, fields, NO_FIELD_GROUPS, {
      newId: counter(),
    });
    expect(data.payload).toEqual([{ id: "\ud800x" }]);
  });

  it("names the row inside a group's repeater by its path", () => {
    const fields = [{ name: "box", type: "group", fields: LINES }];
    const data = { box: { lines: [{ id: "\ud800x" }] } };
    expect(() =>
      assignRepeaterRowIds(data, undefined, fields, NO_FIELD_GROUPS, {
        newId: counter(),
      })
    ).toThrow(
      expect.objectContaining({
        publicData: {
          errors: [expect.objectContaining({ path: "box.lines[0]" })],
        },
      })
    );
  });

  it("never gives one stored id to two rows", () => {
    // Row 0 is unchanged and id-less, so it would keep `a`, but row 1 names
    // `a` itself: the id stays with the row that names it.
    const data = { lines: [{ label: "x" }, { id: "a", label: "x" }] };
    assignRepeaterRowIds(
      data,
      { lines: [{ id: "a", label: "x" }] },
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    const ids = rowsOf(data).map(row => row.id);
    expect(ids).toEqual(["new-1", "a"]);
    expect(new Set(ids).size).toBe(2);
  });

  it("treats an empty or non-string id as none", () => {
    const data = {
      lines: [
        { id: "", label: "x" },
        { id: 7, label: "y" },
      ],
    };
    assignRepeaterRowIds(data, undefined, LINES, NO_FIELD_GROUPS, {
      newId: counter(),
    });
    expect(rowsOf(data).map(row => row.id)).toEqual(["new-1", "new-2"]);
  });

  it("reads a stored value held as JSON text and writes a text value back as text", () => {
    const data: Record<string, unknown> = {
      lines: JSON.stringify([{ label: "x" }, { label: "changed" }]),
    };
    assignRepeaterRowIds(
      data,
      {
        lines: JSON.stringify([
          { id: "a", label: "x" },
          { id: "b", label: "y" },
        ]),
      },
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(typeof data.lines).toBe("string");
    expect(JSON.parse(data.lines as string)).toEqual([
      { id: "a", label: "x" },
      { id: "new-1", label: "changed" },
    ]);
  });

  it("never changes the stored value it reads", () => {
    const stored = { lines: [{ id: "a", label: "x" }, { label: "y" }] };
    const before = structuredClone(stored);
    assignRepeaterRowIds(
      { lines: [{ label: "x" }, { label: "y" }] },
      stored,
      LINES,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(stored).toEqual(before);
  });

  it("reaches a repeater inside a group and inside a layout container", () => {
    const fields = [
      {
        name: "box",
        type: "group",
        fields: [
          {
            name: "lines",
            type: "repeater",
            fields: [{ name: "label", type: "text" }],
          },
        ],
      },
      {
        type: "row",
        fields: [
          {
            name: "flat",
            type: "repeater",
            fields: [{ name: "label", type: "text" }],
          },
        ],
      },
    ];
    const data: Record<string, unknown> = {
      box: { lines: [{ label: "x" }, { label: "new" }] },
      flat: [{ label: "z" }],
    };
    assignRepeaterRowIds(
      data,
      {
        box: { lines: [{ id: "a", label: "x" }] },
        flat: [{ id: "f", label: "z" }],
      },
      fields,
      NO_FIELD_GROUPS,
      { newId: counter() }
    );
    expect(rowsOf(data.box as Record<string, unknown>)).toEqual([
      { id: "a", label: "x" },
      { id: "new-1", label: "new" },
    ]);
    expect(rowsOf(data, "flat")).toEqual([{ id: "f", label: "z" }]);
  });

  describe("a repeater inside a repeater", () => {
    const NESTED = [
      {
        name: "lines",
        type: "repeater",
        fields: [
          { name: "label", type: "text" },
          {
            name: "items",
            type: "repeater",
            fields: [{ name: "text", type: "text" }],
          },
        ],
      },
    ];
    const STORED = {
      lines: [
        {
          id: "a",
          label: "x",
          items: [
            { id: "i1", text: "one" },
            { id: "i2", text: "two" },
          ],
        },
      ],
    };

    it("keeps nested ids of a row sent wholly without ids and unchanged", () => {
      const data = {
        lines: [{ label: "x", items: [{ text: "one" }, { text: "two" }] }],
      };
      assignRepeaterRowIds(data, STORED, NESTED, NO_FIELD_GROUPS, {
        newId: counter(),
      });
      expect(data).toEqual(STORED);
    });

    it("pairs the nested rows with the stored row of the same id", () => {
      // The parent keeps its id, so its nested rows pair with its stored ones:
      // the unchanged one keeps its id, the edited one gets a fresh id.
      const data = {
        lines: [
          {
            id: "a",
            label: "x",
            items: [{ text: "one" }, { text: "two, edited" }],
          },
        ],
      };
      assignRepeaterRowIds(data, STORED, NESTED, NO_FIELD_GROUPS, {
        newId: counter(),
      });
      expect(rowsOf(data)[0]?.items).toEqual([
        { id: "i1", text: "one" },
        { id: "new-1", text: "two, edited" },
      ]);
    });

    it("gives a fresh id to an id-less row whose child was edited, and fresh ids to its id-less children", () => {
      // The row is changed (a child differs), so it is not unambiguously the
      // stored row, and nothing pairs its children with stored ones either.
      const data = {
        lines: [
          { label: "x", items: [{ text: "one" }, { text: "two, edited" }] },
        ],
      };
      assignRepeaterRowIds(data, STORED, NESTED, NO_FIELD_GROUPS, {
        newId: counter(),
      });
      expect(data.lines[0]).toEqual({
        id: "new-1",
        label: "x",
        items: [
          { id: "new-2", text: "one" },
          { id: "new-3", text: "two, edited" },
        ],
      });
    });

    it("keeps a nested row's own id even where its parent gets a fresh one", () => {
      const data = {
        lines: [
          {
            label: "x, edited",
            items: [{ id: "i1", text: "one" }],
          },
        ],
      };
      assignRepeaterRowIds(data, STORED, NESTED, NO_FIELD_GROUPS, {
        newId: counter(),
      });
      expect(data.lines[0]).toEqual({
        id: "new-1",
        label: "x, edited",
        items: [{ id: "i1", text: "one" }],
      });
    });
  });

  describe("a field group held inline", () => {
    // One list per field group, as a resolved reach returns it: a stored
    // instance pairs only with one read by the same fields.
    const CARD = [
      { name: "title", type: "text" },
      {
        name: "links",
        type: "repeater",
        fields: [{ name: "url", type: "text" }],
      },
    ];
    const reach: FieldGroupReach = {
      fieldsOf: slug => (slug === "card" ? CARD : undefined),
    };
    const fields = [
      {
        name: "box",
        type: "group",
        fields: [{ name: "card", type: "component", component: "card" }],
      },
    ];

    it("gives ids to the rows of a repeater inside the instance, paired with the stored instance's", () => {
      const data: Record<string, unknown> = {
        box: {
          card: { title: "t", links: [{ url: "/a" }, { url: "/new" }] },
        },
      };
      assignRepeaterRowIds(
        data,
        { box: { card: { title: "t", links: [{ id: "l1", url: "/a" }] } } },
        fields,
        reach,
        { newId: counter() }
      );
      const card = (data.box as Record<string, unknown>).card as Record<
        string,
        unknown
      >;
      expect(card.links).toEqual([
        { id: "l1", url: "/a" },
        { id: "new-1", url: "/new" },
      ]);
      // The instance itself is not a repeater row and gets no id.
      expect(Object.hasOwn(card, "id")).toBe(false);
    });

    it("keeps a row's id when the repeater inside its instance comes back without ids", () => {
      // A row holding an instance that holds a repeater, sent back unchanged
      // by a writer that leaves every id out: the instance is opened, so the
      // nested rows' ids are set aside and the row is matched as unchanged.
      const rowsWithCards = [
        {
          name: "lines",
          type: "repeater",
          fields: [{ name: "card", type: "component", component: "card" }],
        },
      ];
      const data: Record<string, unknown> = {
        lines: [{ card: { title: "t", links: [{ url: "/a" }] } }],
      };
      assignRepeaterRowIds(
        data,
        {
          lines: [
            {
              id: "row-1",
              card: {
                id: "inst-1",
                title: "t",
                links: [{ id: "l1", url: "/a" }],
              },
            },
          ],
        },
        rowsWithCards,
        reach,
        { newId: counter() }
      );
      const [row] = rowsOf(data);
      expect(row?.id).toBe("row-1");
      expect((row?.card as Record<string, unknown>).links).toEqual([
        { id: "l1", url: "/a" },
      ]);
    });

    it("leaves a field group placed directly on the entry to its own table's write", () => {
      const direct = [{ name: "card", type: "component", component: "card" }];
      const data: Record<string, unknown> = {
        card: { title: "t", links: [{ url: "/a" }] },
      };
      assignRepeaterRowIds(data, undefined, direct, reach, {
        newId: counter(),
      });
      expect((data.card as Record<string, unknown>).links).toEqual([
        { url: "/a" },
      ]);
    });

    it("leaves an instance whose fields are not known as it is", () => {
      const data: Record<string, unknown> = {
        box: { card: { title: "t", links: [{ url: "/a" }] } },
      };
      assignRepeaterRowIds(data, undefined, fields, NO_FIELD_GROUPS, {
        newId: counter(),
      });
      expect(
        ((data.box as Record<string, unknown>).card as Record<string, unknown>)
          .links
      ).toEqual([{ url: "/a" }]);
    });
  });
});

describe("reachesRepeaterField", () => {
  it("finds a repeater at any depth, and none where the fields hold none", () => {
    expect(reachesRepeaterField(LINES, NO_FIELD_GROUPS)).toBe(true);
    expect(
      reachesRepeaterField(
        [{ name: "box", type: "group", fields: LINES }],
        NO_FIELD_GROUPS
      )
    ).toBe(true);
    expect(
      reachesRepeaterField([{ name: "title", type: "text" }], NO_FIELD_GROUPS)
    ).toBe(false);
  });
});
