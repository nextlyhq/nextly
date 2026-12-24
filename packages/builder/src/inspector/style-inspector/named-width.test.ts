/**
 * What picking a site width writes, by the parent's arrangement, and what
 * taking it away leaves. Each case applies the plan to the values a block
 * stores and reads them back, so a plan is judged by what it leaves.
 */
import { tokenRef, type StyleValue } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import type {
  LayoutProperty,
  LayoutValues,
  ParentArrangement,
  PlainFlow,
} from "../../styles/plain-layout";

import {
  planNamedWidth,
  widthHeldInMax,
  type WidthPlaceReading,
} from "./named-width";

const ORDER = ["base", "md", "sm"];
const READING = tokenRef("content.reading-width");
const WIDE = tokenRef("content.wide");
/** A site variable that is no width. */
const STEP = tokenRef("space.4");

type Stored = Partial<Record<LayoutProperty | "maxWidth", StyleValue>>;

/** A block's stored values per device, and the plans applied to them. */
class Block {
  readonly stored: Record<string, Stored>;
  constructor(
    stored: Record<string, Stored> = {},
    readonly parent: ParentArrangement = "flow",
    readonly beneath: LayoutValues = {},
    readonly flow?: PlainFlow
  ) {
    this.stored = { base: {}, md: {}, sm: {}, ...stored };
  }

  own(device: string): LayoutValues {
    const { maxWidth: _max, ...layout } = this.stored[device] ?? {};
    return Object.fromEntries(
      Object.entries(layout).map(([key, value]) => [key, String(value)])
    );
  }

  reading(editing: string): WidthPlaceReading {
    const reach = (device: string) => ORDER.slice(0, ORDER.indexOf(device) + 1);
    return {
      tiers: {
        order: ORDER,
        own: device => this.own(device),
        inForce: device =>
          Object.assign(
            { ...this.beneath },
            ...reach(device).map(each => this.own(each))
          ) as LayoutValues,
        beneath: () => this.beneath,
        ...(this.flow === undefined ? {} : { flow: this.flow }),
      },
      editing,
      parent: this.parent,
      maxWidthAt: device => this.stored[device]?.maxWidth,
      isWidth: identity => identity.startsWith("content."),
    };
  }

  /** Sets a field as the panel does: the plan, or the value alone. */
  set(
    field: "width" | "maxWidth",
    value: StyleValue | null,
    device = "base"
  ): this {
    const plan = planNamedWidth(field, value, this.reading(device)) ?? [
      { device, property: field, value },
    ];
    for (const write of plan) {
      const at = (this.stored[write.device] ??= {});
      if (write.value === null) delete at[write.property];
      else at[write.property] = write.value;
    }
    return this;
  }
}

const CENTERED = { marginInlineStart: "auto", marginInlineEnd: "auto" };

describe("a site width picked in Max width", () => {
  it("centers the block with side margins in a Stack's flow", () => {
    expect(new Block().set("maxWidth", READING).stored.base).toEqual({
      maxWidth: READING,
      ...CENTERED,
    });
  });

  it("centers it with its own alignment in a flex column and a Grid", () => {
    expect(
      new Block({}, "column").set("maxWidth", READING).stored.base
    ).toEqual({ maxWidth: READING, alignSelf: "center" });
    expect(new Block({}, "grid").set("maxWidth", READING).stored.base).toEqual({
      maxWidth: READING,
      justifySelf: "center",
    });
  });

  it("moves nothing in a Row, or where lines run down the screen", () => {
    expect(new Block({}, "row").set("maxWidth", READING).stored.base).toEqual({
      maxWidth: READING,
    });
    const down = { writingMode: "vertical-rl", rtl: false };
    expect(
      new Block({}, "flow", {}, down).set("maxWidth", READING).stored.base
    ).toEqual({ maxWidth: READING });
  });

  it("keeps a place the block has, whatever it is", () => {
    for (const own of [
      { marginInlineStart: "24px" },
      { marginInlineEnd: "0" },
      { marginInlineStart: "auto" },
    ]) {
      expect(
        new Block({ base: own }).set("maxWidth", READING).stored.base
      ).toEqual({ ...own, maxWidth: READING });
    }
    const pinned = { alignSelf: "flex-start" };
    expect(
      new Block({ base: pinned }, "column").set("maxWidth", READING).stored.base
    ).toEqual({ ...pinned, maxWidth: READING });
  });

  it("keeps a place reaching the block from a style it wears", () => {
    expect(
      new Block({}, "flow", { marginInlineStart: "24px" }).set(
        "maxWidth",
        READING
      ).stored.base
    ).toEqual({ maxWidth: READING });
    expect(
      new Block({}, "column", { alignSelf: "flex-end" }).set(
        "maxWidth",
        READING
      ).stored.base
    ).toEqual({ maxWidth: READING });
    // A margin of nothing moves nothing.
    expect(
      new Block({}, "flow", { marginInlineStart: "0px" }).set(
        "maxWidth",
        READING
      ).stored.base
    ).toEqual({ maxWidth: READING, ...CENTERED });
  });

  it("is the value alone for a length or a variable that is no width", () => {
    for (const value of ["720px", STEP]) {
      expect(
        planNamedWidth("maxWidth", value, new Block().reading("base"))
      ).toBeUndefined();
    }
  });
});

