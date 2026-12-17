/**
 * The plain layout layer: every plain choice written and read back gives
 * itself, at every device, by the arrangement in force there.
 */
import { describe, expect, it } from "vitest";

import {
  childPlaceHint,
  mainStartPoint,
  offersChildPlace,
  planChildPlace,
  planChildSize,
  planAlign,
  planArrange,
  planChildHeight,
  planChildWidth,
  planColumns,
  planReverse,
  planRows,
  planSpread,
  planStackOn,
  planWrap,
  normalBeneath,
  ownCascade,
  planPlain,
  readArrange,
  readChildHeight,
  readChildPlace,
  readChildSize,
  readChildWidth,
  type ChildFit,
  type ChildPlace,
  type ParentArrangement,
  unusedSettings,
  type AlignPoint,
  type LayoutTiers,
  type LayoutValues,
  type LayoutWrite,
  type PlainFlow,
} from "./plain-layout";

const ORDER = ["base", "md", "sm"] as const;
type Device = (typeof ORDER)[number];

/** A block's own layout values by device, cascading widest first. */
class Block {
  own: Record<Device, Record<string, string>> = { base: {}, md: {}, sm: {} };
  /** A shared style's values the block wears, beneath its own. */
  shared: Record<Device, Record<string, string>> = { base: {}, md: {}, sm: {} };
  flow: PlainFlow | undefined;
  /** Whether the box that lays the block out runs right to left, measured. */
  parentRtl: boolean | undefined;

  constructor(base: LayoutValues = {}) {
    this.own.base = { ...base } as Record<string, string>;
  }

  /**
   * Values as the page compiles them: each layer whole, its devices widest
   * first, the block's own after the shared style's, so a block value at any
   * wider device beats a shared value at this one.
   */
  private merged(
    device: string,
    layers: readonly Record<Device, Record<string, string>>[]
  ): LayoutValues {
    const merged: Record<string, string> = {};
    for (const layer of layers) {
      for (const each of ORDER) {
        Object.assign(merged, layer[each]);
        if (each === device) break;
      }
    }
    return merged as LayoutValues;
  }

  tiers(): LayoutTiers {
    return {
      order: ORDER,
      own: device => this.own[device as Device] as LayoutValues,
      inForce: device => this.merged(device, [this.shared, this.own]),
      beneath: device => this.merged(device, [this.shared]),
      ...(this.flow === undefined ? {} : { flow: this.flow }),
      ...(this.parentRtl === undefined ? {} : { parentRtl: this.parentRtl }),
    };
  }

  apply(writes: readonly LayoutWrite[]): this {
    for (const { device, property, value } of writes) {
      const at = this.own[device as Device];
      if (value === null) delete at[property];
      else at[property] = value;
    }
    return this;
  }

  read(device: Device = "base") {
    return readArrange(this.tiers(), device);
  }
}

const POINTS: readonly AlignPoint[] = (
  ["top", "middle", "bottom"] as const
).flatMap(y => (["left", "center", "right"] as const).map(x => ({ x, y })));

describe("Arrange reads back as it was chosen", () => {
  it("reads a new container as a Stack, with nothing written", () => {
    expect(new Block().read()).toEqual({
      mode: "stack",
      flex: false,
      align: undefined,
      reverse: false,
    });
  });

  it.each(["stack", "row", "grid"] as const)(
    "reads %s back after choosing it at every device",
    mode => {
      for (const device of ORDER) {
        const block = new Block();
        block.apply(planArrange(block.tiers(), device, mode));
        expect(block.read(device).mode).toBe(mode);
      }
    }
  );

  it("writes Row as a flex row", () => {
    const block = new Block();
    block.apply(planArrange(block.tiers(), "base", "row"));
    expect(block.own.base).toEqual({ display: "flex" });
  });
});

describe("a Stack with its own settings", () => {
  it.each(POINTS)("stays a Stack with Align %o, as a flex column", point => {
    const block = new Block();
    block.apply(planAlign(block.tiers(), "base", point));
    const read = block.read();
    expect(read).toMatchObject({ mode: "stack", flex: true, align: point });
    expect(block.own.base.flexDirection).toBe("column");
  });

  it("stays a Stack with Reverse order", () => {
    const block = new Block();
    block.apply(planReverse(block.tiers(), "base", true));
    expect(block.read()).toMatchObject({ mode: "stack", reverse: true });
    expect(block.own.base.flexDirection).toBe("column-reverse");
  });

  it("stays a Stack with Space between", () => {
    const block = new Block();
    block.own.base.gap = "1rem";
    expect(block.read().mode).toBe("stack");
  });
});

describe("a Row that stacks on a device", () => {
  it.each(["md", "sm"] as const)(
    "reads as a Row at every device when it stacks on %s",
    stackOn => {
      const block = new Block({ display: "flex" });
      block.apply(planStackOn(block.tiers(), stackOn));
      for (const device of ORDER) {
        const read = block.read(device);
        expect(read).toMatchObject({ mode: "row", stackOn });
        if (read.mode === "row") {
          expect(read.stacked).toBe(
            ORDER.indexOf(device) >= ORDER.indexOf(stackOn)
          );
        }
      }
    }
  );

  it("offers Stack at a narrower device of a Row as its Stack on", () => {
    const block = new Block({ display: "flex" });
    block.apply(planArrange(block.tiers(), "sm", "stack"));
    expect(block.read("sm")).toMatchObject({ mode: "row", stackOn: "sm" });
    expect(block.read("base")).toMatchObject({ mode: "row", stacked: false });
  });

  it.each(POINTS)(
    "maps Align %o by the column in force where it is stacked",
    point => {
      const block = new Block({ display: "flex" });
      block.apply(planStackOn(block.tiers(), "sm"));
      block.apply(planAlign(block.tiers(), "sm", point));
      // A column: x is the cross axis, y the main one.
      const at = block.own.sm;
      const place = { left: "start", center: "center", right: "end" }[point.x];
      const run = { top: "start", middle: "center", bottom: "end" }[point.y];
      expect(at.alignItems).toBe(place);
      expect(at.justifyContent).toBe(run);
      expect(block.read("sm")).toMatchObject({ mode: "row", align: point });
    }
  );

  it("writes Spread down the column where it is stacked", () => {
    const block = new Block({ display: "flex" });
    block.apply(planStackOn(block.tiers(), "sm"));
    block.apply(planSpread(block.tiers(), "sm", "between"));
    expect(block.own.sm.justifyContent).toBe("space-between");
    expect(block.read("sm")).toMatchObject({ spread: "between" });
  });

  it("keeps Reverse order at the stacked device when turned on wider", () => {
    const block = new Block({ display: "flex" });
    block.apply(planStackOn(block.tiers(), "sm"));
    block.apply(planReverse(block.tiers(), "base", true));
    expect(block.own.base.flexDirection).toBe("row-reverse");
    expect(block.own.sm.flexDirection).toBe("column-reverse");
    expect(block.read("base")).toMatchObject({ reverse: true });
    expect(block.read("sm")).toMatchObject({ reverse: true, stacked: true });
  });

  it("does not list a wider device's wrap as unused where it is stacked", () => {
    const block = new Block({ display: "flex", flexWrap: "wrap" });
    block.apply(planStackOn(block.tiers(), "sm"));
    expect(unusedSettings(block.tiers(), "sm")).toEqual([]);
  });
});

describe("a Row's own rows", () => {
  it.each(["packed", "between", "around", "even"] as const)(
    "reads Spread %s back",
    spread => {
      const block = new Block({ display: "flex" });
      block.apply(planSpread(block.tiers(), "base", spread));
      expect(block.read()).toMatchObject({ mode: "row", spread });
    }
  );

  it("reads Wrap onto new lines back", () => {
    const block = new Block({ display: "flex" });
    block.apply(planWrap(block.tiers(), "base", true));
    expect(block.read()).toMatchObject({ wrap: true });
    block.apply(planWrap(block.tiers(), "base", false));
    expect(block.read()).toMatchObject({ wrap: false });
  });
});

