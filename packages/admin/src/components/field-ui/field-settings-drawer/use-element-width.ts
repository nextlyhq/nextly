import { useLayoutEffect, useState } from "react";

/**
 * An element's width, measured before paint and again whenever it changes,
 * or `null` where it has none to measure (no layout: a server render, a test).
 */
export function useElementWidth(element: {
  current: HTMLElement | null;
}): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const current = element.current;
    if (!current) return;
    const measure = () =>
      setWidth(current.getBoundingClientRect().width || null);
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(current);
    return () => observer.disconnect();
  }, [element]);
  return width;
}
