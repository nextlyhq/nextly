/**
 * When a read moves the version a save names under an open view: only where
 * the view's content, as stored, is what the view began from, and nothing
 * kept over the read was edited from an older value.
 */
import { renderHook } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { describe, expect, it } from "vitest";

import { act } from "@admin/__tests__/utils";

import { keptOver, useOpenViewCopy } from "../open-view-copy";
import { useVersionConflict } from "../useVersionConflict";

const layout = (text: string) => ({ kind: "page", nodes: [{ id: "a", text }] });

/** A form at version 3 with a view open on its layout. */
function opened() {
  const { result, rerender } = renderHook(
    ({ held }: { held: boolean }) => {
      const form = useForm<Record<string, unknown>>({
        defaultValues: { title: "Page", layout: layout("Opened") },
      });
      const version = useVersionConflict();
      useOpenViewCopy(version, form, () => "layout", held);
      return { form, version };
    },
    { initialProps: { held: true } }
  );
  const { version } = result.current;
  // The version it opened from, which the view already shows.
  act(() =>
    version.adoptRead(
      { _rev: "3" },
      { title: "Page", layout: layout("Opened") }
    )
  );
  return { result, rerender, version };
}

describe("a read under an open view", () => {
  it.each([
    [
      "its keys in another order",
      { nodes: [{ text: "Opened", id: "a" }], kind: "page" },
    ],
    ["a key that holds nothing", { ...layout("Opened"), settings: null }],
  ])("moves the version for the same content with %s", (_name, read) => {
    const { version } = opened();
    version.adoptRead({ _rev: "4" }, { title: "Theirs", layout: read });
    expect(version.startedFrom()).toBe("4");
  });

  it.each([
    ["another text", { title: "Page", layout: layout("Theirs") }],
    [
      "another order of its blocks",
      { title: "Page", layout: { kind: "page", nodes: [{ id: "b" }] } },
    ],
    ["no layout to read", { title: "Page" }],
  ])("leaves it for %s", (_name, values) => {
    const { version } = opened();
    version.adoptRead({ _rev: "4" }, values);
    expect(version.startedFrom()).toBe("3");
  });

  it("leaves it where nothing says what was read", () => {
    const { version } = opened();
    version.adoptRead({ _rev: "4" });
    expect(version.startedFrom()).toBe("3");
  });

  it("leaves it once the claim was lost, though it was won back", () => {
    const { version, rerender } = opened();
    rerender({ held: false });
    rerender({ held: true });
    version.adoptRead(
      { _rev: "4" },
      { title: "Page", layout: layout("Opened") }
    );
    expect(version.startedFrom()).toBe("3");
  });

  it("leaves it where an edit kept over it was made to a value that changed", () => {
    const { result, version } = opened();
    const { form } = result.current;
    act(() => form.setValue("title", "Mine", { shouldDirty: true }));
    const theirs = { title: "Theirs", layout: layout("Opened") };
    expect(keptOver(form, theirs)).toEqual({ unchanged: false });
    version.adoptRead({ _rev: "4" }, theirs, keptOver(form, theirs));
    expect(version.startedFrom()).toBe("3");

    const same = { title: "Page", layout: layout("Opened") };
    version.adoptRead({ _rev: "5" }, same, keptOver(form, same));
    expect(version.startedFrom()).toBe("5");
  });
});
