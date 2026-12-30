/**
 * The DOM matchers the page's suites assert with, and the browser globals the
 * admin's components reach for as they load, which jsdom leaves out: a
 * development reload stream the admin opens wherever a window exists, and the
 * media queries its layout asks. Each global is filled in only where a DOM
 * exists and it is absent, so the node suites, and a real implementation, are
 * left alone.
 */
import "@testing-library/jest-dom/vitest";

if ("document" in globalThis) {
  if (!("EventSource" in globalThis)) {
    Object.defineProperty(globalThis, "EventSource", {
      configurable: true,
      writable: true,
      value: class {
        addEventListener(): void {}
        removeEventListener(): void {}
        close(): void {}
      },
    });
  }
  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
}

export {};
