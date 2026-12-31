/**
 * What the frame around an editor is told of the document its page opened:
 * nothing until the page's read answers, then its title or that it did not
 * open, and nothing again once the page is left.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  openedOutcomeOf,
  useOpenedOutcome,
  useReportOpened,
  type OpenedOutcome,
} from "../opened-document";

type Page = { key: string; outcome: OpenedOutcome | undefined };
const page = (initialProps: Page) =>
  renderHook(({ key, outcome }: Page) => useReportOpened(key, outcome), {
    initialProps,
  });

describe("what became of the document an address opens", () => {
  it("follows the page from its read to its answer, and forgets it on leaving", () => {
    const frame = renderHook(() => useOpenedOutcome("a"));
    const { rerender, unmount } = page({ key: "a", outcome: undefined });
    expect(frame.result.current).toBeUndefined();

    act(() => rerender({ key: "a", outcome: { title: "Alpha" } }));
    expect(frame.result.current).toEqual({ title: "Alpha" });
    act(() => rerender({ key: "a", outcome: "not-opened" }));
    expect(frame.result.current).toBe("not-opened");

    act(() => unmount());
    expect(frame.result.current).toBeUndefined();
  });

  it("answers for the named document alone", () => {
    const other = renderHook(() => useOpenedOutcome("b"));
    const none = renderHook(() => useOpenedOutcome(null));
    page({ key: "a", outcome: { title: "Alpha" } });
    expect(other.result.current).toBeUndefined();
    expect(none.result.current).toBeUndefined();
  });

  it("keeps the next page's answer when the last page goes after it", () => {
    const frame = renderHook(() => useOpenedOutcome("b"));
    const last = page({ key: "a", outcome: { title: "Alpha" } });
    page({ key: "b", outcome: { title: "Beta" } });
    act(() => last.unmount());
    expect(frame.result.current).toEqual({ title: "Beta" });
  });

  it("reads a page's reads: on their way, shown, or with nothing to show", () => {
    expect(
      openedOutcomeOf({ loading: true, title: undefined })
    ).toBeUndefined();
    expect(openedOutcomeOf({ loading: false, title: "Alpha" })).toEqual({
      title: "Alpha",
    });
    expect(openedOutcomeOf({ loading: false, title: undefined })).toBe(
      "not-opened"
    );
  });
});
