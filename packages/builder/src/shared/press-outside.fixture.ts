/**
 * For tests: a press outside a popup, down to the click that ends it.
 *
 * A Radix popover or dialog closes on the click that ends a press outside it,
 * not on the pointerdown that starts it, so a pointerdown alone leaves it open
 * and a test that sends only that can pass without the popup ever closing.
 * For a dispatched click the close lands on a microtask after it, so run this
 * inside an async `act`.
 *
 * @module press-outside.fixture
 */

/** Presses `target` (the page by default) with the primary button. */
export function pressOutside(target: Element = document.body): void {
  const view = target.ownerDocument.defaultView ?? window;
  const init = { bubbles: true, cancelable: true, button: 0 };
  target.dispatchEvent(new view.PointerEvent("pointerdown", init));
  target.dispatchEvent(new view.PointerEvent("pointerup", init));
  target.dispatchEvent(new view.MouseEvent("click", init));
}
