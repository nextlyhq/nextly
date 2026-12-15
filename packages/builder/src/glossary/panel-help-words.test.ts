/**
 * The panels' help, held to the rule it follows: one short line under a
 * panel's title, anything longer behind its ⓘ, and an empty state whose title
 * is short. A line that grows into a paragraph fails here, by panel.
 */
import { describe, expect, it } from "vitest";

import { CONVERSION_WORDS } from "./editor-words";
import { PANEL_EMPTY_WORDS, PANEL_HELP_WORDS } from "./panel-help-words";

/** The longest line under a panel's title: one line of the narrowest panel. */
const LINE_MAX = 48;
/** The most an ⓘ holds: background, read in a small popup. */
const INFO_MAX = 200;

/** The sentences of a text, by their closing stops. */
function sentences(text: string): number {
  return text.split(/[.!?](?:\s|$)/).filter(part => part.trim() !== "").length;
}

describe("each panel's help", () => {
  for (const [panel, help] of Object.entries(PANEL_HELP_WORDS)) {
    it(`${panel}: a line is one short sentence, the ⓘ a few`, () => {
      const line: string | undefined = "line" in help ? help.line : undefined;
      if (line !== undefined) {
        expect(sentences(line)).toBe(1);
        expect(line.length).toBeLessThanOrEqual(LINE_MAX);
      }
      expect(sentences(help.info)).toBeLessThanOrEqual(3);
      expect(help.info.length).toBeLessThanOrEqual(INFO_MAX);
      // What the ⓘ opens is more than the line says, or it has no reason to be.
      expect(help.info).not.toBe(line);
      expect(help.about).toMatch(/^About /);
    });
  }

  it("says the agreed words on Components", () => {
    expect(PANEL_HELP_WORDS.components.line).toBe(
      "Change one, every page follows."
    );
    expect(PANEL_EMPTY_WORDS.components).toEqual({
      title: "No components yet.",
      line: "Select a block, then ⋯ › Turn into component.",
    });
  });

  it("names each menu item the way the menu does, less its …", () => {
    expect(PANEL_EMPTY_WORDS.components.line).toContain(
      CONVERSION_WORDS.turnIntoComponent.replace("…", "")
    );
    expect(PANEL_EMPTY_WORDS.sections.line).toContain(
      CONVERSION_WORDS.saveAsSection.replace("…", "")
    );
    expect(PANEL_EMPTY_WORDS.sections.line).not.toContain("…");
  });
});

describe("the Design panel's Styles and Text sections", () => {
  it("say what each section does for you in one line, and the rest behind the ⓘ", () => {
    expect(PANEL_HELP_WORDS.blockStyles.line).toBe(
      "Saved styles for each kind of block."
    );
    expect(PANEL_HELP_WORDS.blockStyles.info).toContain("★ marks the default");
    expect(PANEL_HELP_WORDS.sharedStyles.line).toBe(
      "Your own styles for any block."
    );
  });

  it("names Save as shared style the way the menu does, less its …", () => {
    expect(PANEL_EMPTY_WORDS.sharedStyles.line).toBe(
      `Select a block, then ⋯ › ${CONVERSION_WORDS.saveAsSharedStyle.replace("…", "")}.`
    );
  });
});

describe("each panel's empty state", () => {
  for (const panel of [
    "layers",
    "components",
    "sections",
    "sharedStyles",
    "textStyles",
  ] as const) {
    it(`${panel}: a short title, and at most one line under it`, () => {
      const empty = PANEL_EMPTY_WORDS[panel];
      expect(sentences(empty.title)).toBe(1);
      expect(empty.title.length).toBeLessThanOrEqual(32);
      const line: string | undefined = "line" in empty ? empty.line : undefined;
      if (line !== undefined) {
        expect(sentences(line)).toBe(1);
        expect(line.length).toBeLessThanOrEqual(LINE_MAX);
      }
    });
  }
});