describe("a Grid", () => {
  it("reads a column count per device back", () => {
    const block = new Block({ display: "grid" });
    block.apply(
      planColumns(block.tiers(), "base", { kind: "count", count: 3 })
    );
    block.apply(planColumns(block.tiers(), "sm", { kind: "count", count: 1 }));
    expect(block.read("base")).toMatchObject({
      columns: { kind: "count", count: 3 },
    });
    expect(block.read("sm")).toMatchObject({
      columns: { kind: "count", count: 1 },
    });
  });

  it("reads As many as fit back, with its minimum width", () => {
    const block = new Block({ display: "grid" });
    block.apply(
      planColumns(block.tiers(), "base", { kind: "fit", min: "12rem" })
    );
    expect(block.read()).toMatchObject({
      columns: { kind: "fit", min: "12rem" },
    });
  });

  it("reads Rows back, and Auto as none", () => {
    const block = new Block({ display: "grid" });
    block.apply(planRows(block.tiers(), "base", 2));
    expect(block.read()).toMatchObject({ rows: 2 });
    block.apply(planRows(block.tiers(), "base", undefined));
    expect(block.read()).toMatchObject({ rows: undefined });
  });
});

describe("a combination with no plain words", () => {
  it.each([
    ["inline-flex", { display: "inline-flex" }],
    ["contents", { display: "contents" }],
    [
      "a grid template of its own",
      { display: "grid", gridTemplateColumns: "1fr 2fr" },
    ],
    ["an alignment with no point", { display: "flex", alignItems: "baseline" }],
  ] as const)("reads %s as Custom", (_what, values) => {
    expect(new Block(values as LayoutValues).read().mode).toBe("custom");
  });
});

describe("values a change stops using", () => {
  it("keeps a Row's wrap once it is a Grid, and says it isn't used", () => {
    const block = new Block({ display: "flex" });
    block.apply(planWrap(block.tiers(), "base", true));
    block.apply(planArrange(block.tiers(), "base", "grid"));
    expect(block.own.base.flexWrap).toBe("wrap");
    expect(unusedSettings(block.tiers(), "base")).toEqual(["flexWrap"]);
  });
});

describe("clearing a value a wider device or a shared style sets", () => {
  it("reads a narrower device's reset rows as Auto, not Custom", () => {
    const block = new Block({ display: "grid" }).apply(
      planRows(new Block().tiers(), "base", 2)
    );
    block.apply(planRows(block.tiers(), "sm", undefined));
    expect(block.own.sm.gridTemplateRows).toBe("none");
    expect(block.read("sm")).toMatchObject({ mode: "grid", rows: undefined });
  });

  it("reads a narrower device's reset Align as the default stretch", () => {
    const block = new Block({ display: "flex" });
    block.apply(planAlign(block.tiers(), "base", { x: "center", y: "top" }));
    block.apply(planAlign(block.tiers(), "sm", null));
    expect(block.own.sm).toMatchObject({
      justifyContent: "normal",
      alignItems: "normal",
    });
    expect(block.read("sm")).toMatchObject({ mode: "row", align: undefined });
  });

  it("turns a wider device's Reverse order off at a narrower one", () => {
    const block = new Block({ display: "flex", flexDirection: "row-reverse" });
    block.apply(planReverse(block.tiers(), "sm", false));
    expect(block.own.sm.flexDirection).toBe("row");
    expect(block.read("sm")).toMatchObject({ mode: "row", reverse: false });
    expect(block.read("base")).toMatchObject({ mode: "row", reverse: true });
  });

  it("makes a block wearing a flex shared style a Stack when asked", () => {
    const block = new Block();
    block.shared.base = { display: "flex" };
    expect(block.read()).toMatchObject({ mode: "row" });
    block.apply(planArrange(block.tiers(), "base", "stack"));
    expect(block.own.base.display).toBe("block");
    expect(block.read()).toMatchObject({ mode: "stack", flex: false });
  });
});

describe("a point on screen in another writing direction", () => {
  it("puts a right-to-left Row's Top left at the inline end", () => {
    const block = new Block({ display: "flex" });
    block.flow = { writingMode: "horizontal-tb", rtl: true };
    block.apply(planAlign(block.tiers(), "base", { x: "left", y: "top" }));
    expect(block.own.base).toMatchObject({
      justifyContent: "end",
      alignItems: "start",
    });
    expect(block.read()).toMatchObject({ align: { x: "left", y: "top" } });
  });

  it("places every point of a vertical Row where it is drawn, and reads it back", () => {
    for (const writingMode of ["vertical-rl", "vertical-lr"]) {
      for (const point of POINTS) {
        const block = new Block({ display: "flex" });
        block.flow = { writingMode, rtl: false };
        block.apply(planAlign(block.tiers(), "base", point));
        expect(block.read()).toMatchObject({ align: point });
      }
    }
  });

  it("puts a vertical-rl Row's Top right at the start of both axes", () => {
    const block = new Block({ display: "flex" });
    block.flow = { writingMode: "vertical-rl", rtl: false };
    block.apply(planAlign(block.tiers(), "base", { x: "right", y: "top" }));
    expect(block.own.base).toMatchObject({
      justifyContent: "start",
      alignItems: "start",
    });
  });
});

describe("a Row spreading its blocks", () => {
  it("keeps its Spread when a point is chosen, placing the other axis", () => {
    const block = new Block({
      display: "flex",
      justifyContent: "space-between",
    });
    block.apply(planAlign(block.tiers(), "base", { x: "right", y: "bottom" }));
    expect(block.own.base).toMatchObject({
      justifyContent: "space-between",
      alignItems: "end",
    });
    expect(block.read()).toMatchObject({ spread: "between" });
  });

  it("keeps it on a stacked device too, where it runs down the column", () => {
    const block = new Block({ display: "flex" });
    block.apply(planStackOn(block.tiers(), "sm"));
    block.own.sm.justifyContent = "space-around";
    block.apply(planAlign(block.tiers(), "sm", { x: "right", y: "top" }));
    expect(block.own.sm).toMatchObject({
      justifyContent: "space-around",
      alignItems: "end",
    });
  });
});

describe("a Grid's columns emptied", () => {
  it("clears its own template, back to Auto", () => {
    const block = new Block({ display: "grid" });
    block.apply(
      planColumns(block.tiers(), "base", { kind: "count", count: 3 })
    );
    block.apply(planColumns(block.tiers(), "base", undefined));
    expect(block.own.base.gridTemplateColumns).toBeUndefined();
    expect(block.read()).toMatchObject({ mode: "grid", columns: undefined });
  });

  it("undoes a wider device's template at a narrower one", () => {
    const block = new Block({ display: "grid" });
    block.apply(
      planColumns(block.tiers(), "base", { kind: "count", count: 3 })
    );
    block.apply(planColumns(block.tiers(), "sm", undefined));
    expect(block.own.sm.gridTemplateColumns).toBe("none");
    expect(block.read("sm")).toMatchObject({
      mode: "grid",
      columns: undefined,
    });
  });
});

describe("Reverse order beside a narrower Row", () => {
  it("leaves a wider stacked device alone when reversed at a narrower one", () => {
    const block = new Block({ display: "flex" });
    block.apply(planStackOn(block.tiers(), "md"));
    block.own.sm.flexDirection = "row";
    block.apply(planReverse(block.tiers(), "sm", true));
    expect(block.own.md.flexDirection).toBe("column");
    expect(block.own.sm.flexDirection).toBe("row-reverse");
  });
});

