// @vitest-environment jsdom
/**
 * The block's toolbar over the canvas is told whether its author may give
 * words a color that is not the site's: only once the read says so, so nothing
 * is offered while it is on its way or where it fails, and asked again when
 * the switch is saved in Settings.
 */
import { act, cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PatternCapabilityResponse } from "../../../library-contract";

let read: Partial<PatternCapabilityResponse> | undefined;
let failed: Error | null = null;
const asked = vi.fn();
const refetch = vi.fn();
vi.mock("../../builder-route-read", () => ({
  useBuilderRoute: (route: { path: string }) => {
    asked(route.path);
    return { data: read, pending: read === undefined, error: failed, refetch };
  },
}));

const write =
  vi.fn<(route: { path: string; method: string }) => Promise<unknown>>();
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: () => ({ data: undefined, refetch: () => {} }),
  writePluginRoute: (route: { path: string; method: string }) => write(route),
}));

const toolbar = vi.fn((_props: Record<string, unknown>) => null);
vi.mock("@nextlyhq/builder/shell", () => ({
  BlockToolbar: (props: Record<string, unknown>) => toolbar(props),
}));

const { CanvasBlockToolbar } = await import("./canvas-block-toolbar");
const { saveCustomWordColours } = await import(
  "../../settings/word-colours-client"
);

afterEach(() => {
  cleanup();
  toolbar.mockClear();
  refetch.mockClear();
  write.mockReset();
  failed = null;
});

const editor = {} as ComponentProps<typeof CanvasBlockToolbar>["editor"];

it.each([
  ["not answered yet", undefined, false],
  ["a server that does not say", {}, false],
  ["no", { mayUseCustomWordColours: false }, false],
  ["yes", { mayUseCustomWordColours: true }, true],
])("is told what the author may do: %s", (_name, answer, offered) => {
  read = answer;
  render(<CanvasBlockToolbar editor={editor} hidden />);
  expect(asked).toHaveBeenCalledWith("/capability");
  expect(toolbar.mock.calls.at(-1)?.[0]).toMatchObject({
    editor,
    hidden: true,
    customWordColours: offered,
  });
});

it("is told no once a read fails, though it keeps the yes before it, and yes again once a read succeeds", () => {
  read = { mayUseCustomWordColours: true };
  const page = render(<CanvasBlockToolbar editor={editor} hidden />);
  expect(toolbar.mock.calls.at(-1)?.[0]).toMatchObject({
    customWordColours: true,
  });
  // The read after the switch was turned off failed; its last answer stays.
  failed = new Error("Network error");
  page.rerender(<CanvasBlockToolbar editor={editor} hidden />);
  expect(toolbar.mock.calls.at(-1)?.[0]).toMatchObject({
    customWordColours: false,
  });
  failed = null;
  page.rerender(<CanvasBlockToolbar editor={editor} hidden />);
  expect(toolbar.mock.calls.at(-1)?.[0]).toMatchObject({
    customWordColours: true,
  });
});

describe("the switch saved in Settings", () => {
  it("has an open toolbar ask again, and a closed one nothing", async () => {
    write.mockResolvedValue({
      message: "Saved.",
      item: { customWordColours: true },
    });
    const page = render(<CanvasBlockToolbar editor={editor} hidden />);
    await act(() => saveCustomWordColours(true));
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "PUT",
        path: "/site/settings/word-colours",
        body: { customWordColours: true },
      })
    );
    expect(refetch).toHaveBeenCalledTimes(1);

    page.unmount();
    await saveCustomWordColours(true);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("asks nothing again where the save is refused", async () => {
    write.mockRejectedValue(new Error("You can't change this."));
    render(<CanvasBlockToolbar editor={editor} hidden />);
    await expect(saveCustomWordColours(true)).rejects.toThrow(
      "You can't change this."
    );
    expect(refetch).not.toHaveBeenCalled();
  });
});
