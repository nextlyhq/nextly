// @vitest-environment jsdom

/**
 * The page holds still under a header still drawing: a header drawn whole
 * before, at the same width, is kept at that height while its async blocks
 * (its links to the site's pages, read from the pages collection) are on their
 * way, so the page's blocks are painted at once where they stay, never pushed
 * down as the header grows. Nothing is hidden meanwhile.
 *
 * jsdom lays nothing out, so a drawn region's size is given here: 40px high
 * with no links, 190px once its links are drawn, as the site's header is.
 */
import {
  clearBlocks,
  COMPONENT_INSTANCE_TYPE,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { Canvas } from "./canvas";
import { REGION_HEIGHTS_KEY } from "./canvas-region-reserve";
import { REGION_ATTRIBUTE, type CanvasRegion } from "./canvas-regions";

/** A read the test answers when it chooses. */
interface Held {
  readonly promise: Promise<void>;
  readonly answer: () => void;
}

function held(): Held {
  let answer = (): void => undefined;
  const promise = new Promise<void>(resolve => {
    answer = resolve;
  });
  return { promise, answer };
}

/** The reads the header's async blocks wait on, by the name in their props. */
const reads = new Map<string, Held>();

function readFor(name: string): Held {
  let read = reads.get(name);
  if (read === undefined) {
    read = held();
    reads.set(name, read);
  }
  return read;
}

/** The width every element is laid out at, which a test may change. */
const layout = { width: 1200 };

beforeAll(() => {
  registerBlocks(
    [
      {
        name: "acme/text",
        version: 1,
        description: "A block.",
        example: { props: {} },
        render: ({
          className,
          props,
        }: {
          className: string;
          props: { text?: string };
        }) => createElement("p", { className }, props.text),
      },
      {
        name: "acme/pages",
        version: 1,
        description: "Links to the site's pages, read as a list does.",
        example: { props: {} },
        render: async ({
          className,
          props,
        }: {
          className: string;
          props: { read: string; words: string };
        }) => {
          await readFor(props.read).promise;
          return createElement(
            "nav",
            { className },
            createElement("a", { href: "/about" }, props.words)
          );
        },
      },
    ] as never,
    { source: "canvas-region-reserve-test" }
  );
});

beforeEach(() => {
  window.localStorage.clear();
  layout.width = 1200;
  // A drawn region is 40px high, and 190px once its links are drawn.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      if (!this.hasAttribute(REGION_ATTRIBUTE)) return 0;
      return this.querySelector("nav") === null ? 40 : 190;
    }
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    () => layout.width
  );
});

afterEach(() => {
  cleanup();
  reads.clear();
  vi.restoreAllMocks();
});

afterAll(clearBlocks);

const page: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    { id: "p", type: "acme/text", version: 1, props: { text: "Page body" } },
  ],
} as BlockDocument;

const sheet = { breakpoints: { viewport: [], container: [] } };

/** A header with the site's name and its links, as the host hands it over. */
function headerWith(words: string, read: string): CanvasRegion {
  const nodes: BlockNode[] = [
    { id: "name", type: "acme/text", version: 1, props: { text: "Acme" } },
    { id: "links", type: "acme/pages", version: 1, props: { read, words } },
  ] as BlockNode[];
  return {
    area: "header",
    document: {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "nextly-region-header",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId: "header-component" },
        },
      ],
    } as BlockDocument,
    definitions: new Map([
      [
        "header-component",
        { formatVersion: 1, kind: "component", nodes } as BlockDocument,
      ],
    ]),
    label: "Site header, from the Main header & footer",
    badge: "Site header · Main",
    name: "Site header",
  };
}

function canvasWith(header: CanvasRegion) {
  return (
    <Canvas
      document={page}
      siteStyles={sheet as never}
      regions={[header]}
      onSelect={vi.fn()}
      render={{ styleContext: sheet } as never}
    />
  );
}

function drawnHeader(): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    `[${REGION_ATTRIBUTE}="header"]`
  );
  if (found === null) throw new Error("no header drawn");
  return found;
}

/** Lets the microtasks a settled read starts run, and React commit. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/**
 * Opens the editor on the page under `header`, lets its links arrive and
 * closes it again: the header has been drawn whole once at this width.
 */
async function openedOnce(header: CanvasRegion, read: string): Promise<void> {
  const view = await act(async () => render(canvasWith(header)));
  await act(async () => {
    readFor(read).answer();
  });
  await settle();
  expect(screen.getByText("About")).toBeTruthy();
  view.unmount();
  // The next open reads the links afresh, as a reload does.
  reads.clear();
}

describe("a header still drawing", () => {
  it("is kept at the height it was last drawn whole while its links are on their way", async () => {
    const header = headerWith("About", "a");
    await openedOnce(header, "a");

    await act(async () => {
      render(canvasWith(header));
    });
    await settle();
    // The links are not in yet, and the header already stands as tall as it
    // will: the page is painted below it, where it stays.
    expect(screen.queryByText("About")).toBeNull();
    expect(drawnHeader().style.minHeight).toBe("190px");
    expect(screen.getByText("Page body")).toBeTruthy();

    await act(async () => {
      readFor("a").answer();
    });
    await settle();
    expect(screen.getByText("About")).toBeTruthy();
    // Let go once whole: the header is as tall as what it draws.
    expect(drawnHeader().style.minHeight).toBe("");
  });

  it("reserves nothing for a header never drawn whole in this browser", async () => {
    await act(async () => {
      render(canvasWith(headerWith("About", "a")));
    });
    await settle();
    expect(drawnHeader().style.minHeight).toBe("");
  });

  it("reserves nothing for a header changed since it was drawn whole", async () => {
    await openedOnce(headerWith("About", "a"), "a");
    await act(async () => {
      render(canvasWith(headerWith("Team", "b")));
    });
    await settle();
    expect(drawnHeader().style.minHeight).toBe("");
  });

  it("reserves nothing at a width the header was never drawn whole at", async () => {
    const header = headerWith("About", "a");
    await openedOnce(header, "a");
    layout.width = 390;
    await act(async () => {
      render(canvasWith(header));
    });
    await settle();
    expect(drawnHeader().style.minHeight).toBe("");
  });

  it("keeps a few heights in this browser's storage, under one key", async () => {
    await openedOnce(headerWith("About", "a"), "a");
    const kept = JSON.parse(
      window.localStorage.getItem(REGION_HEIGHTS_KEY) ?? "{}"
    ) as Record<string, number>;
    expect(Object.values(kept)).toEqual([190]);
    expect(Object.keys(kept)[0]).toMatch(/^header:[0-9a-z]+@1200$/);
  });

  it("still draws, keeping nothing, where storage refuses", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("refused");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("refused");
    });
    await openedOnce(headerWith("About", "a"), "a");
    await act(async () => {
      render(canvasWith(headerWith("About", "a")));
    });
    await settle();
    expect(drawnHeader().style.minHeight).toBe("");
    expect(screen.getByText("Page body")).toBeTruthy();
  });
});

describe("a region's direction", () => {
  it("is read from its own words, so the page's direction is read past it", async () => {
    // The content around the regions takes its direction from its first
    // letter that has one (`dir="auto"`), which skips an element stating a
    // direction of its own: a site header in English, drawn first, would
    // otherwise set an Urdu page left to right.
    await act(async () => render(canvasWith(headerWith("About", "dir"))));
    expect(drawnHeader().getAttribute("dir")).toBe("auto");
  });
});
