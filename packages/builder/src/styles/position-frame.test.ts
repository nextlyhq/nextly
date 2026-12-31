/**
 * Choosing Absolute makes the block's parent its frame: the write that sets
 * the parent Relative, when it isn't positioned, and when no write is made.
 */
import {
  applyOp,
  findNode,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { frameWriteFor } from "./position-frame";
import type { StyleAddress } from "./style-values";

function node(
  id: string,
  type: string,
  extra: Partial<BlockNode> = {}
): BlockNode {
  return { id, type, version: 1, props: {}, ...extra };
}

/** A Section holding a Text, the Section styled as given. */
function page(sectionStyles?: BlockNode["styles"]): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      node("section", "core/section", {
        ...(sectionStyles === undefined ? {} : { styles: sectionStyles }),
        slots: { children: [node("badge", "core/paragraph")] },
      }),
    ],
  } as BlockDocument;
}

const SCHEME: StyleAddress = {
  state: "base",
  breakpoint: "base",
  property: "position",
  path: ["type"],
};

/** The page's devices, widest first: every device, and a phone. */
const DEVICES = ["base", "mobile"];

const anyone = { writable: (): boolean => true, devices: DEVICES };

/** The parent's own scheme on each device after a frame write. */
function schemesAfter(
  document: BlockDocument,
  reading: Parameters<typeof frameWriteFor>[4] = anyone
): Record<string, unknown> {
  const write = frameWriteFor(document, "badge", SCHEME, "absolute", reading);
  if (write?.kind !== "framed") throw new Error("no frame written");
  const after = applyOp(document, write.op).document;
  const styles = findNode(after.nodes, write.parent.id)?.styles as
    | Record<string, Record<string, { position?: { type?: unknown } }>>
    | undefined;
  return Object.fromEntries(
    DEVICES.map(device => [device, styles?.base?.[device]?.position?.type])
  );
}

/** The Section's scheme after the write is applied. */
function frameAfter(document: BlockDocument): unknown {
  const write = frameWriteFor(document, "badge", SCHEME, "absolute", anyone);
  if (write?.kind !== "framed") throw new Error("no frame written");
  const after = applyOp(document, write.op).document;
  const section = findNode(after.nodes, "section");
  const styles = section?.styles as
    | { base?: { base?: { position?: { type?: unknown } } } }
    | undefined;
  return styles?.base?.base?.position?.type;
}