describe("a shared style read at an interaction state", () => {
  it("puts its Normal values beneath the state's own", () => {
    const normal: Record<string, LayoutValues> = {
      base: { display: "flex" },
      md: {},
      sm: {},
    };
    const hover: Record<string, LayoutValues> = { base: {}, md: {}, sm: {} };
    const inForce = ownCascade(
      ORDER,
      device => hover[device] ?? {},
      device => normal[device] ?? {}
    );
    const tiers: LayoutTiers = {
      order: ORDER,
      own: device => hover[device] ?? {},
      inForce,
    };
    expect(readArrange(tiers, "base")).toMatchObject({ mode: "row" });
  });
});

describe("a shared style at an interaction state, as the page applies it", () => {
  const at = (values: Record<string, LayoutValues>) => (device: string) =>
    values[device] ?? {};

  it("lets a Hover value at a wider device beat a Normal one at this device", () => {
    const normal = at({ sm: { display: "grid" } });
    const hover = at({ base: { display: "flex" } });
    const tiers: LayoutTiers = {
      order: ORDER,
      own: hover,
      inForce: ownCascade(ORDER, hover, normal),
    };
    expect(readArrange(tiers, "sm")).toMatchObject({ mode: "row" });
  });

  it("undoes a Normal wrap when Wrap is turned off at Hover", () => {
    const normal = at({ base: { display: "flex", flexWrap: "wrap" } });
    const hover = at({});
    const tiers: LayoutTiers = {
      order: ORDER,
      own: hover,
      inForce: ownCascade(ORDER, hover, normal),
      beneath: normalBeneath(ORDER, normal),
    };
    expect(planWrap(tiers, "base", false)).toEqual([
      { device: "base", property: "flexWrap", value: "nowrap" },
    ]);
  });
});

describe("Stack on: Never over a shared style's stacking", () => {
  it("writes the row back where the shared style stacks it", () => {
    const block = new Block({ display: "flex" });
    block.shared.sm = { flexDirection: "column" };
    expect(block.read("sm")).toMatchObject({ mode: "row", stackOn: "sm" });
    block.apply(planStackOn(block.tiers(), null));
    expect(block.own.sm.flexDirection).toBe("row");
    expect(block.read("sm")).toMatchObject({ mode: "row", stacked: false });
  });
});

describe("wrapping in reverse", () => {
  it("reads as Custom, and plain controls take the reverse wrap away", () => {
    const block = new Block({ display: "flex", flexWrap: "wrap-reverse" });
    expect(block.read()).toEqual({ mode: "custom" });
    block.apply(planPlain(block.tiers(), "base"));
    expect(block.own.base.flexWrap).toBeUndefined();
    expect(block.read()).toMatchObject({ mode: "row", wrap: false });
  });
});

describe("a flex Stack spreading its blocks", () => {
  it("reads as Custom, since a Stack has no Spread to show it", () => {
    const block = new Block({
      display: "flex",
      flexDirection: "column",
      justifyContent: "space-between",
    });
    expect(block.read()).toEqual({ mode: "custom" });
  });
});

describe("Stack on moved to a wider device", () => {
  it("leaves the narrower device stacked under the new column", () => {
    const block = new Block({ display: "flex" });
    block.shared.sm = { flexDirection: "column" };
    block.apply(planStackOn(block.tiers(), "md"));
    expect(block.own.md.flexDirection).toBe("column");
    expect(block.own.sm.flexDirection).toBeUndefined();
    expect(block.read("sm")).toMatchObject({ stackOn: "md", stacked: true });
  });
});

describe("flex-relative and physical alignment keywords", () => {
  it("reads flex-start as the start of a Row running its own way", () => {
    const block = new Block({ display: "flex", justifyContent: "flex-start" });
    expect(block.read()).toMatchObject({ align: { x: "left", y: "top" } });
  });

  it("reads flex-start in a reversed Row as Custom, not as a point", () => {
    const block = new Block({
      display: "flex",
      flexDirection: "row-reverse",
      justifyContent: "flex-start",
    });
    expect(block.read()).toEqual({ mode: "custom" });
  });

  it("reads a physical left as Custom", () => {
    const block = new Block({ display: "flex", justifyContent: "left" });
    expect(block.read()).toEqual({ mode: "custom" });
  });
});

describe("the block's own values over a shared style's, as compiled", () => {
  it("keeps a block's Desktop row over a shared style's Mobile column", () => {
    const block = new Block({ display: "flex", flexDirection: "row" });
    block.shared.sm = { flexDirection: "column" };
    expect(block.read("sm")).toMatchObject({ mode: "row", stacked: false });
  });
});

describe("clearing at an interaction state, by what survives at the device", () => {
  it("writes nowrap where a Normal wrap at this device would stay", () => {
    const at = (values: Record<string, LayoutValues>) => (device: string) =>
      values[device] ?? {};
    const normal = at({
      base: { display: "flex", flexWrap: "nowrap" },
      sm: { flexWrap: "wrap" },
    });
    const hover = at({});
    const tiers: LayoutTiers = {
      order: ORDER,
      own: hover,
      inForce: ownCascade(ORDER, hover, normal),
      beneath: normalBeneath(ORDER, normal),
    };
    expect(planWrap(tiers, "sm", false)).toEqual([
      { device: "sm", property: "flexWrap", value: "nowrap" },
    ]);
  });
});

describe("plain controls for a Stack spreading its blocks", () => {
  it("takes the distribution away, leaving a plain Stack", () => {
    const block = new Block({
      display: "flex",
      flexDirection: "column",
      justifyContent: "space-between",
    });
    block.apply(planPlain(block.tiers(), "base"));
    expect(block.own.base.justifyContent).toBeUndefined();
    expect(block.read()).toMatchObject({ mode: "stack", flex: true });
  });
});

describe("Stack on: Never with a narrower column of its own", () => {
  it("takes back the narrower column too, its reverse kept as a row", () => {
    const block = new Block({ display: "flex" });
    block.apply(planStackOn(block.tiers(), "md"));
    block.own.sm.flexDirection = "column-reverse";
    block.apply(planStackOn(block.tiers(), null));
    expect(block.own.md.flexDirection).toBeUndefined();
    expect(block.own.sm.flexDirection).toBe("row-reverse");
    expect(block.read("sm")).toMatchObject({ mode: "row", stackOn: undefined });
  });
});

describe("a fitted minimum width with commas of its own", () => {
  it("reads back as As many as fit", () => {
    const block = new Block({ display: "grid" });
    block.apply(
      planColumns(block.tiers(), "base", {
        kind: "fit",
        min: "min(12rem, 100%)",
      })
    );
    expect(block.read()).toMatchObject({
      mode: "grid",
      columns: { kind: "fit", min: "min(12rem, 100%)" },
    });
  });
});

describe("Stack on with a narrower row of its own", () => {
  it("stacks the narrower device too, keeping its order", () => {
    const block = new Block({ display: "flex", flexDirection: "row-reverse" });
    block.own.sm.flexDirection = "row";
    block.apply(planStackOn(block.tiers(), "md"));
    expect(block.own.md.flexDirection).toBe("column-reverse");
    expect(block.own.sm.flexDirection).toBe("column");
    expect(block.read("sm")).toMatchObject({ mode: "row", stacked: true });
  });
});

describe("a flex direction with no plain reading", () => {
  it("reads as Custom, and plain controls take it away", () => {
    const block = new Block({ display: "flex", flexDirection: "inherit" });
    expect(block.read()).toEqual({ mode: "custom" });
    block.apply(planPlain(block.tiers(), "base"));
    expect(block.own.base.flexDirection).toBeUndefined();
    expect(block.read()).toMatchObject({ mode: "row" });
  });
});

