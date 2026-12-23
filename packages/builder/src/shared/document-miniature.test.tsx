// @vitest-environment jsdom

/**
 * The picture part: what it draws, when, and what it shows instead.
 *
 * Each case names the broken version it rules out:
 *
 * - The documents are drawn by the renderer, top to bottom. A part that drew
 *   only the first, or its own stand-in, fails the order case.
 * - Nothing is drawn until the box is seen. A part that drew on mount would
 *   hold a panel up for every row in it.
 * - A document seen once in the session is drawn at once on a later mount.
 * - No documents shows the empty-frame icon; a host's "can't be drawn", a
 *   throw while drawing and a block the renderer left a placeholder for show
 *   the type icon and no page.
 * - The previewed mode is stated on the drawn page as the site's theme marker,
 *   both ways; with no mode none is stated, and the ground takes the device's
 *   scheme, as the canvas's does, rather than the admin's.
 * - A host handing the same documents in a new list (every panel re-render)
 *   does not draw them again: a picture that did would rerun the renderer for
 *   every tile on each keystroke in the panel's search.
 * - A picture that could not be drawn is drawn once what it lacked arrives (a
 *   component's definition read after the panel opened).
 *
 * @module document-miniature.test
 */
import {
  DARK_MODE_ATTRIBUTE,
  type AnyBlockDefinition,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import type { BlockResolver } from "@nextlyhq/blocks-react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentMiniature, type MiniatureRender } from "./document-miniature";
import { createMiniatureSession } from "./miniature-surface";

/** A block that draws its text, and one that throws. */
const BLOCKS: Record<string, AnyBlockDefinition> = {
  "acme/text": {
    name: "acme/text",
    version: 1,
    description: "Text.",
    example: { props: {} },
    render: ({ props }: { props: { text?: string } }) =>
      createElement("p", { "data-testid": "drawn" }, props.text ?? ""),
  } as never,
  "acme/links": {
    name: "acme/links",
    version: 1,
    description: "A link and a button, as a header's buttons draw.",
    example: { props: {} },
    render: ({ props }: { props: { text?: string } }) =>
      createElement(
        "nav",
        { "data-testid": "drawn" },
        createElement(
          "a",
          { href: "/contact", className: "acme-button", tabIndex: 0 },
          props.text ?? ""
        ),
        createElement(
          "button",
          { type: "button", className: "acme-menu" },
          "Menu"
        )
      ),
  } as never,
  "acme/controls": {
    name: "acme/controls",
    version: 1,
    description: "A list, two disclosures and a linked SVG.",
    example: { props: {} },
    render: () =>
      createElement(
        "div",
        { "data-testid": "drawn" },
        createElement(
          "select",
          { defaultValue: "b", className: "acme-select" },
          createElement("option", { value: "a" }, "Alpha"),
          createElement("option", { value: "b" }, "Bravo")
        ),
        createElement(
          "details",
          { className: "acme-closed" },
          createElement("summary", null, "Shut"),
          createElement("p", null, "Hidden body")
        ),
        createElement(
          "details",
          { className: "acme-open", open: true },
          createElement("summary", null, "Open"),
          createElement("p", null, "Shown body")
        ),
        createElement("input", {
          type: "checkbox",
          defaultChecked: true,
          className: "acme-tick",
        }),
        createElement("input", {
          className: "acme-valued",
          defaultValue: "Ada",
        }),
        createElement("input", {
          className: "acme-hinted",
          placeholder: "Your name",
        }),
        createElement("input", { className: "acme-send", type: "submit" }),
        createElement(
          "map",
          { name: "acme-map" },
          createElement("area", {
            className: "acme-area",
            href: "/details",
            shape: "rect",
            coords: "0,0,10,10",
            alt: "Details",
          })
        ),
        createElement("input", {
          className: "acme-secret",
          type: "hidden",
          defaultValue: "token",
        }),
        createElement("textarea", {
          className: "acme-note",
          placeholder: "A note",
        }),
        createElement("textarea", {
          className: "acme-written",
          defaultValue: "Written",
        }),
        createElement("video", {
          className: "acme-video",
          autoPlay: true,
          muted: true,
        }),
        createElement(
          "svg",
          { className: "acme-svg" },
          createElement("a", { href: "/svg" }, createElement("text", null, "S"))
        )
      ),
  } as never,
  "acme/hidden-broken": {
    name: "acme/hidden-broken",
    version: 1,
    description: "A closed disclosure whose body holds a placeholder.",
    example: { props: {} },
    render: () =>
      createElement(
        "details",
        { "data-testid": "drawn" },
        createElement("summary", null, "More"),
        createElement("div", { "data-nx-block-placeholder": "" })
      ),
  } as never,
  "acme/sheet": {
    name: "acme/sheet",
    version: 1,
    description: "A late stylesheet, then a link.",
    example: { props: {} },
    render: () =>
      createElement(
        "div",
        { "data-testid": "drawn" },
        createElement("link", { rel: "stylesheet", href: "/late.css" }),
        createElement("a", { href: "/x" }, "Late")
      ),
  } as never,
  "acme/frame": {
    name: "acme/frame",
    version: 1,
    description: "A frame holding the given document, as an embed's poster.",
    example: { props: {} },
    render: ({ props }: { props: { text?: string } }) =>
      createElement("iframe", {
        "data-testid": "drawn",
        className: "acme-frame",
        title: "Frame",
        srcDoc: props.text ?? "",
      }),
  } as never,
  "acme/named": {
    name: "acme/named",
    version: 1,
    description: "A block that gives itself an id.",
    example: { props: {} },
    render: ({ props }: { props: { text?: string } }) =>
      createElement(
        "p",
        { "data-testid": "drawn", id: "acme-named" },
        props.text ?? ""
      ),
  } as never,
  "acme/broken": {
    name: "acme/broken",
    version: 1,
    description: "Throws.",
    example: { props: {} },
    render: () => {
      throw new Error("cannot draw");
    },
  } as never,
};

const RESOLVER: BlockResolver = { get: type => BLOCKS[type] };

const RENDER: MiniatureRender = { blocks: RESOLVER, siteStyles: false };

function doc(id: string, text: string, type = "acme/text"): BlockDocument {
  return {
    formatVersion: 1,
    kind: "pattern",
    nodes: [{ id, type, version: 1, props: { text } }],
  } as BlockDocument;
}

const HEADER = doc("00000000-0000-4000-8000-0000000000a1", "Header");
const FOOTER = doc("00000000-0000-4000-8000-0000000000a2", "Footer");

/** An observer whose callback the test fires, recording what it watched. */
function stubObserver(): { show: () => void; watched: Element[] } {
  const callbacks: IntersectionObserverCallback[] = [];
  const watched: Element[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        callbacks.push(callback);
      }
      observe(element: Element): void {
        watched.push(element);
      }
      disconnect(): void {}
    }
  );
  return {
    watched,
    show: () => {
      for (const callback of callbacks) {
        callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      }
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function texts(container: HTMLElement): string[] {
  return [...container.querySelectorAll('[data-testid="drawn"]')].map(
    element => element.textContent ?? ""
  );
}

describe("a picture of documents", () => {
  it("draws each document with the renderer, top to bottom, inert", () => {
    const { container } = render(
      <DocumentMiniature
        documents={[HEADER, FOOTER]}
        render={RENDER}
        session={createMiniatureSession()}
      />
    );
    expect(texts(container)).toEqual(["Header", "Footer"]);
    const surface = container.querySelector('[data-slot="picture-surface"]');
    expect(surface?.hasAttribute("inert")).toBe(true);
    // The whole picture is the row's, never read on its own.
    expect(
      container.querySelector(".nx-picture")?.getAttribute("aria-hidden")
    ).toBe("true");
  });

  it("draws nothing until its box is on screen", () => {
    const observer = stubObserver();
    const { container } = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={RENDER}
        session={createMiniatureSession()}
      />
    );
    expect(texts(container)).toEqual([]);
    expect(observer.watched).toEqual([container.querySelector(".nx-picture")]);
    act(() => observer.show());
    expect(texts(container)).toEqual(["Header"]);
  });

  it("draws a document seen before in the session at once", () => {
    const session = createMiniatureSession();
    const first = stubObserver();
    const shown = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={RENDER}
        session={session}
      />
    );
    act(() => first.show());
    shown.unmount();

    // Never shown this time: drawn from the session's memory alone.
    stubObserver();
    const { container } = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={RENDER}
        session={session}
      />
    );
    expect(texts(container)).toEqual(["Header"]);
  });

  it("scales a document seen before to its box, drawn in the same render as the box", () => {
    // The box is 128px wide: a tenth of the 1280px the document is laid out at.
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains("nx-picture") ? 128 : 0;
      });
    const session = createMiniatureSession();
    session.seen.add(HEADER);
    const { container } = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={RENDER}
        session={session}
      />
    );
    const scaled = container.querySelector<HTMLElement>(
      '[data-slot="picture-scaled"]'
    );
    expect(scaled?.style.transform).toBe("scale(0.1)");
    width.mockRestore();
  });

  it("shows the empty-frame icon for a document with no blocks", () => {
    const blank = {
      formatVersion: 1,
      kind: "pattern",
      nodes: [],
    } as unknown as BlockDocument;
    const { container } = render(
      <DocumentMiniature
        documents={[blank]}
        render={RENDER}
        session={createMiniatureSession()}
      />
    );
    expect(
      container.querySelector(".nx-picture")?.getAttribute("data-state")
    ).toBe("empty");
  });

  it("shows the type icon, and keeps the editor up, when a block's returned component throws", () => {
    function Broken(): React.JSX.Element {
      throw new Error("cannot draw");
    }
    const resolver: BlockResolver = {
      get: type =>
        type === "acme/inner"
          ? ({
              name: "acme/inner",
              version: 1,
              description: "Returns a component that throws.",
              example: { props: {} },
              render: () => createElement("div", null, createElement(Broken)),
            } as never)
          : BLOCKS[type],
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <DocumentMiniature
        documents={[
          doc("00000000-0000-4000-8000-0000000000d1", "", "acme/inner"),
        ]}
        render={{ ...RENDER, blocks: resolver }}
        session={createMiniatureSession()}
      />
    );
    expect(
      container.querySelector(".nx-picture")?.getAttribute("data-state")
    ).toBe("failed");
    quiet.mockRestore();
  });

  it("scopes each drawn document's stylesheet, so two with the same block ids stay apart", () => {
    const styled: MiniatureRender = {
      ...RENDER,
      styleContext: {
        breakpoints: {
          viewport: [{ id: "base", label: "Desktop" }],
          container: [],
        },
      },
    };
    const { container } = render(
      <>
        <DocumentMiniature
          documents={[HEADER, FOOTER]}
          render={styled}
          session={createMiniatureSession()}
        />
        <DocumentMiniature
          documents={[HEADER]}
          render={styled}
          session={createMiniatureSession()}
        />
      </>
    );
    const roots = [
      ...container.querySelectorAll(".nx-picture__document > *"),
    ].map(root => root.className);
    expect(roots).toHaveLength(3);
    // Each root carries a scope class of its own beside the shared root class.
    const scopes = roots.map(name =>
      name.split(/\s+/).find(part => part.startsWith("nx-picture-scope-"))
    );
    expect(scopes.every(scope => scope !== undefined)).toBe(true);
    expect(new Set(scopes).size).toBe(3);
  });

  it("shows the empty-frame icon with nothing to draw", () => {
    const { container } = render(
      <DocumentMiniature
        documents={[]}
        render={RENDER}
        session={createMiniatureSession()}
      />
    );
    const picture = container.querySelector(".nx-picture");
    expect(picture?.getAttribute("data-state")).toBe("empty");
    expect(picture?.querySelector(".nx-picture__empty")).not.toBeNull();
    expect(picture?.querySelector('[data-slot="picture-surface"]')).toBeNull();
  });

  it("shows the type icon, and no page, when the host says it can't be drawn", () => {
    const { container } = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={RENDER}
        icon="layout"
        failed
        session={createMiniatureSession()}
      />
    );
    const picture = container.querySelector(".nx-picture");
    expect(picture?.getAttribute("data-state")).toBe("failed");
    expect(picture?.querySelector(".nx-block-icon")).not.toBeNull();
    expect(texts(container)).toEqual([]);
  });

  it("shows the type icon, not a broken picture, when drawing throws", () => {
    // React reports the caught throw; the picture is what is under test.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = doc(
      "00000000-0000-4000-8000-0000000000b1",
      "",
      "acme/broken"
    );
    const { container } = render(
      <DocumentMiniature
        documents={[broken]}
        render={RENDER}
        session={createMiniatureSession()}
      />
    );
    const picture = container.querySelector(".nx-picture");
    expect(picture?.getAttribute("data-state")).toBe("failed");
    expect(picture?.querySelector(".nx-block-icon")).not.toBeNull();
    expect(picture?.querySelector('[data-slot="picture-surface"]')).toBeNull();
  });

  it("shows the type icon when a block in it can't be drawn", () => {
    // A type no block is registered for: what a deleted component or a
    // removed plugin leaves in a saved section.
    const unknown = doc(
      "00000000-0000-4000-8000-0000000000c1",
      "",
      "acme/gone"
    );
    const { container } = render(
      <DocumentMiniature
        documents={[HEADER, unknown]}
        render={RENDER}
        session={createMiniatureSession()}
      />
    );
    const picture = container.querySelector(".nx-picture");
    expect(picture?.getAttribute("data-state")).toBe("failed");
    expect(texts(container)).toEqual([]);
  });

  it("shows the type icon when a block gives up after the drawing, with no size change", async () => {
    const { container } = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={RENDER}
        session={createMiniatureSession()}
      />
    );
    const picture = container.querySelector(".nx-picture");
    expect(picture?.getAttribute("data-state")).toBe("drawn");
    // What an async block that rejects leaves in place of its fallback: a
    // hidden placeholder, which need not change the drawing's size.
    await act(async () => {
      const placeholder = document.createElement("span");
      placeholder.setAttribute("data-nx-block-placeholder", "");
      placeholder.hidden = true;
      container.querySelector(".nx-picture__page")?.append(placeholder);
      // The observer of the drawing's content answers as a microtask.
      await Promise.resolve();
    });
    expect(picture?.getAttribute("data-state")).toBe("failed");
  });

  it.each(["light", "dark"] as const)(
    "draws the page in the %s preview when the canvas is previewed so",
    mode => {
      const { container } = render(
        <DocumentMiniature
          documents={[HEADER]}
          render={RENDER}
          mode={mode}
          session={createMiniatureSession()}
        />
      );
      const page = container.querySelector(".nx-picture__page");
      expect(page?.getAttribute(DARK_MODE_ATTRIBUTE)).toBe(mode);
      expect(
        container.querySelector<HTMLElement>(".nx-picture")?.style.colorScheme
      ).toBe(mode);
      expect(texts(container)).toEqual(["Header"]);
    }
  );

  it("states no mode when none is previewed, as the canvas draws the page's own", () => {
    const { container } = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={RENDER}
        session={createMiniatureSession()}
      />
    );
    expect(
      container
        .querySelector(".nx-picture__page")
        ?.hasAttribute(DARK_MODE_ATTRIBUTE)
    ).toBe(false);
  });

  it("takes the device's scheme for its ground when none is previewed", () => {
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: query === "(prefers-color-scheme: dark)",
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList
    );
    const { container } = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={RENDER}
        session={createMiniatureSession()}
      />
    );
    expect(
      container.querySelector<HTMLElement>(".nx-picture")?.style.colorScheme
    ).toBe("dark");
    // The scheme only: the page still draws in its own mode.
    expect(
      container
        .querySelector(".nx-picture__page")
        ?.hasAttribute(DARK_MODE_ATTRIBUTE)
    ).toBe(false);
  });

  it("does not draw the same documents again when handed them in a new list", () => {
    let draws = 0;
    const counting: MiniatureRender = {
      blocks: {
        get: type =>
          type === "acme/text"
            ? ({
                ...BLOCKS["acme/text"],
                render: ({ props }: { props: { text?: string } }) => {
                  draws += 1;
                  return createElement(
                    "p",
                    { "data-testid": "drawn" },
                    props.text ?? ""
                  );
                },
              } as never)
            : undefined,
      },
      siteStyles: false,
    };
    const session = createMiniatureSession();
    const { rerender } = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={counting}
        session={session}
      />
    );
    const before = draws;
    expect(before).toBeGreaterThan(0);
    rerender(
      <DocumentMiniature
        documents={[HEADER]}
        render={counting}
        session={session}
      />
    );
    expect(draws).toBe(before);
  });

  it("draws a picture that could not be drawn once what it lacked arrives", () => {
    const lacking: MiniatureRender = {
      blocks: { get: () => undefined },
      siteStyles: false,
    };
    const session = createMiniatureSession();
    const { container, rerender } = render(
      <DocumentMiniature
        documents={[HEADER]}
        render={lacking}
        session={session}
      />
    );
    expect(
      container.querySelector(".nx-picture")?.getAttribute("data-state")
    ).toBe("failed");
    rerender(
      <DocumentMiniature
        documents={[HEADER]}
        render={RENDER}
        session={session}
      />
    );
    expect(
      container.querySelector(".nx-picture")?.getAttribute("data-state")
    ).toBe("drawn");
    expect(texts(container)).toEqual(["Header"]);
  });
});

