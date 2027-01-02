/**
 * A person at the page, for the tests of a button that takes a press only
 * from one (`usePersonsPress`): whether they have the page in front of them,
 * and what a mouse, a finger, a key and assistive technology send when they
 * use it. The clock is Vitest's.
 */
import { act, fireEvent } from "@testing-library/react";
import { vi } from "vitest";

const page = { visible: true, focused: true };

/**
 * Fake the clock's timers and put the page in front. The page's own promises
 * still settle by themselves. Undone by `leavePage`.
 */
export function comeToPage(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  page.visible = true;
  page.focused = true;
  // jsdom says a page is focused only while one of its elements is.
  Object.defineProperty(document, "hasFocus", {
    configurable: true,
    value: () => page.focused,
  });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (page.visible ? "visible" : "hidden"),
  });
}

export function leavePage(): void {
  vi.useRealTimers();
  Reflect.deleteProperty(document, "hasFocus");
  Reflect.deleteProperty(document, "visibilityState");
}

/** Change what the page answers about itself, with no event to say so. */
export function setPage(now: Partial<typeof page>): void {
  Object.assign(page, now);
}

/** The window loses or gains the focus, as the browser tells it. */
export function setFocused(focused: boolean): void {
  setPage({ focused });
  fireEvent(window, new Event(focused ? "focus" : "blur"));
}

/** The page is hidden or shown, as the browser tells it. */
export function setVisible(visible: boolean): void {
  setPage({ visible });
  fireEvent(document, new Event("visibilitychange"));
}

export function wait(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

type Place = readonly [x: number, y: number];

/** The mouse is reported at `at`, with no button down. */
export function mouseAt([screenX, screenY]: Place): void {
  fireEvent.pointerMove(document.body, {
    pointerType: "mouse",
    screenX,
    screenY,
  });
}

/** The mouse moves across the page. */
export function moveMouse(): void {
  mouseAt([10, 10]);
  mouseAt([60, 40]);
}

/** A mouse button, a finger or another pointer goes down on `target`. */
export function pointerDown(
  target: Element,
  pointerType = "mouse",
  [screenX, screenY]: Place = [200, 200]
): void {
  fireEvent.pointerDown(target, { pointerType, screenX, screenY, buttons: 1 });
}

/** It comes up there again, which makes the click. */
export function pointerUp(target: Element, pointerType = "mouse"): void {
  fireEvent.pointerUp(target, { pointerType });
  fireEvent.click(target, { detail: 1 });
}

export function press(
  target: Element,
  pointerType = "mouse",
  at?: Place
): void {
  pointerDown(target, pointerType, at);
  pointerUp(target, pointerType);
}

/** Enter on the focused `button`: the click comes as the key goes down. */
export function pressEnter(button: Element, repeat = false): void {
  fireEvent.keyDown(button, { key: "Enter", repeat });
  fireEvent.click(button, { detail: 0 });
}

/** The click assistive technology makes: no key and no pointer before it. */
export function pressByAssistiveTechnology(button: Element): void {
  fireEvent.click(button, { detail: 0 });
}