describe("a clear at a device beside a hidden tier of the same width", () => {
  it("spells out the default where the hidden tier's value would stay", () => {
    // "md2" is compiled before "md" at one width; the switcher offers "md".
    const own: Record<string, LayoutValues> = {
      base: { display: "flex" },
      md2: { flexDirection: "inherit" },
      md: {},
      sm: {},
    };
    const cascade = ["base", "md2", "md", "sm"];
    const tiers: LayoutTiers = {
      order: ORDER,
      cascadeOrder: cascade,
      own: device => own[device] ?? {},
      inForce: ownCascade(
        cascade,
        device => own[device] ?? {},
        () => ({})
      ),
    };
    expect(readArrange(tiers, "md")).toEqual({ mode: "custom" });
    expect(planPlain(tiers, "md")).toContainEqual({
      device: "md",
      property: "flexDirection",
      value: "row",
    });
  });
});

describe("Inside its parent: Width", () => {
  const writesOf = (
    parent: ParentArrangement,
    choice: ChildFit,
    size?: string
  ) => {
    const block = new Block();
    block.apply(planChildWidth(block.tiers(), "base", parent, choice, size));
    return block;
  };

  it("in a Stack's flow: auto, fit-content, or the width set", () => {
    expect(writesOf("flow", "fill").own.base).toEqual({});
    expect(writesOf("flow", "fit").own.base).toEqual({ width: "fit-content" });
    expect(writesOf("flow", "fixed", "320px").own.base).toEqual({
      width: "320px",
    });
  });

  it("in a flex column: stretched, its content's, or set, placed by the parent", () => {
    expect(writesOf("column", "fill").own.base).toEqual({
      alignSelf: "stretch",
    });
    expect(writesOf("column", "fit").own.base).toEqual({
      width: "fit-content",
    });
    expect(writesOf("column", "fixed", "50%").own.base).toEqual({
      width: "50%",
    });
  });

  it("in a Row: grown from nothing, its content's, or set and kept", () => {
    expect(writesOf("row", "fill").own.base).toEqual({
      flexGrow: "1",
      flexShrink: "1",
      flexBasis: "0",
      minWidth: "0",
    });
    expect(writesOf("row", "fit").own.base).toEqual({});
    expect(writesOf("row", "fixed", "12rem").own.base).toEqual({
      width: "12rem",
      flexShrink: "0",
    });
  });

  it("in a Grid: stretched, its content's, or set, placed by the Grid", () => {
    // Stretched itself, whatever the Grid's own Align.
    expect(writesOf("grid", "fill").own.base).toEqual({
      justifySelf: "stretch",
    });
    expect(writesOf("grid", "fit").own.base).toEqual({ width: "fit-content" });
    expect(writesOf("grid", "fixed", "200px").own.base).toEqual({
      width: "200px",
    });
  });

  it("reads every choice back as itself under each parent", () => {
    for (const parent of ["flow", "column", "row", "grid"] as const) {
      for (const choice of ["fill", "fit", "fixed"] as const) {
        const block = writesOf(parent, choice, "240px");
        expect(readChildWidth(block.tiers(), "base", parent)).toEqual(
          choice === "fixed" ? { choice, size: "240px" } : { choice }
        );
      }
    }
  });

  it("reads anything else as Custom", () => {
    const lined = new Block({ alignSelf: "baseline" });
    expect(readChildWidth(lined.tiers(), "base", "column")).toEqual({
      choice: "custom",
    });
    const grown = new Block({ flexGrow: "2" });
    expect(readChildWidth(grown.tiers(), "base", "row")).toEqual({
      choice: "custom",
    });
  });

  it("switches from one choice to another without leaving the last behind", () => {
    const block = writesOf("row", "fixed", "12rem");
    block.apply(planChildWidth(block.tiers(), "base", "row", "fill"));
    expect(block.own.base).toEqual({
      flexGrow: "1",
      flexShrink: "1",
      flexBasis: "0",
      minWidth: "0",
    });
  });
});

describe("Inside its parent: Height in a Grid with lines running down", () => {
  it("replaces a self-alignment no choice writes, where Align isn't offered", () => {
    const vertical = { writingMode: "vertical-rl", rtl: false };
    const fitted = new Block({ justifySelf: "baseline" });
    fitted.flow = vertical;
    fitted.apply(
      planChildHeight(fitted.tiers(), "base", "fit", undefined, "grid")
    );
    expect(readChildHeight(fitted.tiers(), "base", "grid")).toEqual({
      choice: "fit",
    });
    const fixed = new Block({ justifySelf: "baseline" });
    fixed.flow = vertical;
    fixed.apply(
      planChildHeight(fixed.tiers(), "base", "fixed", "80px", "grid")
    );
    expect(readChildHeight(fixed.tiers(), "base", "grid")).toEqual({
      choice: "fixed",
      size: "80px",
    });
    expect(fixed.own.base).toEqual({ height: "80px" });
  });

  it("reads the Fit it writes back as Fit", () => {
    const block = new Block();
    block.flow = { writingMode: "vertical-rl", rtl: false };
    block.apply(
      planChildHeight(block.tiers(), "base", "fit", undefined, "grid")
    );
    expect(readChildHeight(block.tiers(), "base", "grid")).toEqual({
      choice: "fit",
    });
  });
});

describe("Inside its parent: a Fit width carried to a Row", () => {
  it("reads fit-content along a Row as Fit, as in a Stack's flow", () => {
    const block = new Block({ width: "fit-content" });
    expect(readChildWidth(block.tiers(), "base", "row")).toEqual({
      choice: "fit",
    });
    // A width of its own is still Fixed, and a basis of its own Custom.
    expect(
      readChildWidth(new Block({ width: "240px" }).tiers(), "base", "row")
    ).toEqual({ choice: "fixed", size: "240px" });
    expect(
      readChildWidth(
        new Block({ width: "fit-content", flexBasis: "40%" }).tiers(),
        "base",
        "row"
      )
    ).toEqual({ choice: "custom" });
  });
});

describe("Inside its parent under a Row stacked at the edited device", () => {
  it("sizes and reads the child as in a column there", () => {
    const block = new Block({ flexGrow: "1", flexShrink: "1", flexBasis: "0" });
    // The Row's main-axis Fill from the desktop doesn't change what shows.
    expect(readChildWidth(block.tiers(), "sm", "column")).toEqual({
      choice: "fill",
    });
    block.apply(planChildWidth(block.tiers(), "sm", "column", "fit"));
    expect(block.own.sm).toEqual({ width: "fit-content" });
    expect(readChildWidth(block.tiers(), "sm", "column")).toEqual({
      choice: "fit",
    });
  });

  it("lets Fill there replace a width fixed at a wider device", () => {
    const block = new Block({ width: "300px", flexShrink: "0" });
    block.apply(planChildWidth(block.tiers(), "sm", "column", "fill"));
    expect(block.own.sm).toEqual({ width: "auto", alignSelf: "stretch" });
    expect(readChildWidth(block.tiers(), "sm", "column")).toEqual({
      choice: "fill",
    });
  });
});

describe("Inside its parent: Height, under a Row or a Grid", () => {
  it("writes and reads each choice on the cross axis", () => {
    for (const choice of ["fill", "fit", "fixed"] as const) {
      const block = new Block();
      block.apply(planChildHeight(block.tiers(), "base", choice, "80px"));
      expect(readChildHeight(block.tiers(), "base")).toEqual(
        choice === "fixed" ? { choice, size: "80px" } : { choice }
      );
    }
    const fit = new Block();
    fit.apply(planChildHeight(fit.tiers(), "base", "fit"));
    expect(fit.own.base).toEqual({ alignSelf: "start" });
  });
});

