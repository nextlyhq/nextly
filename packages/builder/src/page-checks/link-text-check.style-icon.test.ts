/**
 * A Button whose only icon comes from the style it wears is an icon button
 * to Page checks, as it is on the page: named by its Screen reader label.
 */
import type {
  BlockDocument,
  BlockNode,
  NamedClass,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { LINK_TEXT_CHECK } from "./link-text-check";
import { runPageChecks } from "./page-checks";

const arrowStyle: NamedClass = {
  id: "look-arrow",
  slug: "button-arrow",
  orderIndex: 1,
  blockType: "core/button",
  styles: {},
  icon: "lucide:arrow-right",
};

function findings(props: Record<string, unknown>) {
  const node: BlockNode = {
    id: "b",
    type: "core/button",
    version: 1,
    props: { label: "", href: "/shop", ...props },
    classes: [arrowStyle.id],
  };
  const document: BlockDocument = {
    formatVersion: 1,
    kind: "page",
    nodes: [node],
  };
  return runPageChecks({ document, namedClasses: [arrowStyle] }, [
    LINK_TEXT_CHECK,
  ]).findings;
}

describe("a Button with only its style's icon, in Page checks", () => {
  it("is an icon button with no label, fixed in Screen reader label", () => {
    expect(findings({})).toEqual([
      expect.objectContaining({
        nodeId: "b",
        what: "Icon button has no label",
        fix: { tab: "content", id: "ariaLabel" },
      }),
    ]);
  });

  it("is a button with no words when set to No icon", () => {
    expect(findings({ icon: "none" })).not.toEqual([
      expect.objectContaining({ what: "Icon button has no label" }),
    ]);
  });
});
