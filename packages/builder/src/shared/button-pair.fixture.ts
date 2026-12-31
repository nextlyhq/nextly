/**
 * For tests: how a popup's Cancel and its main button are drawn, as the
 * shared button decides it. Its variant is on `data-slot` ("button.outline")
 * and its height is the one `h-[…]` class its size gives it, so two buttons
 * of one height carry the same class. jsdom lays nothing out, so the class
 * is what can be compared; the captures show the drawn heights.
 *
 * @module button-pair.fixture
 */

/** The shared button's height class on `button`, or "" where it has none. */
export function heightClass(button: HTMLElement): string {
  return (
    button.className.split(/\s+/).find(name => name.startsWith("h-[")) ?? ""
  );
}

/** The shared button's variant on `button`: "outline", "default", …. */
export function variantOf(button: HTMLElement): string {
  return (button.getAttribute("data-slot") ?? "").replace(/^button\./, "");
}
