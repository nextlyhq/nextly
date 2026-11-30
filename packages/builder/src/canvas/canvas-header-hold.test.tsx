// @vitest-environment jsdom

/**
 * The page holds still under a header still drawing: while the header's async
 * blocks (its links to the site's pages, read from the pages collection) are
 * on their way, the page and its regions are kept unpainted, so the page's
 * blocks are first shown where they stay, never pushed down as the header
 * grows. Held only while the canvas first draws, and never for long.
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
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { Canvas } from "./canvas";
import type { CanvasRegion } from "./canvas-regions";
import { HEADER_HOLD_LIMIT_MS } from "./canvas-header-hold";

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
    { source: "canvas-header-hold-test" }
  );
});

afterEach(() => {
  cleanup();
  reads.clear();
  vi.useRealTimers();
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

/** A header drawing `nodes`, as the host hands a Layout's header over. */
function headerOf(nodes: BlockNode[]): CanvasRegion {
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

const name: BlockNode = {
  id: "name",
  type: "acme/text",
  version: 1,
  props: { text: "Acme" },
} as BlockNode;

function pagesNode(id: string, read: string, words: string): BlockNode {
  return {
    id,
    type: "acme/pages",
    version: 1,
    props: { read, words },
  } as BlockNode;
}

function canvasWith(regions: readonly CanvasRegion[] | undefined) {
  return (
    <Canvas
      document={page}
      siteStyles={sheet as never}
      regions={regions}
      onSelect={vi.fn()}
      render={{ styleContext: sheet } as never}
    />
  );
}

/** Whether an element is painted: no box above it hides it. */
function painted(element: Element): boolean {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    if (at instanceof HTMLElement && at.style.visibility === "hidden") {
      return false;
    }
  }
  return true;
}

function pageBody(): HTMLElement {
  return screen.getByText("Page body");
}

/** Lets the microtasks a settled read starts run, and React commit. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("the page under a header still drawing", () => {
  it("is not painted until the header's links arrive, then is shown with them", async () => {
    await act(async () => {
      render(canvasWith([headerOf([name, pagesNode("links", "a", "About")])]));
    });
    await settle();
    // The header's links are on their way: the page waits unpainted, rather
    // than being shown under a short header and pushed down when they come.
    expect(screen.queryByText("About")).toBeNull();
    expect(painted(pageBody())).toBe(false);

    await act(async () => {
      readFor("a").answer();
    });
    await settle();
    const link = screen.getByText("About");
    expect(painted(link)).toBe(true);
    expect(painted(pageBody())).toBe(true);
  });

  it("waits for every block of the header, the late ones too", async () => {
    await act(async () => {
      render(
        canvasWith([
          headerOf([
            pagesNode("first", "a", "About"),
            pagesNode("second", "b", "Pricing"),
          ]),
        ])
      );
    });
    await act(async () => {
      readFor("a").answer();
    });
    await settle();
    expect(screen.getByText("About")).toBeTruthy();
    // The header grows again when the second comes: still held.
    expect(painted(pageBody())).toBe(false);

    await act(async () => {
      readFor("b").answer();
    });
    await settle();
    expect(painted(pageBody())).toBe(true);
  });

  it("is shown anyway once the hold's time is up, under a header that never finishes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      render(canvasWith([headerOf([name, pagesNode("links", "a", "About")])]));
    });
    await settle();
    expect(painted(pageBody())).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(HEADER_HOLD_LIMIT_MS);
    });
    expect(painted(pageBody())).toBe(true);
    expect(painted(screen.getByText("Acme"))).toBe(true);
  });

  it("is never held again once shown, when the header's blocks draw again", async () => {
    const view = await act(async () =>
      render(canvasWith([headerOf([name, pagesNode("links", "a", "About")])]))
    );
    await act(async () => {
      readFor("a").answer();
    });
    await settle();
    expect(painted(pageBody())).toBe(true);
    // The header changes after an edit to it: its new links are read, and
    // the page the author is working on stays in view meanwhile.
    await act(async () => {
      view.rerender(
        canvasWith([headerOf([name, pagesNode("links", "c", "Team")])])
      );
    });
    await settle();
    expect(screen.queryByText("Team")).toBeNull();
    expect(painted(pageBody())).toBe(true);
  });

  it("is painted at once under a header with nothing to wait for, and with no header", async () => {
    const view = await act(async () => render(canvasWith([headerOf([name])])));
    expect(painted(pageBody())).toBe(true);
    expect(painted(screen.getByText("Acme"))).toBe(true);
    view.unmount();
    await act(async () => {
      render(canvasWith(undefined));
    });
    expect(painted(pageBody())).toBe(true);
  });
});
