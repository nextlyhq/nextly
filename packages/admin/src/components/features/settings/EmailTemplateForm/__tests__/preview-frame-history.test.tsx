/**
 * A changed preview is drawn in a new frame, never navigated into the old one.
 *
 * A frame whose `srcdoc` changes after it has loaded navigates, and the
 * browser keeps that navigation in the tab's history: Back then steps the
 * preview back rather than leaving the editor, so a person pressing it once
 * stays where they were. A frame's first document adds no entry. jsdom keeps
 * no joint history to measure, so what is asserted is the mechanism: the
 * element holding the new document is not the one that held the old.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PreviewPane } from "../TemplatePreview";

afterEach(cleanup);

function pane(html: string) {
  return <PreviewPane html={html} text="plain" subject="s" format="html" />;
}

describe("a changed preview", () => {
  it("is drawn in a new frame, not navigated into the old one", () => {
    const { rerender } = render(pane("<p>One</p>"));
    const first = screen.getByTitle("Email preview");
    expect(first.getAttribute("srcdoc")).toContain("<p>One</p>");

    rerender(pane("<p>Two</p>"));
    const second = screen.getByTitle("Email preview");
    expect(second.getAttribute("srcdoc")).toContain("<p>Two</p>");
    expect(second).not.toBe(first);
    expect(first.isConnected).toBe(false);
  });

  it("keeps its frame while the document is the same", () => {
    const { rerender } = render(pane("<p>One</p>"));
    const first = screen.getByTitle("Email preview");
    rerender(pane("<p>One</p>"));
    expect(screen.getByTitle("Email preview")).toBe(first);
  });
});