describe("Inside its parent: what a choice can't say", () => {
  it("fills the line for an inline-level block in flow", () => {
    const block = new Block({ display: "inline-block" });
    expect(readChildWidth(block.tiers(), "base", "flow")).toEqual({
      choice: "fit",
    });
    block.apply(planChildWidth(block.tiers(), "base", "flow", "fill"));
    expect(block.own.base.width).toBe("100%");
    expect(readChildWidth(block.tiers(), "base", "flow")).toEqual({
      choice: "fill",
    });
  });

  it("reads a Row child's basis of its own as Custom", () => {
    const block = new Block({ flexGrow: "0", flexBasis: "240px" });
    expect(readChildWidth(block.tiers(), "base", "row")).toEqual({
      choice: "custom",
    });
  });
});

describe("Inside its parent with lines running down the screen", () => {
  it("fills a vertical Row's width across it, and its height along it", () => {
    const block = new Block();
    block.flow = { writingMode: "vertical-rl", rtl: false };
    block.apply(planChildWidth(block.tiers(), "base", "row", "fill"));
    // The width is the Row's cross axis there: stretched, not grown.
    expect(block.own.base).toEqual({ alignSelf: "stretch" });
    const tall = new Block();
    tall.flow = { writingMode: "vertical-rl", rtl: false };
    tall.apply(planChildHeight(tall.tiers(), "base", "fill", undefined, "row"));
    expect(tall.own.base).toMatchObject({
      flexGrow: "1",
      flexBasis: "0",
      minHeight: "0",
    });
    expect(readChildHeight(tall.tiers(), "base", "row")).toEqual({
      choice: "fill",
    });
  });
});

describe("Inside its parent with a self-alignment no choice writes", () => {
  it("reads a Fixed child placed by an alignment Align has no word for as Custom", () => {
    const block = new Block({ width: "200px", justifySelf: "baseline" });
    expect(readChildWidth(block.tiers(), "base", "grid")).toEqual({
      choice: "custom",
    });
  });
});

describe("Inside its parent: vertical flow and a parent's Align", () => {
  it("fits an automatic width in vertical flow, and fills it with 100%", () => {
    const block = new Block();
    block.flow = { writingMode: "vertical-rl", rtl: false };
    expect(readChildWidth(block.tiers(), "base", "flow")).toEqual({
      choice: "fit",
    });
    block.apply(planChildWidth(block.tiers(), "base", "flow", "fill"));
    expect(block.own.base.width).toBe("100%");
  });

  it("reads an automatic width under a parent Align that doesn't stretch as Fit", () => {
    // Not stretched, so as wide as its content, where the parent puts it.
    const block = new Block();
    expect(
      readChildSize(block.tiers(), "base", "column", "width", {
        alignItems: "center",
      })
    ).toEqual({ choice: "fit" });
    // Under one that stretches it is Fill, as before.
    expect(
      readChildSize(block.tiers(), "base", "column", "width", {
        alignItems: "stretch",
      })
    ).toEqual({ choice: "fill" });
  });

  it("keeps Fixed under a parent Align that doesn't stretch, and its size editable", () => {
    // Fixed leaves the alignment to the parent, so the block stays centred
    // at the size it was given, and reads as Fixed with that size.
    const grid = new Block();
    grid.apply(
      planChildSize(grid.tiers(), "base", "grid", "width", "fixed", "200px")
    );
    expect(
      readChildSize(grid.tiers(), "base", "grid", "width", {
        justifyItems: "center",
      })
    ).toEqual({ choice: "fixed", size: "200px" });
    const row = new Block();
    row.apply(
      planChildSize(row.tiers(), "base", "row", "height", "fixed", "80px")
    );
    expect(
      readChildSize(row.tiers(), "base", "row", "height", {
        alignItems: "center",
      })
    ).toEqual({ choice: "fixed", size: "80px" });
    // A centring of the block's own is no choice's, so it stays Custom.
    row.own.base.alignSelf = "center";
    expect(readChildSize(row.tiers(), "base", "row", "height")).toEqual({
      choice: "custom",
    });
  });
});

