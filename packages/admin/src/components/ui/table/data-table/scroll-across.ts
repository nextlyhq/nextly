import { useLayoutEffect, useState } from "react";

/**
 * Whether the table in a box is wider than the box, so that the box scrolls
 * across: measured before paint and again whenever the box or the table
 * changes size (rows arriving widen a table without resizing its box).
 * Without `ResizeObserver` (a server render, a test) it is measured once, and
 * a box that cannot be measured reads as fitting.
 *
 * Takes the element rather than a ref, so a box mounted after the first
 * render (a list that drew its error first) is measured when it arrives.
 */
export function useTableScrollsAcross(box: HTMLElement | null): boolean {
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => setScrolls(box.scrollWidth > box.clientWidth);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    const table = box.querySelector("table");
    if (table) observer.observe(table);
    return () => observer.disconnect();
  }, [box]);
  return scrolls;
}
