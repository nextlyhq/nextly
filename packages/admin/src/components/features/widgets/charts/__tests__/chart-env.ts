/**
 * What a chart's tests need of jsdom that it does not give.
 *
 * - A size for the chart engine's container. jsdom lays nothing out, so every element measures 0
 *   by 0, and the engine draws nothing at a width of 0. Only the engine's own container is
 *   laid out: `CHART_WIDTH` across and the height the chart set on it, however it is measured,
 *   so a test reads the marks as a card of that width would draw them.
 * - A pointer over a mark. A chart places the pointer by its client position less the drawing's
 *   left and top, which jsdom puts at 0, so a move to a mark's own coordinates is a move over
 *   that mark, as the engine draws it at `CHART_WIDTH`.
 * - The person's reduced-motion setting, which the shared setup always answers "no". A chart
 *   animated in starts its bars at no length, and jsdom never runs the animation on, so a test of
 *   the marks asks for reduced motion and reads them as drawn.
 * - The drawings, loaded with the test file. A chart loads its drawing lazily, and the first
 *   render of one would otherwise load the module and the chart engine inside a test's 1s wait
 *   for `chart-drawing`, which a busy runner can outlast. Loaded here, before any test runs, the
 *   chart's own lazy import finds them already loaded.
 *
 * @module components/features/widgets/charts/__tests__/chart-env
 */
import { act, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

import "../drawn/groups-drawing";
import "../drawn/over-time-drawing";

/** The width the engine's container measures, in pixels. */
export const CHART_WIDTH = 320;

/**
 * Answers the reduced-motion query with `reduced`, and every other query "no". Called again in a
 * test, it changes the answer in place, leaving the engine's container sized.
 */
export function prefersReducedMotion(reduced: boolean): void {
  const answer = window.matchMedia;
  const spy = vi.isMockFunction(answer)
    ? answer
    : vi.spyOn(window, "matchMedia");
  const original = spy.getMockImplementation?.() ?? answer;
  spy.mockImplementation(query => ({
    ...original(query),
    matches: query === "(prefers-reduced-motion: reduce)" ? reduced : false,
  }));
}

/** The height of the card a chart fills, once a test gives it one with `setCardHeight`. */
let cardHeight = 0;

/**
 * Stands the charts of the current test in a card `height` pixels tall, which a chart that fills
 * its card fills, at no less than its least height.
 */
export function setCardHeight(height: number): void {
  cardHeight = height;
}

/**
 * The box the engine's container is laid out in, or `undefined` for any other element: the
 * container is `CHART_WIDTH` across, and a chart that fills its card is drawn at its least
 * height, or the card's height where a test gives the card a taller one.
 */
function engineBox(
  element: Element
): { width: number; height: number } | undefined {
  if (
    !(element instanceof HTMLElement) ||
    !element.classList.contains("recharts-responsive-container")
  ) {
    return undefined;
  }
  const height = element.style.height.endsWith("%")
    ? Math.max(cardHeight, Number.parseFloat(element.style.minHeight) || 0)
    : Number.parseFloat(element.style.height) || 0;
  return { width: CHART_WIDTH, height };
}

/**
 * A getter for `name`, a box length `owner` defines: `side` of `engineBox` for the engine's
 * container, and what jsdom answers for every other element.
 */
function laidOut(
  owner: Element,
  name: "clientWidth" | "clientHeight" | "offsetWidth" | "offsetHeight",
  side: "width" | "height"
): (this: Element) => number {
  const read = Object.getOwnPropertyDescriptor(owner, name)?.get;
  return function (this: Element) {
    const box = engineBox(this);
    return box ? box[side] : Number(read?.call(this) ?? 0);
  };
}

/**
 * Sizes the engine's container for every test in the calling file, and asks for reduced motion
 * unless a test says otherwise with `prefersReducedMotion(false)`.
 *
 * The container is laid out as a browser lays out a box: its client, offset and bounding sizes
 * all agree, with no padding or border. Which of them the engine reads is the engine's own
 * choice (3.11 moved its first measurement from the bounding rectangle to the client size), so
 * every one answers, and the tests read the marks whichever it takes.
 */
export function sizeChartsInTests(): void {
  beforeEach(() => {
    prefersReducedMotion(true);
    cardHeight = 0;
    const element = Element.prototype;
    const html = HTMLElement.prototype;
    // Each getter is made from jsdom's own before any is replaced, so it falls back to jsdom's
    // answer and not to itself.
    const measure = html.getBoundingClientRect;
    const clientWidth = laidOut(element, "clientWidth", "width");
    const clientHeight = laidOut(element, "clientHeight", "height");
    const offsetWidth = laidOut(html, "offsetWidth", "width");
    const offsetHeight = laidOut(html, "offsetHeight", "height");
    vi.spyOn(html, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement
    ) {
      const box = engineBox(this);
      return box ? DOMRect.fromRect(box) : measure.call(this);
    });
    vi.spyOn(element, "clientWidth", "get").mockImplementation(clientWidth);
    vi.spyOn(element, "clientHeight", "get").mockImplementation(clientHeight);
    vi.spyOn(html, "offsetWidth", "get").mockImplementation(offsetWidth);
    vi.spyOn(html, "offsetHeight", "get").mockImplementation(offsetHeight);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
}

/** One animation frame, which the engine waits for before it acts on a pointer move. */
const nextFrame = () =>
  new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

/**
 * Moves the pointer to `x`, `y` over a drawing. The move lands on the drawing itself, as it does
 * in a browser, where the engine's own surface takes no pointer; a frame passes after it, so any
 * work the move schedules has run.
 */
export async function pointAt(
  drawing: HTMLElement,
  x: number,
  y: number
): Promise<void> {
  if (!drawing.querySelector(".recharts-wrapper")) {
    throw new Error("the drawing has no engine wrapper: is it sized?");
  }
  await act(async () => {
    fireEvent.mouseMove(drawing, { clientX: x, clientY: y });
    await nextFrame();
  });
}

/** Moves the pointer over the middle of the bar's track in the row at `index` of a chart of groups. */
export function pointAtRow(drawing: HTMLElement, index: number): Promise<void> {
  const track = drawing.querySelectorAll(".recharts-bar-background-rectangle")[
    index
  ];
  if (!track) throw new Error(`the drawing has no row ${index}`);
  const [x, y, width, height] = ["x", "y", "width", "height"].map(name =>
    Number(track.getAttribute(name))
  ) as [number, number, number, number];
  return pointAt(drawing, x + width / 2, y + height / 2);
}

/**
 * Moves the pointer over the interval at `index` of `count` in a chart over time, at a card that
 * draws its gridlines: the plot runs from their start to their end.
 */
export function pointAtInterval(
  drawing: HTMLElement,
  index: number,
  count: number
): Promise<void> {
  const gridline = drawing.querySelector(".recharts-cartesian-grid line");
  if (!gridline)
    throw new Error(
      "the drawing has no gridlines: is it a medium or large card?"
    );
  const [left, right] = [
    Number(gridline.getAttribute("x1")),
    Number(gridline.getAttribute("x2")),
  ];
  const x = count > 1 ? left + ((right - left) * index) / (count - 1) : left;
  return pointAt(drawing, x, 30);
}
