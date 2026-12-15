// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { measureTopBar, topBarStage } from "./top-bar-room";

/**
 * How far the top bar gives way: crowded while its controls, the title at
 * its floor and every word and tool drawn, need more than its room; tight
 * while they still do with every word aside. The browser test
 * (`builder-chrome-fit.spec.ts`) holds the order on a real bar; these hold
 * the arithmetic, and what a bar with no layout reads as.
 *
 * @module top-bar-room.test
 */
describe("topBarStage", () => {
  const column = (controls: number, words = 0, tools = 0) => ({
    controls,
    words,
    tools,
  });
  /**
   * A bar 1000 wide with 16 of gaps and a centre of 200 (with 40 of tools),
   * leaving its outer columns 784, or 742 with the centre's tools drawn: 371
   * each while the end needs no more.
   */
  const room = (
    start: ReturnType<typeof column>,
    end: ReturnType<typeof column>,
    centreTools = 0
  ) => ({
    available: 1000,
    gaps: 16,
    start,
    centre: column(200 - centreTools, 0, centreTools),
    end,
  });

  it("is roomy while every column fits with every word and tool", () => {
    expect(topBarStage(room(column(300), column(400)))).toEqual({
      crowded: false,
      tight: false,
    });
  });

  it("is crowded, not tight, once the words are what does not fit", () => {
    // 300 + 450 + 55 of words is past 784; without the words it fits.
    expect(topBarStage(room(column(300, 55), column(450)))).toEqual({
      crowded: true,
      tight: false,
    });
  });

  it("is crowded and tight at once where it has no words to step aside", () => {
    expect(topBarStage(room(column(340), column(460)))).toEqual({
      crowded: true,
      tight: true,
    });
  });

  it("is crowded where the start runs past half though the bar has room", () => {
    // 420 + 250 is well inside 784, but the grid gives the start 392.
    expect(topBarStage(room(column(380, 40), column(250)))).toEqual({
      crowded: true,
      tight: false,
    });
  });

  it("lets the start take what an end of more than half leaves it", () => {
    // The end takes 500 of 784, leaving the start 284.
    expect(topBarStage(room(column(280), column(500)))).toEqual({
      crowded: false,
      tight: false,
    });
  });

  it("is tight while the controls need more than the room with every word aside", () => {
    expect(topBarStage(room(column(300, 55), column(500)))).toEqual({
      crowded: true,
      tight: true,
    });
  });

  it("stays tight while the tools it hid would not fit back", () => {
    // The centre's 40 of tools hidden, the columns fit in 824; drawn again,
    // in 784, they would not.
    expect(topBarStage(room(column(300, 55), column(500), 40))).toEqual({
      crowded: true,
      tight: true,
    });
  });

  it("is crowded but not tight once the tools fit back and the words do not", () => {
    expect(topBarStage(room(column(300, 55), column(460), 40))).toEqual({
      crowded: true,
      tight: false,
    });
  });

  it("reads a width that rounds to the room as fitting", () => {
    expect(topBarStage(room(column(384.4), column(400)))).toEqual({
      crowded: false,
      tight: false,
    });
  });
});

describe("measureTopBar", () => {
  it("counts a hidden word's whole width, which a clipped word still reports", () => {
    const bar = document.createElement("header");
    const end = document.createElement("div");
    end.setAttribute("data-topbar", "end");
    const word = document.createElement("span");
    word.setAttribute("data-topbar-word", "");
    word.style.position = "absolute";
    Object.defineProperty(word, "scrollWidth", { value: 47 });
    end.append(word);
    bar.append(end);
    document.body.append(bar);
    expect(measureTopBar(bar).end.words).toBe(47);
    bar.remove();
  });

  it("leaves out a word that is drawn, whose width the controls already hold", () => {
    const bar = document.createElement("header");
    const end = document.createElement("div");
    end.setAttribute("data-topbar", "end");
    const word = document.createElement("span");
    word.setAttribute("data-topbar-word", "");
    Object.defineProperty(word, "scrollWidth", { value: 47 });
    end.append(word);
    bar.append(end);
    document.body.append(bar);
    expect(measureTopBar(bar).end.words).toBe(0);
    bar.remove();
  });

  it("counts a tool that has stepped aside at its whole drawn width", () => {
    const bar = document.createElement("header");
    const centre = document.createElement("div");
    centre.setAttribute("data-topbar", "centre");
    const tool = document.createElement("button");
    tool.setAttribute("data-topbar-tight", "");
    tool.style.position = "absolute";
    // An invisible tool keeps its border box, wider than its scroll box.
    Object.defineProperty(tool, "offsetWidth", { value: 28 });
    Object.defineProperty(tool, "scrollWidth", { value: 26 });
    centre.append(tool);
    bar.append(centre);
    document.body.append(bar);
    expect(measureTopBar(bar).centre.tools).toBe(28);
    expect(measureTopBar(bar).centre.words).toBe(0);
    bar.remove();
  });

  it("measures a tight bar's rows at the gaps they had while roomy", () => {
    const bar = document.createElement("header");
    bar.style.columnGap = "8px";
    const start = document.createElement("div");
    start.setAttribute("data-topbar", "start");
    start.style.columnGap = "8px";
    const end = document.createElement("div");
    end.setAttribute("data-topbar", "end");
    for (const row of [start, end]) {
      for (let index = 0; index < 3; index += 1) {
        row.append(document.createElement("button"));
      }
    }
    bar.append(start, end);
    document.body.append(bar);
    // Roomy: two gaps of 8 in the start's row, one of 8 between columns.
    const roomy = measureTopBar(bar);
    expect(roomy.gaps).toBe(8);
    expect(roomy.start.controls).toBe(16);
    // Tight, the rows draw at 4, but are measured at the 8 they take back,
    // so the bar does not read as fitting only because it is tight.
    bar.setAttribute("data-tight", "");
    bar.style.columnGap = "4px";
    start.style.columnGap = "4px";
    const tight = measureTopBar(bar);
    expect(tight.gaps).toBe(8);
    expect(tight.start.controls).toBe(16);
    bar.remove();
  });
});