describe("a site width taken away", () => {
  it("takes its place with it on a clear and on a plain value", () => {
    for (const parent of ["flow", "column", "grid"] as const) {
      expect(
        new Block({}, parent).set("maxWidth", READING).set("maxWidth", null)
          .stored.base
      ).toEqual({});
      expect(
        new Block({}, parent).set("maxWidth", READING).set("maxWidth", "640px")
          .stored.base
      ).toEqual({ maxWidth: "640px" });
    }
  });

  it("keeps the place while another site width takes over", () => {
    expect(
      new Block().set("maxWidth", READING).set("maxWidth", WIDE).stored.base
    ).toEqual({ maxWidth: WIDE, ...CENTERED });
  });

  it("keeps a place changed since", () => {
    const block = new Block().set("maxWidth", READING);
    block.stored.base!.marginInlineEnd = "0";
    expect(block.set("maxWidth", null).stored.base).toEqual({
      marginInlineStart: "auto",
      marginInlineEnd: "0",
    });
  });

  it("leaves a block centered by hand under a plain Max width", () => {
    expect(
      new Block({ base: { maxWidth: "640px", ...CENTERED } }).set(
        "maxWidth",
        null
      ).stored.base
    ).toEqual(CENTERED);
  });

  it("keeps a smaller device's own site width centered", () => {
    const block = new Block().set("maxWidth", READING);
    block.set("maxWidth", WIDE, "sm");
    expect(block.stored.sm).toEqual({ maxWidth: WIDE });
    block.set("maxWidth", null);
    expect(block.stored.base).toEqual({});
    expect(block.stored.sm).toEqual({ maxWidth: WIDE, ...CENTERED });
  });

  it("keeps a smaller device's own place, a 0 undoing one of the two autos", () => {
    for (const value of [null, "640px"]) {
      for (const [zeroed, kept] of [
        ["marginInlineEnd", "marginInlineStart"],
        ["marginInlineStart", "marginInlineEnd"],
      ] as const) {
        const block = new Block().set("maxWidth", READING);
        block.stored.sm = { width: "200px", [zeroed]: "0" };
        block.set("maxWidth", value);
        expect(block.stored.sm).toEqual({
          width: "200px",
          [zeroed]: "0",
          [kept]: "auto",
        });
      }
    }
  });

  it("lets the center go from a smaller device with no place of its own", () => {
    // A margin other than 0 is spacing, as Align reads it.
    for (const sm of [
      { width: "200px" },
      { width: "200px", marginInlineEnd: "16px" },
    ]) {
      const block = new Block().set("maxWidth", READING);
      block.stored.sm = { ...sm };
      block.set("maxWidth", null);
      expect(block.stored.sm).toEqual(sm);
    }
  });

  it("writes nothing for a smaller device placed the other way in a Grid", () => {
    // Its align-self is its place down the screen; the width's is across.
    const block = new Block({}, "grid").set("maxWidth", READING);
    block.stored.sm = { alignSelf: "end" };
    block.set("maxWidth", null);
    expect(block.stored.base).toEqual({});
    expect(block.stored.sm).toEqual({ alignSelf: "end" });
  });

  it("falls back to the wider device's place, not to none", () => {
    const block = new Block().set("maxWidth", READING, "sm");
    block.set("maxWidth", WIDE);
    block.set("maxWidth", null, "sm");
    expect(block.reading("sm").tiers.inForce("sm")).toMatchObject(CENTERED);
  });
});