describe("Inside its parent: Fit and Fixed are placed by the parent, or by Align", () => {
  const PLACES = ["parent", "left", "center", "right"] as const;
  /** A block given a width choice, then a place, at the base device. */
  const placed = (
    parent: ParentArrangement,
    choice: "fit" | "fixed",
    place: ChildPlace
  ) => {
    const block = new Block();
    block.apply(planChildWidth(block.tiers(), "base", parent, choice, "300px"));
    block.apply(planChildPlace(block.tiers(), "base", parent, place));
    return block;
  };

  it("writes each place as the block's own self-alignment, and the parent's as none", () => {
    expect(placed("column", "fit", "parent").own.base).toEqual({
      width: "fit-content",
    });
    expect(placed("column", "fit", "left").own.base).toEqual({
      width: "fit-content",
      alignSelf: "flex-start",
    });
    expect(placed("column", "fixed", "center").own.base).toEqual({
      width: "300px",
      alignSelf: "center",
    });
    expect(placed("column", "fit", "right").own.base).toEqual({
      width: "fit-content",
      alignSelf: "flex-end",
    });
    expect(placed("grid", "fit", "left").own.base).toEqual({
      width: "fit-content",
      justifySelf: "start",
    });
    expect(placed("grid", "fixed", "center").own.base).toEqual({
      width: "300px",
      justifySelf: "center",
    });
    expect(placed("grid", "fit", "right").own.base).toEqual({
      width: "fit-content",
      justifySelf: "end",
    });
  });

  it("places a block in a Stack's flow with its inline auto margins", () => {
    expect(placed("flow", "fit", "parent").own.base).toEqual({
      width: "fit-content",
    });
    expect(placed("flow", "fit", "left").own.base).toEqual({
      width: "fit-content",
      marginInlineEnd: "auto",
    });
    expect(placed("flow", "fixed", "center").own.base).toEqual({
      width: "300px",
      marginInlineStart: "auto",
      marginInlineEnd: "auto",
    });
    expect(placed("flow", "fit", "right").own.base).toEqual({
      width: "fit-content",
      marginInlineStart: "auto",
    });
  });

  it("reads every place back as itself, with its width, under each parent", () => {
    for (const parent of ["flow", "column", "grid"] as const) {
      for (const choice of ["fit", "fixed"] as const) {
        for (const place of PLACES) {
          const block = placed(parent, choice, place);
          expect(readChildPlace(block.tiers(), "base", parent)).toBe(place);
          expect(readChildWidth(block.tiers(), "base", parent)).toEqual(
            choice === "fixed" ? { choice, size: "300px" } : { choice }
          );
        }
      }
    }
  });

  it("keeps Fit to its content under a parent that stretches, so it never reads as Fill", () => {
    const block = placed("column", "fit", "parent");
    expect(
      readChildSize(block.tiers(), "base", "column", "width", {
        alignItems: "stretch",
      })
    ).toEqual({ choice: "fit" });
    const cell = placed("grid", "fit", "parent");
    expect(
      readChildSize(cell.tiers(), "base", "grid", "width", {
        justifyItems: "stretch",
      })
    ).toEqual({ choice: "fit" });
  });

  it("reads a block stored with the old left pin as that width with Align: Left", () => {
    const stored = [
      { values: { alignSelf: "flex-start" }, parent: "column", width: "fit" },
      { values: { alignSelf: "start" }, parent: "column", width: "fit" },
      { values: { alignSelf: "self-start" }, parent: "column", width: "fit" },
      {
        values: { width: "320px", alignSelf: "flex-start" },
        parent: "column",
        width: "fixed",
      },
      { values: { justifySelf: "start" }, parent: "grid", width: "fit" },
    ] as const;
    for (const { values, parent, width } of stored) {
      const block = new Block(values);
      expect(readChildWidth(block.tiers(), "base", parent).choice).toBe(width);
      expect(readChildPlace(block.tiers(), "base", parent)).toBe("left");
    }
  });

  it("keeps the place while the width moves between Fit and Fixed, and Fill takes it away", () => {
    const block = placed("column", "fit", "center");
    block.apply(
      planChildWidth(block.tiers(), "base", "column", "fixed", "200px")
    );
    expect(block.own.base).toEqual({ width: "200px", alignSelf: "center" });
    block.apply(planChildWidth(block.tiers(), "base", "column", "fit"));
    expect(block.own.base).toEqual({
      width: "fit-content",
      alignSelf: "center",
    });
    block.apply(planChildWidth(block.tiers(), "base", "column", "fill"));
    expect(block.own.base).toEqual({ alignSelf: "stretch" });
    expect(readChildPlace(block.tiers(), "base", "column")).toBeUndefined();
    const flowing = placed("flow", "fit", "center");
    flowing.apply(planChildWidth(flowing.tiers(), "base", "flow", "fill"));
    expect(flowing.own.base).toEqual({});
  });

  it("starts a block moved off Fill at the parent's place", () => {
    const block = new Block();
    block.apply(planChildWidth(block.tiers(), "base", "column", "fill"));
    block.apply(planChildWidth(block.tiers(), "base", "column", "fit"));
    expect(block.own.base).toEqual({ width: "fit-content" });
    expect(readChildPlace(block.tiers(), "base", "column")).toBe("parent");
  });

  it("cascades a place set at Desktop, and a smaller device's replaces it there only", () => {
    const block = placed("column", "fit", "center");
    expect(readChildPlace(block.tiers(), "sm", "column")).toBe("center");
    block.apply(planChildPlace(block.tiers(), "sm", "column", "right"));
    expect(block.own.sm).toEqual({ alignSelf: "flex-end" });
    expect(readChildPlace(block.tiers(), "sm", "column")).toBe("right");
    expect(readChildPlace(block.tiers(), "base", "column")).toBe("center");
    // The parent's place at the smaller device clears Desktop's there.
    block.apply(planChildPlace(block.tiers(), "sm", "column", "parent"));
    expect(block.own.sm).toEqual({ alignSelf: "auto" });
    expect(readChildPlace(block.tiers(), "sm", "column")).toBe("parent");
  });

  it("names the screen's left and right where the line runs right to left", () => {
    const block = new Block();
    block.flow = { writingMode: "horizontal-tb", rtl: true };
    block.apply(planChildWidth(block.tiers(), "base", "column", "fit"));
    block.apply(planChildPlace(block.tiers(), "base", "column", "left"));
    expect(block.own.base).toEqual({
      width: "fit-content",
      alignSelf: "flex-end",
    });
    expect(readChildPlace(block.tiers(), "base", "column")).toBe("left");
  });

  it("offers no Align for an inline-level block in a Stack's flow, which auto margins don't move", () => {
    const button = new Block({ display: "inline-flex" });
    button.apply(
      planChildWidth(button.tiers(), "base", "flow", "fixed", "200px")
    );
    expect(button.own.base).toEqual({ display: "inline-flex", width: "200px" });
    expect(readChildPlace(button.tiers(), "base", "flow")).toBeUndefined();
    expect(planChildPlace(button.tiers(), "base", "flow", "center")).toEqual(
      []
    );
  });

  it("keeps a Fit width beside an alignment Align has no word for as Custom", () => {
    // Read as Fit, the alignment would hide behind the parent's choice, and
    // the next Width choice would clear it.
    const column = new Block({ width: "fit-content", alignSelf: "baseline" });
    expect(readChildWidth(column.tiers(), "base", "column")).toEqual({
      choice: "custom",
    });
    expect(readChildPlace(column.tiers(), "base", "column")).toBeUndefined();
    const cell = new Block({ width: "fit-content", justifySelf: "baseline" });
    expect(readChildWidth(cell.tiers(), "base", "grid")).toEqual({
      choice: "custom",
    });
    // An alignment Align does say still reads as Fit with its place.
    const centred = new Block({ width: "fit-content", alignSelf: "center" });
    expect(readChildWidth(centred.tiers(), "base", "column")).toEqual({
      choice: "fit",
    });
    expect(readChildPlace(centred.tiers(), "base", "column")).toBe("center");
  });

  it("hints each place's margins from the block's own, as applying it leaves them", () => {
    const block = new Block({
      width: "fit-content",
      marginInlineStart: "16px",
    });
    const hint = (place: ChildPlace) =>
      childPlaceHint(block.tiers(), "base", "flow", place);
    const margins = (start: string, end: string) => [
      { device: "", property: "marginInlineStart", value: start },
      { device: "", property: "marginInlineEnd", value: end },
    ];
    // The author's 16px stays, so no hint claims that side becomes 0.
    expect(hint("left")).toEqual(margins("16px", "auto"));
    expect(hint("parent")).toEqual(margins("16px", "0"));
    expect(planChildPlace(block.tiers(), "base", "flow", "left")).toEqual([
      { device: "base", property: "marginInlineEnd", value: "auto" },
    ]);
    // Placed left, the parent's choice clears the auto side, and says so.
    block.apply(planChildPlace(block.tiers(), "base", "flow", "left"));
    expect(hint("parent")).toEqual(margins("16px", "0"));
    expect(hint("center")).toEqual(margins("auto", "auto"));
    // Under a flex column the self-alignment is hinted, cleared as auto.
    const flexed = new Block({ width: "fit-content" });
    expect(childPlaceHint(flexed.tiers(), "base", "column", "parent")).toEqual([
      { device: "", property: "alignSelf", value: "auto" },
    ]);
  });

  it("reads an explicit normal self-alignment as Left, not as the parent's", () => {
    // Unlike auto, normal doesn't take the parent's Align: a block with a
    // width of its own sits at the start.
    const centred = { alignItems: "center" };
    const fixed = new Block({ width: "200px", alignSelf: "normal" });
    expect(
      readChildSize(fixed.tiers(), "base", "column", "width", centred)
    ).toEqual({ choice: "fixed", size: "200px" });
    expect(readChildPlace(fixed.tiers(), "base", "column", centred)).toBe(
      "left"
    );
    const fitted = new Block({ width: "fit-content", alignSelf: "normal" });
    expect(readChildWidth(fitted.tiers(), "base", "column")).toEqual({
      choice: "fit",
    });
    expect(readChildPlace(fitted.tiers(), "base", "column", centred)).toBe(
      "left"
    );
    const cell = new Block({ width: "fit-content", justifySelf: "normal" });
    expect(
      readChildPlace(cell.tiers(), "base", "grid", { justifyItems: "center" })
    ).toBe("left");
  });

  it("leaves a place a wider device set alone when only the width changes", () => {
    const block = placed("column", "fit", "center");
    block.apply(
      planChildWidth(block.tiers(), "sm", "column", "fixed", "200px")
    );
    // No Align of Mobile's own: the Desktop place still reaches it.
    expect(block.own.sm).toEqual({ width: "200px" });
    block.apply(planChildPlace(block.tiers(), "base", "column", "left"));
    expect(readChildPlace(block.tiers(), "sm", "column")).toBe("left");
  });

  it("keeps a smaller device's own place in a Stack's flow when a wider one's changes", () => {
    const block = placed("flow", "fit", "parent");
    block.own.base.marginInlineEnd = "16px";
    block.apply(planChildPlace(block.tiers(), "sm", "flow", "right"));
    expect(block.own.sm).toEqual({ marginInlineStart: "auto" });
    // Left at Desktop makes its end side auto, which would reach Mobile and
    // center it there; Mobile keeps the end it had, the author's 16px.
    block.apply(planChildPlace(block.tiers(), "base", "flow", "left"));
    expect(readChildPlace(block.tiers(), "base", "flow")).toBe("left");
    expect(readChildPlace(block.tiers(), "sm", "flow")).toBe("right");
    expect(block.own.sm).toEqual({
      marginInlineStart: "auto",
      marginInlineEnd: "16px",
    });
    // A device with no place of its own follows Desktop's.
    expect(readChildPlace(block.tiers(), "md", "flow")).toBe("left");
  });

  it("reads and clears inline auto margins a block kept from a Stack's flow, under a flex column or a Grid", () => {
    // Auto margins outrank a self-alignment, so they say where it sits.
    for (const [parent, property, left] of [
      ["column", "alignSelf", "flex-start"],
      ["grid", "justifySelf", "start"],
    ] as const) {
      const block = new Block({
        width: "fit-content",
        marginInlineStart: "auto",
        marginInlineEnd: "16px",
      });
      expect(readChildPlace(block.tiers(), "base", parent)).toBe("right");
      block.apply(planChildPlace(block.tiers(), "base", parent, "left"));
      // The auto side is cleared; the author's 16px stays.
      expect(block.own.base).toEqual({
        width: "fit-content",
        marginInlineEnd: "16px",
        [property]: left,
      });
      expect(readChildPlace(block.tiers(), "base", parent)).toBe("left");
    }
    const centred = new Block({
      width: "fit-content",
      marginInlineStart: "auto",
      marginInlineEnd: "auto",
    });
    expect(readChildPlace(centred.tiers(), "base", "column")).toBe("center");
    expect(childPlaceHint(centred.tiers(), "base", "column", "parent")).toEqual(
      [
        { device: "", property: "alignSelf", value: "auto" },
        { device: "", property: "marginInlineStart", value: "0" },
        { device: "", property: "marginInlineEnd", value: "0" },
      ]
    );
  });

  it("keeps a block stored with the old left pin at Fit when it goes to the parent's place", () => {
    // Its automatic width was Fit only by the pin: under a parent that
    // stretches, clearing the pin alone would stretch it to Fill.
    for (const [parent, values, items] of [
      ["column", { alignSelf: "flex-start" }, { alignItems: "stretch" }],
      ["grid", { justifySelf: "start" }, { justifyItems: "stretch" }],
    ] as const) {
      const block = new Block(values);
      // Its hint says the width it keeps, as the choice writes it.
      expect(
        childPlaceHint(block.tiers(), "base", parent, "parent").map(
          write => `${write.property}: ${write.value}`
        )
      ).toContain("width: fit-content");
      block.apply(planChildPlace(block.tiers(), "base", parent, "parent"));
      expect(block.own.base).toEqual({ width: "fit-content" });
      expect(
        readChildSize(block.tiers(), "base", parent, "width", items)
      ).toEqual({ choice: "fit" });
      expect(readChildPlace(block.tiers(), "base", parent, items)).toBe(
        "parent"
      );
    }
  });

  it("keeps a smaller device's own self-alignment when a wider device's flow place changes", () => {
    // Desktop lays the block out in flow, Mobile in a flex column: Mobile's
    // Right is its align-self, which Desktop's auto margins would outrank.
    const block = placed("flow", "fit", "parent");
    block.apply(planChildPlace(block.tiers(), "sm", "column", "right"));
    expect(block.own.sm).toEqual({ alignSelf: "flex-end" });
    block.apply(planChildPlace(block.tiers(), "base", "flow", "left"));
    expect(readChildPlace(block.tiers(), "base", "flow")).toBe("left");
    expect(readChildPlace(block.tiers(), "sm", "column")).toBe("right");
    expect(block.own.sm).toEqual({
      alignSelf: "flex-end",
      marginInlineEnd: "0",
    });
  });

  it("keeps a smaller device's place when a wider device clears an auto margin it relied on", () => {
    // Desktop Left gives the end side auto; Mobile adds its own start auto,
    // so it reads Center with the inherited end.
    const block = placed("flow", "fit", "left");
    block.own.sm = { marginInlineStart: "auto" };
    expect(readChildPlace(block.tiers(), "sm", "flow")).toBe("center");
    // Desktop Right clears the end side; Mobile keeps its Center.
    block.apply(planChildPlace(block.tiers(), "base", "flow", "right"));
    expect(readChildPlace(block.tiers(), "base", "flow")).toBe("right");
    expect(readChildPlace(block.tiers(), "sm", "flow")).toBe("center");
  });

  it("keeps a smaller device's parent choice when a wider device's flow place moves to the other side", () => {
    // Desktop Left gives the end side auto; Mobile's parent choice resets
    // that end to 0 at Mobile, which is all it stores.
    const block = placed("flow", "fit", "left");
    block.apply(planChildPlace(block.tiers(), "sm", "flow", "parent"));
    expect(block.own.sm).toEqual({ marginInlineEnd: "0" });
    expect(readChildPlace(block.tiers(), "sm", "flow")).toBe("parent");
    // Desktop Right gives the start side auto, which would reach Mobile and
    // move it to the end there; Mobile keeps its parent's place.
    block.apply(planChildPlace(block.tiers(), "base", "flow", "right"));
    expect(readChildPlace(block.tiers(), "base", "flow")).toBe("right");
    expect(readChildPlace(block.tiers(), "sm", "flow")).toBe("parent");
    // A device with no place of its own follows Desktop's.
    expect(readChildPlace(block.tiers(), "md", "flow")).toBe("right");
  });

  it("counts a 0 with a unit as the same 0 undoing a wider auto", () => {
    // Spacing may store a zero as 0px: it undoes the wider auto just the same.
    const block = placed("flow", "fit", "left");
    block.own.sm = { marginInlineEnd: "0px" };
    block.apply(planChildPlace(block.tiers(), "base", "flow", "right"));
    expect(readChildPlace(block.tiers(), "base", "flow")).toBe("right");
    expect(readChildPlace(block.tiers(), "sm", "flow")).toBe("parent");
  });

  it("lets a wider device's flow place through a smaller one's Spacing that undoes no auto", () => {
    // A Spacing margin other than 0 over the wider auto is spacing, not a
    // place: Desktop's next Align still reaches Mobile.
    const spaced = placed("flow", "fit", "left");
    spaced.own.sm = { marginInlineEnd: "24px" };
    spaced.apply(planChildPlace(spaced.tiers(), "base", "flow", "right"));
    expect(spaced.own.sm).toEqual({ marginInlineEnd: "24px" });
    expect(readChildPlace(spaced.tiers(), "sm", "flow")).toBe("right");
  });

  it("lets a wider device's flow place through a smaller one's 0 where no wider auto reaches", () => {
    // A 0 on a side no wider auto reaches undoes nothing: it is spacing.
    const zeroed = placed("flow", "fit", "parent");
    zeroed.own.sm = { marginInlineEnd: "0" };
    zeroed.apply(planChildPlace(zeroed.tiers(), "base", "flow", "right"));
    expect(zeroed.own.sm).toEqual({ marginInlineEnd: "0" });
    expect(readChildPlace(zeroed.tiers(), "sm", "flow")).toBe("right");
  });

  it("tells a smaller device's 0 from spacing by what reaches it, a shared style's too", () => {
    // A shared style's own 0 at Mobile stops its Desktop auto there: the
    // block's 0 undoes nothing, so Desktop's next Align still reaches it.
    const spaced = placed("flow", "fit", "parent");
    spaced.shared.base = { marginInlineEnd: "auto" };
    spaced.shared.sm = { marginInlineEnd: "0" };
    spaced.own.sm = { marginInlineEnd: "0" };
    spaced.apply(planChildPlace(spaced.tiers(), "base", "flow", "right"));
    expect(spaced.own.sm).toEqual({ marginInlineEnd: "0" });
    expect(readChildPlace(spaced.tiers(), "sm", "flow")).toBe("right");
    // A shared style's auto at Mobile, undone there by the parent's choice:
    // Mobile keeps the parent's place when Desktop's Align moves.
    const kept = placed("flow", "fit", "parent");
    kept.shared.sm = { marginInlineEnd: "auto" };
    kept.apply(planChildPlace(kept.tiers(), "sm", "flow", "parent"));
    expect(kept.own.sm).toEqual({ marginInlineEnd: "0" });
    kept.apply(planChildPlace(kept.tiers(), "base", "flow", "right"));
    expect(readChildPlace(kept.tiers(), "base", "flow")).toBe("right");
    expect(readChildPlace(kept.tiers(), "sm", "flow")).toBe("parent");
  });

  it("reads an automatic width kept from stretching by an auto margin as Fit, with its place", () => {
    // Under a parent that stretches, an inline auto margin set in Spacing
    // stops the stretch: the block is as wide as its content.
    for (const [parent, items, property, left] of [
      ["column", { alignItems: "stretch" }, "alignSelf", "flex-start"],
      ["grid", { justifyItems: "stretch" }, "justifySelf", "start"],
    ] as const) {
      const block = new Block({ marginInlineStart: "auto" });
      expect(
        readChildSize(block.tiers(), "base", parent, "width", items)
      ).toEqual({ choice: "fit" });
      expect(readChildPlace(block.tiers(), "base", parent, items)).toBe(
        "right"
      );
      // Left clears the auto margin and keeps it Fit by Fit's own width.
      block.apply(planChildPlace(block.tiers(), "base", parent, "left"));
      expect(block.own.base).toEqual({
        width: "fit-content",
        [property]: left,
      });
      expect(
        readChildSize(block.tiers(), "base", parent, "width", items)
      ).toEqual({ choice: "fit" });
      expect(readChildPlace(block.tiers(), "base", parent, items)).toBe("left");
      // With no auto margin the same width stretches, and reads Fill.
      expect(
        readChildSize(new Block().tiers(), "base", parent, "width", items)
      ).toEqual({ choice: "fill" });
    }
  });

  it("keeps a self-alignment Align has no word for Custom beside an auto margin, whatever the width", () => {
    // A baseline reads Custom with a width of its own, and with Fit's own
    // width; an automatic width beside an auto margin reads the same.
    for (const width of [undefined, "fit-content", "200px"]) {
      const block = new Block({
        marginInlineStart: "auto",
        alignSelf: "baseline",
        ...(width === undefined ? {} : { width }),
      });
      expect(
        readChildSize(block.tiers(), "base", "column", "width", {
          alignItems: "stretch",
        })
      ).toEqual({ choice: "custom" });
    }
  });

  it("resolves Left and Right self-alignment by the parent's direction, and margins by the block's", () => {
    // A right-to-left block in a left-to-right flex column or Grid: the
    // self-alignment keywords name the parent's sides.
    for (const [parent, property, start, end] of [
      ["column", "alignSelf", "flex-start", "flex-end"],
      ["grid", "justifySelf", "start", "end"],
    ] as const) {
      const block = new Block({ width: "fit-content" });
      block.flow = { writingMode: "horizontal-tb", rtl: true };
      block.parentRtl = false;
      block.apply(planChildPlace(block.tiers(), "base", parent, "left"));
      expect(block.own.base).toEqual({
        width: "fit-content",
        [property]: start,
      });
      expect(readChildPlace(block.tiers(), "base", parent)).toBe("left");
      expect(
        childPlaceHint(block.tiers(), "base", parent, "right").find(
          write => write.property === property
        )?.value
      ).toBe(end);
      // A left-to-right block in a right-to-left parent, the other way.
      const mirrored = new Block({ width: "fit-content" });
      mirrored.parentRtl = true;
      mirrored.apply(planChildPlace(mirrored.tiers(), "base", parent, "left"));
      expect(mirrored.own.base).toEqual({
        width: "fit-content",
        [property]: end,
      });
      expect(readChildPlace(mirrored.tiers(), "base", parent)).toBe("left");
    }
    // self-start and self-end name the block's own sides, as CSS has them.
    const own = new Block({ width: "fit-content", alignSelf: "self-start" });
    own.flow = { writingMode: "horizontal-tb", rtl: true };
    own.parentRtl = false;
    expect(readChildPlace(own.tiers(), "base", "column")).toBe("right");
    // Inline margins are the block's own sides, by its own direction: its
    // end margin auto keeps a right-to-left block to its start, the right.
    const kept = new Block({ width: "fit-content", marginInlineEnd: "auto" });
    kept.flow = { writingMode: "horizontal-tb", rtl: true };
    kept.parentRtl = false;
    expect(readChildPlace(kept.tiers(), "base", "column")).toBe("right");
    const flowing = new Block({ width: "fit-content" });
    flowing.flow = { writingMode: "horizontal-tb", rtl: true };
    flowing.parentRtl = false;
    flowing.apply(planChildPlace(flowing.tiers(), "base", "flow", "left"));
    expect(flowing.own.base).toEqual({
      width: "fit-content",
      marginInlineStart: "auto",
    });
  });

  it("offers Align only where the parent places the block across the screen", () => {
    expect(offersChildPlace("flow")).toBe(true);
    expect(offersChildPlace("column")).toBe(true);
    expect(offersChildPlace("grid")).toBe(true);
    // A Row's blocks go along it, placed by its Spread.
    expect(offersChildPlace("row")).toBe(false);
    expect(
      offersChildPlace("column", { writingMode: "vertical-rl", rtl: false })
    ).toBe(false);
  });
});

