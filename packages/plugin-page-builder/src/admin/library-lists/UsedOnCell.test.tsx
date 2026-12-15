// @vitest-environment jsdom
/**
 * The "Used on" cell on the Components and Collection templates lists: each
 * row's own count in words, and nothing while it is unknown (still on its
 * way, refused, or not counted), rather than a number nobody counted.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ComponentUsedOn,
  TemplateUsesResponse,
} from "../../library-lists-contract";

const reads = vi.hoisted(() => ({
  component: {} as Record<string, ComponentUsedOn | null | undefined>,
  templates: undefined as TemplateUsesResponse | undefined,
}));
vi.mock("./used-on-client", () => ({
  useComponentUsedOn: (id: string) => reads.component[id],
  useTemplateUses: () => ({ data: reads.templates }),
}));

const { ComponentUsedOnCell, TemplateUsedOnCell } = await import(
  "./UsedOnCell"
);

afterEach(() => {
  cleanup();
  reads.component = {};
  reads.templates = undefined;
});

describe("the Components list's Used on cell", () => {
  it("says the pages its row's component is used on", () => {
    reads.component = {
      promo: { pages: 1, floor: false },
      card: { pages: 3, floor: false },
    };
    render(<ComponentUsedOnCell row={{ id: "promo" }} />);
    expect(screen.getByText("1 page")).toBeTruthy();
    cleanup();
    render(<ComponentUsedOnCell row={{ id: "card" }} />);
    expect(screen.getByText("3 pages")).toBeTruthy();
  });

  it("says Not used for a component no page uses", () => {
    reads.component = { lone: { pages: 0, floor: false } };
    render(<ComponentUsedOnCell row={{ id: "lone" }} />);
    expect(screen.getByText("Not used")).toBeTruthy();
  });

  it("says nothing while the count is unknown", () => {
    reads.component = { waiting: undefined, refused: null };
    const { container } = render(
      <>
        <ComponentUsedOnCell row={{ id: "waiting" }} />
        <ComponentUsedOnCell row={{ id: "refused" }} />
      </>
    );
    expect(container.textContent).toBe("");
  });
});

describe("the Collection templates list's Used on cell", () => {
  it("says the entries its row's template draws", () => {
    reads.templates = { t1: { entries: 51 } };
    render(<TemplateUsedOnCell row={{ id: "t1" }} />);
    expect(screen.getByText("51 entries")).toBeTruthy();
  });

  it("says nothing for a row the answer leaves out, or while it is on its way", () => {
    reads.templates = { t1: { entries: 51 } };
    const { container } = render(<TemplateUsedOnCell row={{ id: "own" }} />);
    expect(container.textContent).toBe("");
    cleanup();
    reads.templates = undefined;
    const second = render(<TemplateUsedOnCell row={{ id: "t1" }} />);
    expect(second.container.textContent).toBe("");
  });
});
