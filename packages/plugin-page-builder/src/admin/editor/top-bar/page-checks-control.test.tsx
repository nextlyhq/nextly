// @vitest-environment jsdom
/**
 * The top bar's checks: told what would hold publishing back, by the
 * editor's own publish rules, and how to reach each finding from either
 * view. A field's check opens it through the editor's own reveal (Details,
 * at the field); a block's check brings the page back while Details shows.
 *
 * @module admin/editor/top-bar/page-checks-control.test
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Hold = {
  path: string;
  label: string;
  message: string;
  show: () => boolean;
};

let holds: Hold[] | null = null;
const details = { shown: false, show: vi.fn() };
let chipProps: Record<string, unknown> = {};

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useDocumentPublishHolds: () => holds,
  useDocumentDetails: () => details,
}));
vi.mock("@nextlyhq/builder/shell", () => ({
  PageChecksChip: (props: Record<string, unknown>) => {
    chipProps = props;
    return null;
  },
  useLatestCallback: (call: unknown) => call,
}));

const { PageChecksControl } = await import("./page-checks-control");

const editor = { document: { nodes: [] }, select: vi.fn() } as never;

afterEach(() => {
  cleanup();
  holds = null;
  details.shown = false;
  details.show.mockClear();
  chipProps = {};
});

function drawn(facts?: Record<string, unknown>) {
  render(
    <PageChecksControl
      editor={editor}
      canvas={null}
      {...(facts === undefined ? {} : { facts: facts as never })}
    />
  );
  return chipProps as {
    facts?: { publishHolds?: unknown };
    onShowField: (path: string) => void;
    onShowCanvas: () => void;
  };
}

describe("the top bar's checks", () => {
  it("hands the checks what would hold publishing, beside the editor's other facts", () => {
    holds = [
      {
        path: "summary",
        label: "Summary",
        message: "Required.",
        show: vi.fn(() => true),
      },
    ];
    const props = drawn({ pageData: { state: "counting" } });
    expect(props.facts).toEqual({
      pageData: { state: "counting" },
      publishHolds: [
        { path: "summary", label: "Summary", message: "Required." },
      ],
    });
  });

  it("says nothing of what holds publishing where the editor doesn't know it", () => {
    const props = drawn({ pageData: { state: "counting" } });
    expect(props.facts).toEqual({ pageData: { state: "counting" } });
  });

  it("opens a field's check at the field, through the editor's own reveal", () => {
    const show = vi.fn(() => true);
    holds = [{ path: "summary", label: "Summary", message: "Required.", show }];
    drawn().onShowField("summary");
    expect(show).toHaveBeenCalledTimes(1);
    expect(details.show).not.toHaveBeenCalled();
  });

  it("opens Details at least, where the reveal can't show the field", () => {
    holds = [
      {
        path: "summary",
        label: "Summary",
        message: "Required.",
        show: () => false,
      },
    ];
    drawn().onShowField("summary");
    expect(details.show).toHaveBeenCalledWith(true);
  });

  it("brings the page back for a block's check while Details shows, and only then", () => {
    drawn().onShowCanvas();
    expect(details.show).not.toHaveBeenCalled();
    details.shown = true;
    drawn().onShowCanvas();
    expect(details.show).toHaveBeenCalledWith(false);
  });
});