describe("where a Row's blocks pack with no Align", () => {
  const LTR = { writingMode: "horizontal-tb", rtl: false };
  const RTL = { writingMode: "horizontal-tb", rtl: true };
  const DOWN_FROM_RIGHT = { writingMode: "vertical-rl", rtl: false };
  const UP_FROM_RIGHT = { writingMode: "vertical-rl", rtl: true };
  const DOWN_FROM_LEFT = { writingMode: "vertical-lr", rtl: false };

  it("packs along the lines at their start, the far end when reversed", () => {
    expect(mainStartPoint(false, false, LTR)).toMatchObject({ x: "left" });
    expect(mainStartPoint(false, true, LTR)).toMatchObject({ x: "right" });
    expect(mainStartPoint(false, false, RTL)).toMatchObject({ x: "right" });
    expect(mainStartPoint(false, true, RTL)).toMatchObject({ x: "left" });
  });

  it("packs down the lines where they run down the screen", () => {
    expect(mainStartPoint(false, false, DOWN_FROM_RIGHT)).toMatchObject({
      y: "top",
    });
    expect(mainStartPoint(false, false, UP_FROM_RIGHT)).toMatchObject({
      y: "bottom",
    });
    expect(mainStartPoint(false, true, DOWN_FROM_RIGHT)).toMatchObject({
      y: "bottom",
    });
  });

  it("packs a stacked Row across the lines, from the side they stack from", () => {
    expect(mainStartPoint(true, false, LTR)).toMatchObject({ y: "top" });
    expect(mainStartPoint(true, true, LTR)).toMatchObject({ y: "bottom" });
    expect(mainStartPoint(true, false, DOWN_FROM_RIGHT)).toMatchObject({
      x: "right",
    });
    expect(mainStartPoint(true, false, DOWN_FROM_LEFT)).toMatchObject({
      x: "left",
    });
  });
});
