// @vitest-environment jsdom

/**
 * The "Missing fields" page: its title and the one sentence that explains
 * it, what it says once a finished check found nothing, and its on-screen
 * words, which never say "binding" or "connected fields to fix".
 *
 * @module admin/bindings-report/BindingsToFixPage.test
 */
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** What the report answers: its rows and its meta. */
let answer: { items: unknown[]; meta: Record<string, unknown> } | undefined;

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  navigateTo: vi.fn(),
  Button: ({
    children,
    asChild: _asChild,
    ...props
  }: {
    children?: ReactNode;
    asChild?: boolean;
  }) => <span {...props}>{children}</span>,
  usePluginRoute: () => ({
    data: answer,
    pending: answer === undefined,
    error: null,
    refetch: vi.fn(),
    fetching: false,
  }),
}));

vi.mock("./words", () => ({
  boundTo: () => "Posts › Title",
  visitorsSee: () => "the fallback",
  whatChanged: () => "The field Title was removed",
  whereBound: () => "Heading",
}));

import { BindingsToFixPage } from "./BindingsToFixPage";

afterEach(() => {
  cleanup();
  answer = undefined;
});

const CHECKED = "2026-11-12T10:00:00Z";

/** One page with one missing field, as the report answers it. */
function oneMissing() {
  answer = {
    items: [
      {
        documentKey: "collection:pages:p1",
        kind: "collection",
        slug: "pages",
        documentId: "p1",
        place: "pages",
        title: "About us",
        collectionLabel: "Pages",
        checkedAt: CHECKED,
        rows: [
          {
            nodeId: "n1",
            blocksField: "body",
            prop: "text",
            blockLabel: "Heading",
            propLabel: "Text",
            binding: { source: "entry", path: "title" },
            codes: ["binding-field-missing"],
          },
        ],
      },
    ],
    meta: {
      bindings: 1,
      byPlace: { pages: 1 },
      checkedAt: CHECKED,
      checking: false,
      total: 1,
      totalPages: 1,
    },
  };
}

describe("the Missing fields page", () => {
  it("is titled Missing fields and explains itself in one sentence", () => {
    oneMissing();
    render(<BindingsToFixPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Missing fields" })
    ).toBeTruthy();
    // The breadcrumb's last step names the same page.
    expect(
      screen.getByRole("navigation", { name: "Breadcrumb" }).textContent
    ).toContain("Missing fields");
    expect(
      screen.getByText(
        "These blocks show a field that was changed or removed. Open one to pick another field, or disconnect it."
      )
    ).toBeTruthy();
  });

  it("says all fields are connected once a finished check found none", () => {
    answer = {
      items: [],
      meta: {
        bindings: 0,
        byPlace: {},
        checkedAt: CHECKED,
        checking: false,
        total: 0,
        totalPages: 0,
      },
    };
    render(<BindingsToFixPage />);
    expect(screen.getByText("All fields connected")).toBeTruthy();
  });

  it("never says binding or connected fields to fix on screen", () => {
    oneMissing();
    const { container } = render(<BindingsToFixPage />);
    // The control: the row is drawn, so its words are in what is searched.
    expect(container.textContent).toContain("About us");
    expect(container.textContent).not.toMatch(/\bbindings?\b/i);
    expect(container.textContent).not.toMatch(/connected fields? to fix/i);
  });
});
