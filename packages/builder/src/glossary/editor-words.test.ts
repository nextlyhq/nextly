import { describe, expect, it } from "vitest";

import { panelLabel } from "../shell/editor-rail";
import { DESIGN_ACTION_WORDS, EDITOR_WORDS } from "./editor-words";
import { inspectorTabLabels } from "../inspector/inspector-panel";
import { LEFT_PANELS } from "../shell-state";

describe("the editor's words", () => {
  it("names its places with the agreed words, spelled once", () => {
    // The words an author learns the editor by. A rename is one edit here,
    // and this pins the spelling the rest of the editor reads.
    expect(EDITOR_WORDS).toMatchObject({
      add: "Add",
      layers: "Layers",
      pages: "Pages",
      components: "Components",
      design: "Design",
      variables: "Variables",
      sharedStyles: "Shared styles",
      sections: "Sections",
      content: "Content",
      style: "Style",
    });
  });

  it("names the Design tabs and their sections in plain words", () => {
    expect(EDITOR_WORDS).toMatchObject({
      colours: "Colors",
      type: "Text",
      spacing: "Spacing",
      styles: "Styles",
      siteText: "Default text",
      textStyles: "Text styles",
    });
  });

  it("names the right panel's two sides on a page, and the choice between them", () => {
    expect(EDITOR_WORDS).toMatchObject({
      pageSettings: "Page settings",
      block: "Block",
      panelShows: "Panel shows",
    });
  });

  it("leaves the variables' import and export words to the glossary", () => {
    // "Import variables…" and "Export variables (.json)" are the glossary's
    // VARIABLE_WORDS; the ⋯ menu keeps only its own words here.
    expect(DESIGN_ACTION_WORDS).not.toHaveProperty("importTokens");
    expect(DESIGN_ACTION_WORDS).not.toHaveProperty("exportTokens");
  });

  it("names every rail panel from the catalogue", () => {
    // Read through the rail's own function, so a label typed beside the
    // catalogue instead of read from it fails here.
    for (const panel of LEFT_PANELS) {
      expect(panelLabel(panel)).toBe(EDITOR_WORDS[panel]);
    }
  });

  it("names the inspector's tabs from the catalogue", () => {
    expect(inspectorTabLabels()).toEqual([
      EDITOR_WORDS.content,
      EDITOR_WORDS.style,
      EDITOR_WORDS.advanced,
    ]);
  });
});
