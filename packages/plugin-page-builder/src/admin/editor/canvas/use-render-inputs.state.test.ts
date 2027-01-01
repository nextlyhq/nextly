/**
 * The interaction state the editor shows is one the selected block offers:
 * Disabled, held while a Box is shown, shows as Normal on it, so nothing is
 * written there that saving refuses. (Selecting another block on its own
 * goes back to Normal in the inspector, per R-60; this is the derivation
 * the canvas reads whatever the held state is.)
 *
 * @module admin/editor/canvas/use-render-inputs.state.test
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { shownStyleStateFor } from "./use-render-inputs";

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => clearBlocks());

const PAGE = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    { id: "button", type: "core/button", version: 1, props: {} },
    { id: "box", type: "core/box", version: 1, props: {} },
  ],
} as BlockDocument;

const shown = (editing: "disabled" | "hover", selected: string) =>
  shownStyleStateFor(editing, PAGE, [selected], selected);

describe("the state shown for the selected block", () => {
  it("shows Disabled on a Button", () => {
    expect(shown("disabled", "button")).toBe("disabled");
  });

  it("shows Normal on a Box while Disabled is the state chosen", () => {
    expect(shown("disabled", "box")).toBe("base");
  });

  it("keeps a state every block offers", () => {
    expect(shown("hover", "box")).toBe("hover");
  });
});
