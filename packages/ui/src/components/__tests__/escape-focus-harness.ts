/**
 * What the Escape focus tests of every layer share: an Escape with no timer
 * run after it (the moment a next key could come), Radix's own late return,
 * and a closing animation that keeps a closed layer drawn as a browser does.
 */
import { act, fireEvent } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";

/** Escape where the focus is, with no timer run after it. */
export function escape(
  from: Element = document.activeElement ?? document.body
): void {
  act(() => {
    fireEvent.keyDown(from, { key: "Escape" });
  });
}

/** Radix's own late return: its focus scope's unmount timer. */
export async function afterRadixReturn(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

/**
 * A closing animation, as the layers' own classes draw one in a browser:
 * Radix keeps the closed content drawn until it ends, and its layer with it.
 * jsdom draws no animation, so the style Radix reads names one for each
 * state, read live as a browser's computed style is. Undone when the test
 * ends.
 */
export function animateClosing(): void {
  const computed = window.getComputedStyle.bind(window);
  const spy = vi
    .spyOn(window, "getComputedStyle")
    .mockImplementation((element, pseudo) => {
      const style = computed(element, pseudo);
      return new Proxy(style, {
        get(target, key) {
          if (key !== "animationName") {
            const value: unknown = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
          }
          const state = element.getAttribute("data-state");
          return state === "open"
            ? "enter"
            : state === "closed"
              ? "exit"
              : "none";
        },
      });
    });
  onTestFinished(() => spy.mockRestore());
}

/**
 * The closing animation of `content` ends, as a browser reports it; Radix
 * then removes the content, and its focus scope's return timer starts.
 */
export function endClosing(content: Element): void {
  globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;
  const ended = new Event("animationend");
  Object.defineProperty(ended, "animationName", { value: "exit" });
  act(() => {
    content.dispatchEvent(ended);
  });
}

/** Inside content marked hidden from assistive technology. */
export const isHidden = (element: Element): boolean =>
  element.closest('[aria-hidden="true"]') !== null;
