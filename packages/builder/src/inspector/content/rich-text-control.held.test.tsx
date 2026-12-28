// @vitest-environment jsdom
/**
 * A generated passage held for the person's role: a disabled fieldset does
 * not stop typing in a `contenteditable`, so the passage reads the hold
 * itself and is read-only, as a held exposed passage is. Without a hold it
 * edits as before.
 */
import type { PageEditKind, PropSchema } from "@nextlyhq/blocks-engine";
import { heading } from "@nextlyhq/blocks-react/blocks";
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EditorAllowedEditsContext } from "../../rights/editor-rights";
import { HeldForRole } from "../held-for-role";

import type { ContentServices } from "./content-services";
import { RichTextControl } from "./rich-text-control";

afterEach(() => cleanup());

const services = {
  loadRichTextEditor: vi.fn(async () => ({ attach: vi.fn() })),
} as unknown as ContentServices;

/** A whole passage (a Rich text's), and a heading's one line of words. */
const PASSAGES: readonly (readonly [string, PropSchema])[] = [
  ["a whole passage", { type: "richText", role: "content" } as PropSchema],
  ["a heading's words", heading.props?.text as PropSchema],
];

function renderHeld(
  allowed: ReadonlySet<PageEditKind> | undefined,
  schema: PropSchema
) {
  render(
    <EditorAllowedEditsContext.Provider value={allowed}>
      <HeldForRole kind="content">
        <RichTextControl
          id="words"
          prop={{
            name: "text",
            schema,
            value: undefined,
            supported: true,
            options: [],
            offered: true,
            readOnly: false,
          }}
          disabled={false}
          onCommit={() => undefined}
          services={services}
        />
      </HeldForRole>
    </EditorAllowedEditsContext.Provider>
  );
  return screen.getByRole("textbox");
}

describe("a generated passage held for the person's role", () => {
  for (const [name, schema] of PASSAGES) {
    it(`is read-only for a role without words and images: ${name}`, () => {
      const box = renderHeld(new Set(["structure", "layout"]), schema);
      expect(box.getAttribute("aria-readonly")).toBe("true");
    });

    it(`edits as before for a role with words and images: ${name}`, () => {
      const box = renderHeld(new Set(["content"]), schema);
      expect(box.getAttribute("aria-readonly")).toBe("false");
    });
  }
});