describe("making a block Absolute", () => {
  it("makes a parent that isn't positioned Relative, on every device", () => {
    const write = frameWriteFor(page(), "badge", SCHEME, "absolute", anyone);
    expect(write?.parent.id).toBe("section");
    expect(frameAfter(page())).toBe("relative");
  });

  it("does it when the block is made Absolute on one device only", () => {
    // The frame is the parent's on every device, so the block is framed
    // wherever it is Absolute.
    const write = frameWriteFor(
      page(),
      "badge",
      { ...SCHEME, breakpoint: "mobile" },
      "absolute",
      anyone
    );
    expect(write?.parent.id).toBe("section");
  });

  it("frames a block by the box past a parent that draws no box", () => {
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        node("card", "core/box", {
          slots: {
            children: [
              node("wrap", "core/box", {
                styles: { base: { base: { display: "contents" } } },
                slots: { children: [node("badge", "core/paragraph")] },
              }),
            ],
          },
        }),
      ],
    } as BlockDocument;
    expect(
      frameWriteFor(document, "badge", SCHEME, "absolute", anyone)?.parent.id
    ).toBe("card");
  });

  it("leaves a parent that is positioned already as it is", () => {
    for (const type of ["relative", "absolute", "fixed", "sticky"]) {
      const document = page({ base: { base: { position: { type } } } });
      expect(
        frameWriteFor(document, "badge", SCHEME, "absolute", anyone)
      ).toBeUndefined();
    }
  });

  it("frames it on the devices a parent positioned on one only doesn't", () => {
    // Sticky on a phone, stored: Relative everywhere else, and the phone's
    // own Sticky, which outranks a wider value, is left as it is.
    expect(
      schemesAfter(page({ base: { mobile: { position: { type: "sticky" } } } }))
    ).toEqual({ base: "relative", mobile: "sticky" });
  });

  it("keeps what frames it on a device, from the cascade, where Relative would reach", () => {
    // Sticky on a phone from a shared style: the parent's own Relative for
    // every device would outrank it there, so the phone's Sticky is written
    // back as the parent's own, and the phone is unchanged.
    const applied = (scheme: string | undefined) => ({
      writable: () => true,
      devices: DEVICES,
      applied: (id: string, css: string) =>
        id === "section" && css === "position" ? ["static", scheme] : [],
    });
    for (const type of ["absolute", "fixed", "sticky"]) {
      expect(schemesAfter(page(), applied(type))).toEqual({
        base: "relative",
        mobile: type,
      });
    }
    // Relative there already: the Relative for every device is the same, so
    // the phone needs nothing of its own.
    expect(schemesAfter(page(), applied("relative"))).toEqual({
      base: "relative",
      mobile: undefined,
    });
    // Framed on every device by the cascade: nothing written.
    expect(
      frameWriteFor(page(), "badge", SCHEME, "absolute", {
        writable: () => true,
        devices: DEVICES,
        applied: (id: string, css: string) =>
          id === "section" && css === "position" ? ["sticky", "sticky"] : [],
      })
    ).toBeUndefined();
  });

  it("keeps a device that frames by a transform unpositioned", () => {
    // A transform on a phone frames there already: the Relative written for
    // every device is held off it, so its position stays what it was.
    expect(
      schemesAfter(page({ base: { mobile: { transform: "rotate(2deg)" } } }))
    ).toEqual({ base: "relative", mobile: "static" });
  });

  it("makes a device that frames nothing Relative under a wider own static", () => {
    // Its own Default for every device and nothing on the phone: Relative on
    // both, since the phone takes the wider value.
    expect(
      schemesAfter(page({ base: { base: { position: { type: "static" } } } }))
    ).toEqual({ base: "relative", mobile: undefined });
  });

  it("passes over a parent the cascade draws no box for, on any device", () => {
    // A wrapper made `display: contents` by a shared style, or on one device
    // only: a `relative` on it would frame nothing.
    const document = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        node("card", "core/section", {
          slots: {
            children: [
              node("wrap", "core/section", {
                slots: { children: [node("badge", "core/text")] },
              }),
            ],
          },
        }),
      ],
    } as BlockDocument;
    const reading = {
      writable: () => true,
      devices: DEVICES,
      applied: (id: string, css: string) =>
        id === "wrap" && css === "display" ? ["flex", "contents"] : [],
    };
    expect(
      frameWriteFor(document, "badge", SCHEME, "absolute", reading)?.parent.id
    ).toBe("card");
    // Stored on one device only, where no cascade is compiled.
    const wrap = (document.nodes[0]!.slots!.children as BlockNode[])[0]!;
    wrap.styles = { base: { mobile: { display: "contents" } } };
    expect(
      frameWriteFor(document, "badge", SCHEME, "absolute", anyone)?.parent.id
    ).toBe("card");
  });

  it("makes a parent set to Default Relative", () => {
    const document = page({ base: { base: { position: { type: "static" } } } });
    expect(frameAfter(document)).toBe("relative");
  });

  it("passes over a wrapper whose contents display is spelled any way the browser reads", () => {
    for (const display of ["CONTENTS", " contents ", "\\63 ontents"]) {
      const document = {
        formatVersion: 1,
        kind: "page",
        nodes: [
          node("card", "core/section", {
            slots: {
              children: [
                node("wrap", "core/section", {
                  styles: { base: { base: { display } } },
                  slots: { children: [node("badge", "core/text")] },
                }),
              ],
            },
          }),
        ],
      } as BlockDocument;
      expect(
        frameWriteFor(document, "badge", SCHEME, "absolute", anyone)?.parent.id
      ).toBe("card");
    }
  });

  it("leaves a parent whose block offers no Position as it is, and says so", () => {
    const write = frameWriteFor(page(), "badge", SCHEME, "absolute", {
      ...anyone,
      offersPosition: id => id !== "section",
    });
    // Nothing authored through a Position the parent's block doesn't offer.
    expect(write?.kind).toBe("unoffered");
    expect(write?.parent.id).toBe("section");
    expect(write).not.toHaveProperty("op");
  });

  it("leaves a parent the author may not change as it is, and says so", () => {
    const write = frameWriteFor(page(), "badge", SCHEME, "absolute", {
      writable: id => id !== "section",
      devices: DEVICES,
    });
    // Nothing written to it, and the panel is told why the block is not
    // framed by it.
    expect(write?.kind).toBe("locked");
    expect(write?.parent.id).toBe("section");
    expect(write).not.toHaveProperty("op");
  });

  it("leaves a parent that frames it already without being positioned", () => {
    // A transform, a filter or a size container makes a box the frame of its
    // absolutely placed children; a `relative` over it would only replace or
    // move it.
    const framing: readonly Record<string, string>[] = [
      { transform: "rotate(2deg)" },
      { filter: "blur(2px)" },
      { containerType: "inline-size" },
      { containerType: "size scroll-state" },
      // An escaped spelling of a size container is one.
      { containerType: "\\73 ize" },
    ];
    for (const styles of framing) {
      expect(
        frameWriteFor(
          page({ base: { base: styles } }),
          "badge",
          SCHEME,
          "absolute",
          anyone
        )
      ).toBeUndefined();
    }
    // Through the cascade too, on every device.
    expect(
      frameWriteFor(page(), "badge", SCHEME, "absolute", {
        writable: () => true,
        devices: DEVICES,
        applied: (id: string, css: string) =>
          id === "section" && css === "filter"
            ? ["grayscale(1)", "grayscale(1)"]
            : [],
      })
    ).toBeUndefined();
    // `none` and a scroll-state container frame nothing.
    const plain: readonly Record<string, string>[] = [
      { transform: "none" },
      { filter: " NONE " },
      { containerType: "scroll-state" },
      { containerType: "normal" },
      // Reset to `none`, spelled with an escape, or taken from the parent:
      // the browser draws no effect, so the parent frames nothing yet.
      { transform: "initial" },
      { filter: "unset" },
      { transform: "revert" },
      { filter: "Revert-Layer" },
      { transform: "\\6e one" },
      { transform: "inherit" },
      { containerType: "initial" },
    ];
    for (const styles of plain) {
      expect(
        frameWriteFor(
          page({ base: { base: styles } }),
          "badge",
          SCHEME,
          "absolute",
          anyone
        )?.kind
      ).toBe("framed");
    }
  });

  it("writes nothing for a block at the top of the page, framed by the page", () => {
    expect(
      frameWriteFor(page(), "section", SCHEME, "absolute", anyone)
    ).toBeUndefined();
  });
});

describe("any other edit", () => {
  it("writes no frame", () => {
    for (const value of ["relative", "fixed", "sticky", "static", null]) {
      expect(
        frameWriteFor(page(), "badge", SCHEME, value, anyone)
      ).toBeUndefined();
    }
    // An offset is not the scheme.
    expect(
      frameWriteFor(
        page(),
        "badge",
        { ...SCHEME, path: ["inset", "blockStart"] },
        "absolute",
        anyone
      )
    ).toBeUndefined();
  });
});
