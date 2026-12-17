/**
 * Whether the editor opens Add by itself on an empty document.
 *
 * An empty page's start area offers "Start typing" beside "＋ Add a block"
 * and the saved section, so a page opens with the left side as the author
 * left it; a component, a saved section or a template, whose start area
 * offers no typing, still opens on Add. A document with blocks opens
 * nothing.
 *
 * @module admin/editor/panels/editor-panels.add-on-open.test
 */
import { describe, expect, it } from "vitest";

import { opensAddOnEmpty } from "./editor-panels";

const BLOCK = { id: "a", type: "core/heading", version: 1, props: {} };

describe("opening Add on an empty document", () => {
  it("leaves an empty page's left side as it was", () => {
    expect(opensAddOnEmpty({ kind: "page", nodes: [] })).toBe(false);
  });

  it.each(["component", "pattern", "template"] as const)(
    "opens Add on an empty %s",
    kind => {
      expect(opensAddOnEmpty({ kind, nodes: [] })).toBe(true);
    }
  );

  it("opens nothing on a document with blocks", () => {
    expect(opensAddOnEmpty({ kind: "component", nodes: [BLOCK] })).toBe(false);
  });
});