describe("a picture drawn with its links as plain text", () => {
  const LINKS = doc(
    "00000000-0000-4000-8000-0000000000a3",
    "Contact us",
    "acme/links"
  );

  /** The picture inside a row that is itself a link, as a Pages-panel row is. */
  function inRow(linksAsText: boolean) {
    return render(
      <a href="/row" data-testid="row">
        <DocumentMiniature
          documents={[LINKS]}
          render={RENDER}
          session={createMiniatureSession()}
          linksAsText={linksAsText}
        />
      </a>
    );
  }

  /** React's own report of an element nested where HTML forbids it. */
  function nestingErrors(spy: { mock: { calls: unknown[][] } }): string[] {
    return spy.mock.calls
      .map((call: unknown[]) => call.map(String).join(" "))
      .filter((text: string) =>
        /cannot be a descendant of|cannot contain a nested/.test(text)
      );
  }

  it("puts no link or control inside the row's link, and React reports no nesting", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByTestId } = inRow(true);
    const row = getByTestId("row");
    expect(
      row.querySelectorAll(
        "a, button, input, select, textarea, label, summary, details, iframe"
      )
    ).toHaveLength(0);
    expect(row.querySelectorAll("[tabindex]")).toHaveLength(0);
    expect(nestingErrors(errors)).toEqual([]);
    errors.mockRestore();
  });

  it("draws the same words with the same classes, as plain text", () => {
    const { getByTestId } = inRow(true);
    const drawn = getByTestId("row").querySelector('[data-testid="drawn"]');
    expect(drawn?.textContent).toBe("Contact usMenu");
    const link = drawn?.querySelector(".acme-button");
    expect(link?.tagName).toBe("SPAN");
    expect(link?.getAttribute("href")).toBeNull();
    expect(drawn?.querySelector(".acme-menu")?.tagName).toBe("SPAN");
  });

  it("keeps the real drawing off screen, outside the row, and removes it with the picture", () => {
    const shown = inRow(true);
    const source = document.body.querySelector('[data-slot="picture-source"]');
    expect(source).not.toBeNull();
    expect(source?.closest("a")).toBeNull();
    expect(source?.hasAttribute("inert")).toBe(true);
    expect(source?.querySelector('a[href="/contact"]')).not.toBeNull();
    shown.unmount();
    expect(
      document.body.querySelector('[data-slot="picture-source"]')
    ).toBeNull();
  });

  it("follows the drawing when it changes", async () => {
    const session = createMiniatureSession();
    const shown = render(
      <DocumentMiniature
        documents={[LINKS]}
        render={RENDER}
        session={session}
        linksAsText
      />
    );
    const next = doc(
      "00000000-0000-4000-8000-0000000000a4",
      "Book a visit",
      "acme/links"
    );
    shown.rerender(
      <DocumentMiniature
        documents={[next]}
        render={RENDER}
        session={session}
        linksAsText
      />
    );
    // The copy is rewritten when the off-screen drawing changes, which an
    // observer reports after the render.
    await waitFor(() =>
      expect(
        shown.container.querySelector('[data-slot="picture-surface"]')
          ?.textContent
      ).toBe("Book a visitMenu")
    );
  });

  it("shows a list's chosen option, a closed disclosure's summary, and keeps an SVG link drawn", () => {
    const controls = doc(
      "00000000-0000-4000-8000-0000000000a5",
      "",
      "acme/controls"
    );
    const { container } = render(
      <DocumentMiniature
        documents={[controls]}
        render={RENDER}
        session={createMiniatureSession()}
        linksAsText
      />
    );
    const visible = container.querySelector('[data-slot="picture-surface"]');
    // One option, the chosen one: never the whole list as text.
    expect(visible?.querySelector(".acme-select")?.textContent).toBe("Bravo");
    // A closed disclosure shows its summary only; an open one, everything.
    expect(visible?.querySelector(".acme-closed")?.textContent).toBe("Shut");
    expect(visible?.querySelector(".acme-open")?.textContent).toBe(
      "OpenShown body"
    );
    // SVG's own link, drawn as the group it is, with no address.
    expect(visible?.querySelector(".acme-svg g")).not.toBeNull();
    expect(visible?.querySelector(".acme-svg a")).toBeNull();
    // A field shows its value, else its placeholder; a submit its label.
    expect(visible?.querySelector(".acme-valued")?.textContent).toBe("Ada");
    const hinted = visible?.querySelector(".acme-hinted");
    expect(hinted?.textContent).toBe("Your name");
    expect(hinted?.hasAttribute("data-nx-picture-placeholder")).toBe(true);
    expect(visible?.querySelector(".acme-send")?.textContent).toBe("Submit");
    // An image map's area is drawn as nothing to follow.
    expect(visible?.querySelector(".acme-area")?.tagName).toBe("SPAN");
    // A hidden field stays hidden: no box, no text.
    const secret = visible?.querySelector<HTMLElement>(".acme-secret");
    expect(secret?.textContent).toBe("");
    expect(secret?.style.display).not.toBe("inline-flex");
    // A text area shows its value, else its placeholder in its colour.
    const note = visible?.querySelector(".acme-note");
    expect(note?.textContent).toBe("A note");
    expect(note?.hasAttribute("data-nx-picture-placeholder")).toBe(true);
    expect(visible?.querySelector(".acme-written")?.textContent).toBe(
      "Written"
    );
    // The copy's media are a still: they never play or load ahead.
    const video = visible?.querySelector(".acme-video");
    expect(video?.hasAttribute("autoplay")).toBe(false);
    expect(video?.getAttribute("preload")).toBe("none");
    // A checked box, which the browser draws itself, drawn as a ticked box.
    const tick = visible?.querySelector<HTMLElement>(".acme-tick");
    expect(tick?.tagName).toBe("SPAN");
    expect(tick?.textContent).toBe("✓");
    expect(tick?.style.borderStyle).toBe("solid");
    expect(
      visible?.querySelectorAll("select, details, summary, input")
    ).toHaveLength(0);
  });

  it("leaves nothing in the finished copy that can be followed, focused, edited or handled", () => {
    const { container } = render(
      <DocumentMiniature
        documents={[
          LINKS,
          doc("00000000-0000-4000-8000-0000000000a9", "", "acme/controls"),
        ]}
        render={RENDER}
        session={createMiniatureSession()}
        linksAsText
      />
    );
    const visible = container.querySelector('[data-slot="picture-surface"]');
    if (visible === null) throw new Error("no picture");
    expect(
      visible.querySelectorAll(
        "[href], [tabindex], [contenteditable], [draggable], a, area, button, input, select, textarea, iframe, summary, details, label, embed, object"
      )
    ).toHaveLength(0);
    for (const element of visible.querySelectorAll("*")) {
      for (const { name } of element.attributes) {
        expect(name.startsWith("on"), `${element.tagName} ${name}`).toBe(false);
      }
    }
  });

  it("draws off screen inside the admin's root, where its styles are, and outside the row", () => {
    const { getByTestId } = render(
      <div className="nextly-admin" data-testid="admin">
        <a href="/row">
          <DocumentMiniature
            documents={[LINKS]}
            render={RENDER}
            session={createMiniatureSession()}
            linksAsText
          />
        </a>
      </div>
    );
    const source = getByTestId("admin").querySelector(
      '[data-slot="picture-source"]'
    );
    expect(source?.parentElement).toBe(getByTestId("admin"));
    expect(source?.closest("a")).toBeNull();
  });

  it("draws anew when it is asked to draw links as text after it was drawn", () => {
    // In a plain box, not a link: React reports a nesting once per run, and
    // the last case here is the one that watches for it.
    const session = createMiniatureSession();
    const shown = render(
      <div data-testid="row">
        <DocumentMiniature
          documents={[LINKS]}
          render={RENDER}
          session={session}
        />
      </div>
    );
    expect(
      shown.getByTestId("row").querySelector('a[href="/contact"]')
    ).not.toBeNull();
    shown.rerender(
      <div data-testid="row">
        <DocumentMiniature
          documents={[LINKS]}
          render={RENDER}
          session={session}
          linksAsText
        />
      </div>
    );
    const row = shown.getByTestId("row");
    expect(row.querySelectorAll("a, button")).toHaveLength(0);
    expect(row.textContent).toBe("Contact usMenu");
  });

  it("shows the type icon for a placeholder the copy leaves out with a closed disclosure", () => {
    const hidden = doc(
      "00000000-0000-4000-8000-0000000000a6",
      "",
      "acme/hidden-broken"
    );
    const { container } = render(
      <DocumentMiniature
        documents={[hidden]}
        render={RENDER}
        session={createMiniatureSession()}
        linksAsText
      />
    );
    expect(
      container.querySelector(".nx-picture")?.getAttribute("data-state")
    ).toBe("failed");
  });

  it("is copied again when a stylesheet in its drawing finishes loading", async () => {
    const sheet = doc("00000000-0000-4000-8000-0000000000a7", "", "acme/sheet");
    const { container } = render(
      <DocumentMiniature
        documents={[sheet]}
        render={RENDER}
        session={createMiniatureSession()}
        linksAsText
      />
    );
    const page = container.querySelector(
      '[data-slot="picture-surface"] .nx-picture__page'
    );
    const shown = page?.firstElementChild;
    expect(shown).not.toBeNull();
    // The sheet's own copy is left out; the drawing's stays and applies.
    expect(page?.querySelector("link")).toBeNull();
    const source = document.body.querySelector('[data-slot="picture-source"]');
    source?.querySelector("link")?.dispatchEvent(new Event("load"));
    await waitFor(() => expect(page?.firstElementChild).not.toBe(shown));
  });

  it("gives its drawing the previewed scheme without reading the frame's computed style", () => {
    // A computed style read while a panel has just been drawn makes the
    // browser restyle the whole page then and there.
    const read = vi.spyOn(window, "getComputedStyle");
    const { container } = render(
      <DocumentMiniature
        documents={[LINKS]}
        render={RENDER}
        session={createMiniatureSession()}
        mode="dark"
        linksAsText
      />
    );
    const frame = container.querySelector(".nx-picture");
    expect(read.mock.calls.some(([element]) => element === frame)).toBe(false);
    const source = document.body.querySelector<HTMLElement>(
      '[data-slot="picture-source"]'
    );
    expect(source?.style.colorScheme).toBe("dark");
    read.mockRestore();
  });

  it("is copied again at a new width, its markup unchanged", () => {
    const session = createMiniatureSession();
    const shown = render(
      <DocumentMiniature
        documents={[LINKS]}
        render={RENDER}
        session={session}
        renderWidth={1280}
        linksAsText
      />
    );
    const page = shown.container.querySelector(
      '[data-slot="picture-surface"] .nx-picture__page'
    );
    const before = page?.firstElementChild;
    shown.rerender(
      <DocumentMiniature
        documents={[LINKS]}
        render={RENDER}
        session={session}
        renderWidth={1440}
        linksAsText
      />
    );
    expect(before).not.toBeNull();
    expect(page?.firstElementChild).not.toBe(before);
  });

  /** A core/embed click-to-load poster, exactly as the embed writes it. */
  function embedPoster(body: string): string {
    return (
      '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="color-scheme" content="light dark">' +
      '<meta name="referrer" content="strict-origin-when-cross-origin">' +
      "<style>html,body{margin:0;height:100%;background:transparent}a{color:#fff}</style>" +
      `</head><body>${body}</body></html>`
    );
  }

  /** A picture of one frame holding `poster`, and what its copy shows. */
  function framed(poster: string) {
    const { container } = render(
      <DocumentMiniature
        documents={[
          doc("00000000-0000-4000-8000-0000000000a8", poster, "acme/frame"),
        ]}
        render={RENDER}
        session={createMiniatureSession()}
        linksAsText
      />
    );
    const copy = container.querySelector<HTMLElement>(
      '[data-slot="picture-surface"] .acme-frame'
    );
    if (copy === null) throw new Error("no copy of the frame");
    return copy;
  }

  it("draws an embed's poster from its picture, title and provider, with no frame or link", () => {
    const copy = framed(
      embedPoster(
        '<a href="https://www.youtube.com/embed/x?autoplay=1" aria-label="Play: Spring tour">' +
          '<img src="https://cdn.example/poster.jpg" alt="">' +
          '<span class="play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>' +
          '<span class="words" aria-hidden="true">Spring tour<span class="provider">YouTube</span></span>' +
          "</a>"
      )
    );
    expect(copy.tagName).toBe("SPAN");
    expect(copy.querySelector("img")?.getAttribute("src")).toBe(
      "https://cdn.example/poster.jpg"
    );
    expect(copy.textContent).toBe("Spring tourYouTube");
    expect(copy.querySelectorAll("a, iframe, style")).toHaveLength(0);
  });

  it("inserts nothing from a hostile frame document: no script, no handler, no script address", () => {
    const ran = vi.fn();
    Object.assign(window, { nxHostileRan: ran });
    // The poster's shape, carrying handlers, a script address and a script.
    const shaped = framed(
      '<a href="javascript:nxHostileRan()">' +
        '<img src="javascript:nxHostileRan()" onerror="nxHostileRan()">' +
        '<span class="play"><svg onload="nxHostileRan()"></svg></span>' +
        '<span class="words">Title<img src="x" onerror="nxHostileRan()">' +
        '<span class="provider">Provider</span></span></a>'
    );
    // Not the poster's shape: a script beside the link.
    const other = framed(
      '<a href="#"><span class="play"></span><span class="words">T</span></a>' +
        "<script>nxHostileRan()</script>"
    );
    for (const copy of [shaped, other]) {
      expect(copy.querySelectorAll("script, a, iframe")).toHaveLength(0);
      for (const element of [copy, ...copy.querySelectorAll("*")]) {
        for (const { name } of element.attributes) {
          expect(name.startsWith("on")).toBe(false);
        }
      }
    }
    // Not the embed's exact poster (handlers, no head), so not drawn at all.
    expect(shaped.textContent).toBe("");
    // Anything but the poster's own shape is an empty box.
    expect(other.textContent).toBe("");
    expect(ran).not.toHaveBeenCalled();
  });

  it("drops a poster picture's script address, and refuses a look-alike that is not the embed's markup", () => {
    const scripted = framed(
      embedPoster(
        '<a href="https://www.youtube.com/embed/x" aria-label="Play: Tour">' +
          '<img src="javascript:nxHostileRan()" alt="">' +
          '<span class="play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>' +
          '<span class="words" aria-hidden="true">Tour<span class="provider">YouTube</span></span>' +
          "</a>"
      )
    );
    // The embed's poster, so drawn: with its words, without the address.
    expect(scripted.textContent).toBe("TourYouTube");
    expect(scripted.querySelector("img")).toBeNull();
    // A plugin's frame with the same classes but none of the poster's head
    // is not the embed's poster: a box of its size.
    const lookalike = framed(
      '<a href="/x" aria-label="Play: Tour"><span class="play"></span>' +
        '<span class="words">Tour<span class="provider">Mine</span></span></a>'
    );
    expect(lookalike.textContent).toBe("");
  });

  it("leaves every id to the drawing, so a page reading one finds the drawing's", () => {
    const { container } = render(
      <DocumentMiniature
        documents={[
          doc("00000000-0000-4000-8000-0000000000b1", "Named", "acme/named"),
        ]}
        render={RENDER}
        session={createMiniatureSession()}
        linksAsText
      />
    );
    const visible = container.querySelector('[data-slot="picture-surface"]');
    expect(visible?.textContent).toContain("Named");
    expect(visible?.querySelectorAll("[id]")).toHaveLength(0);
    expect(
      document
        .getElementById("acme-named")
        ?.closest('[data-slot="picture-source"]')
    ).not.toBeNull();
  });

  it("is copied again when a control's state changes without its markup", async () => {
    const { container } = render(
      <DocumentMiniature
        documents={[
          doc("00000000-0000-4000-8000-0000000000b2", "", "acme/controls"),
        ]}
        render={RENDER}
        session={createMiniatureSession()}
        linksAsText
      />
    );
    const visible = container.querySelector('[data-slot="picture-surface"]');
    expect(visible?.querySelector(".acme-select")?.textContent).toBe("Bravo");
    const source = document.body.querySelector('[data-slot="picture-source"]');
    const select = source?.querySelector<HTMLSelectElement>(".acme-select");
    if (select === null || select === undefined) throw new Error("no list");
    select.selectedIndex = 0;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() =>
      expect(visible?.querySelector(".acme-select")?.textContent).toBe("Alpha")
    );
  });

  it("records its timings only where the page asks for them", () => {
    const measure = vi.spyOn(performance, "measure");
    const draw = () =>
      render(
        <DocumentMiniature
          documents={[LINKS]}
          render={RENDER}
          session={createMiniatureSession()}
          linksAsText
        />
      );
    const first = draw();
    expect(measure).not.toHaveBeenCalled();
    first.unmount();
    document.documentElement.setAttribute("data-nx-picture-timings", "");
    draw();
    expect(measure).toHaveBeenCalled();
    document.documentElement.removeAttribute("data-nx-picture-timings");
    measure.mockRestore();
  });

  it("is not copied again when nothing in its drawing changed", async () => {
    // An image arriving fires `load` in the drawing but changes no markup:
    // the copy the row shows is kept, not rebuilt.
    const { container } = render(
      <DocumentMiniature
        documents={[LINKS]}
        render={RENDER}
        session={createMiniatureSession()}
        linksAsText
      />
    );
    const page = container.querySelector(
      '[data-slot="picture-surface"] .nx-picture__page'
    );
    const shown = page?.firstElementChild;
    expect(shown).not.toBeNull();
    const source = document.body.querySelector('[data-slot="picture-source"]');
    source?.querySelector("nav")?.dispatchEvent(new Event("load"));
    await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
    expect(page?.firstElementChild).toBe(shown);
  });

  it("draws real links where it is not asked to, and React then reports the nesting", () => {
    // The control: the same picture without the input is the renderer's own
    // drawing, links and all, which is what a picture drawn elsewhere keeps.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { getByTestId } = inRow(false);
    expect(
      getByTestId("row").querySelector('a[href="/contact"]')
    ).not.toBeNull();
    expect(nestingErrors(errors).length).toBeGreaterThan(0);
    errors.mockRestore();
  });
});
