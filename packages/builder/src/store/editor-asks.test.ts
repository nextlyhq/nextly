// @vitest-environment jsdom
/**
 * An ask to be taken to a block's setting carries whether the cursor goes
 * into it: a page check's ask puts it there, as ever; a click on a Menu's
 * link on the canvas asks for the row with focus left where it is.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useEditorAsks } from "./editor-asks";

describe("an ask for a block's setting", () => {
  it("selects the block, and leaves focus alone only where it says so", () => {
    const select = vi.fn();
    const { result } = renderHook(() => useEditorAsks(select));
    act(() =>
      result.current.askSetting("m", { tab: "content", id: "links", item: "a" })
    );
    expect(select).toHaveBeenCalledWith("m");
    expect(result.current.settingAsked).toEqual({
      id: "m",
      tab: "content",
      setting: "links",
      item: "a",
      seq: 1,
    });
    act(() =>
      result.current.askSetting("m", {
        tab: "content",
        id: "links",
        item: "a",
        focus: false,
      })
    );
    expect(result.current.settingAsked).toEqual({
      id: "m",
      tab: "content",
      setting: "links",
      item: "a",
      focus: false,
      seq: 2,
    });
  });
});
