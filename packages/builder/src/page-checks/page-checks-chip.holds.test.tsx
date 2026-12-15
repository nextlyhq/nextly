// @vitest-environment jsdom

/**
 * The checks control and what holds publishing back: the page's fields its
 * Publish would refuse are counted apart from the suggestions, in the chip's
 * name and with its dot in the danger colour, and pressing one shows the
 * field (the editor's Details); pressing a block's check brings the canvas
 * into view before selecting the block.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";

import type {
  AnyBlockDefinition,
  BlockDocument,
} from "@nextlyhq/blocks-engine";

import { PUBLISH_HOLDS_CHECK } from "./fact-checks";
import { IMAGE_ALT_CHECK } from "./image-alt-check";
import { PageChecksChip } from "./page-checks-chip";
import type { PageFacts } from "./page-facts";

vi.mock("../canvas/reveal-node", () => ({ revealNode: vi.fn(() => true) }));

beforeAll(() => {
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(cleanup);

const PICTURE = {
  name: "acme/picture",
  version: 1,
  editor: { label: "Picture" },
  props: {
    mediaId: { label: "Image", role: "content", type: "media" },
    src: { label: "Image address", role: "content", type: "url" },
    alt: { label: "Alt text", role: "content", type: "text" },
    decorative: { label: "Decorative, no alt text", type: "checkbox" },
  },
  render: () => null,
} as unknown as AnyBlockDefinition;

/** A page with one picture missing its alt text: one suggestion. */
const PAGE: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    { id: "a", type: PICTURE.name, version: 1, props: { src: "/a.jpg" } },
  ],
};

const SUMMARY_HELD: PageFacts = {
  publishHolds: [
    { path: "summary", label: "Summary", message: "Summary is required." },
  ],
};

function mount(facts: PageFacts | undefined) {
  const editor = { document: PAGE, select: vi.fn(), askSetting: vi.fn() };
  const onShowField = vi.fn();
  const onShowCanvas = vi.fn();
  render(
    <PageChecksChip
      editor={editor}
      canvas={document.createElement("div")}
      blocks={type => (type === PICTURE.name ? PICTURE : undefined)}
      checks={[PUBLISH_HOLDS_CHECK, IMAGE_ALT_CHECK]}
      {...(facts === undefined ? {} : { facts })}
      onShowField={onShowField}
      onShowCanvas={onShowCanvas}
    />
  );
  return { editor, onShowField, onShowCanvas };
}

const chip = () => screen.getByRole("button", { name: /^\d+ checks?/ });

describe("the checks control and what holds publishing back", () => {
  it("names how many hold publishing back and how many are suggestions", () => {
    mount(SUMMARY_HELD);
    expect(chip().textContent).toBe("2 checks");
    expect(chip().getAttribute("aria-label")).toBe(
      "2 checks: 1 holds back publishing, 1 suggestion"
    );
    expect(chip().hasAttribute("data-holds")).toBe(true);
  });

  it("says nothing holds publishing back where the editor knows it", () => {
    mount({ publishHolds: [] });
    expect(chip().getAttribute("aria-label")).toBe(
      "1 check: Nothing holds back publishing, 1 suggestion"
    );
    expect(chip().hasAttribute("data-holds")).toBe(false);
  });

  it("claims nothing about publishing where the editor doesn't know what holds it", () => {
    mount(undefined);
    expect(chip().getAttribute("aria-label")).toBe("1 check: 1 suggestion");
  });

  it("shows the field a hold is about, selecting no block", () => {
    const { editor, onShowField, onShowCanvas } = mount(SUMMARY_HELD);
    fireEvent.click(chip());
    fireEvent.click(screen.getByRole("button", { name: /^Summary\./ }));
    expect(onShowField).toHaveBeenCalledWith("summary");
    expect(onShowCanvas).not.toHaveBeenCalled();
    expect(editor.select).not.toHaveBeenCalled();
    expect(editor.askSetting).not.toHaveBeenCalled();
  });

  it("brings the canvas into view before a block's check selects it", () => {
    const { editor, onShowField, onShowCanvas } = mount(SUMMARY_HELD);
    fireEvent.click(chip());
    fireEvent.click(
      screen
        .getAllByRole("button")
        .find(each =>
          each.getAttribute("aria-label")?.includes("Picture")
        ) as HTMLElement
    );
    expect(onShowCanvas).toHaveBeenCalledTimes(1);
    expect(onShowField).not.toHaveBeenCalled();
    expect(editor.askSetting).toHaveBeenCalledWith(
      "a",
      expect.objectContaining({ id: "alt" })
    );
    // The canvas first, so the setting opens on a block in view.
    expect(onShowCanvas.mock.invocationCallOrder[0]).toBeLessThan(
      editor.askSetting.mock.invocationCallOrder[0] ?? 0
    );
  });
});