describe("a site width picked in Width", () => {
  it("is kept in Max width, with the block's own width gone", () => {
    expect(
      new Block({ base: { width: "320px" } }).set("width", READING).stored.base
    ).toEqual({ maxWidth: READING, ...CENTERED });
  });

  it("undoes a wider device's width, which would show through", () => {
    const block = new Block({ base: { width: "320px" } });
    block.set("width", READING, "sm");
    expect(block.stored.base).toEqual({ width: "320px" });
    expect(block.stored.sm).toEqual({
      width: "auto",
      maxWidth: READING,
      ...CENTERED,
    });
  });

  it("leaves a line the full width its block gives it", () => {
    expect(
      new Block({ base: { width: "320px" } }, "column", { width: "100%" }).set(
        "width",
        READING
      ).stored.base
    ).toEqual({ maxWidth: READING, alignSelf: "center" });
  });

  it("takes a Fixed width's hold in a Row with it, stored as a number", () => {
    expect(
      new Block({ base: { width: "320px", flexShrink: 0 } }, "row").set(
        "width",
        READING
      ).stored.base
    ).toEqual({ maxWidth: READING });
    const narrower = new Block(
      { base: { flexShrink: 0 }, sm: { width: "320px", flexShrink: 0 } },
      "row"
    ).set("width", READING, "sm");
    expect(narrower.stored.sm).toEqual({ maxWidth: READING, flexShrink: 1 });
  });

  it("undoes a Fixed width's hold in a Row that reaches from a wider device or a style", () => {
    const fixed = { width: "900px", flexShrink: 0 };
    const block = new Block({ base: { ...fixed } }, "row");
    block.set("width", READING, "sm");
    expect(block.stored.base).toEqual(fixed);
    expect(block.stored.sm).toEqual({
      width: "auto",
      maxWidth: READING,
      flexShrink: 1,
    });
    expect(
      new Block({}, "row", { width: "900px", flexShrink: "0" }).set(
        "width",
        READING
      ).stored.base
    ).toEqual({ width: "auto", maxWidth: READING, flexShrink: 1 });
  });

  it("writes no shrink where none holds the block, or outside a Row", () => {
    expect(
      new Block({ base: { width: "900px" } }, "row").set("width", READING, "sm")
        .stored.sm
    ).toEqual({ width: "auto", maxWidth: READING });
    // Fit undid the hold on the smaller device already.
    expect(
      new Block(
        {
          base: { width: "900px", flexShrink: 0 },
          sm: { width: "auto", flexShrink: 1 },
        },
        "row"
      ).set("width", READING, "sm").stored.sm
    ).toEqual({ width: "auto", maxWidth: READING, flexShrink: 1 });
    for (const parent of ["flow", "column", "grid"] as const) {
      expect(
        new Block({ base: { width: "900px", flexShrink: 0 } }, parent).set(
          "width",
          READING,
          "sm"
        ).stored.sm
      ).not.toHaveProperty("flexShrink");
    }
  });

  it("is the value alone for anything else, a clear among them", () => {
    for (const value of ["320px", STEP, null]) {
      expect(
        planNamedWidth("width", value, new Block().reading("base"))
      ).toBeUndefined();
    }
  });
});

describe("the width Width says holds the block", () => {
  it("is the site width in Max width, the device's own or a wider one's", () => {
    const block = new Block().set("width", READING);
    expect(widthHeldInMax(block.reading("base"))).toBe("content.reading-width");
    expect(widthHeldInMax(block.reading("sm"))).toBe("content.reading-width");
    block.set("maxWidth", "640px", "md");
    expect(widthHeldInMax(block.reading("sm"))).toBeUndefined();
  });

  it("is none while the block has a width of its own", () => {
    const block = new Block().set("width", READING).set("width", "320px");
    expect(widthHeldInMax(block.reading("base"))).toBeUndefined();
  });
});
