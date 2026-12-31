/**
 * The admin's monospace face is asked for as an editor opens, and the hook
 * answers once it has loaded, so the editor's reveal can wait for it rather
 * than draw its address in a stand-in face and then swap it out.
 *
 * The answer must also come when there is nothing to wait for, or when the
 * load fails: a reveal waiting on a face that never answers would only be
 * saved by its time limit.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useMonoFaceReady } from "../use-mono-face-ready";

const STACK = '"Geist Mono Variable", ui-monospace, monospace';

let load: ReturnType<typeof vi.fn>;
let resolveLoad: () => void;
let rejectLoad: () => void;

beforeEach(() => {
  load = vi.fn(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        resolveLoad = () => resolve([]);
        rejectLoad = () => reject(new Error("blocked"));
      })
  );
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load },
  });
  document.documentElement.style.setProperty("--font-mono", STACK);
});

afterEach(() => {
  document.documentElement.style.removeProperty("--font-mono");
  Reflect.deleteProperty(document, "fonts");
});

describe("useMonoFaceReady", () => {
  it("asks for the theme's monospace stack, and waits for it", async () => {
    const { result } = renderHook(() => useMonoFaceReady());
    expect(load).toHaveBeenCalledWith(`12px ${STACK}`);
    expect(result.current).toBe(false);
    await act(async () => {
      resolveLoad();
    });
    expect(result.current).toBe(true);
  });

  it("answers when the face fails to load, so the editor is still drawn", async () => {
    const { result } = renderHook(() => useMonoFaceReady());
    expect(result.current).toBe(false);
    await act(async () => {
      rejectLoad();
    });
    expect(result.current).toBe(true);
  });

  it("answers at once where the theme publishes no stack", () => {
    document.documentElement.style.removeProperty("--font-mono");
    const { result } = renderHook(() => useMonoFaceReady());
    expect(load).not.toHaveBeenCalled();
    expect(result.current).toBe(true);
  });

  it("answers at once in a browser without the Font Loading API", () => {
    Reflect.deleteProperty(document, "fonts");
    const { result } = renderHook(() => useMonoFaceReady());
    expect(result.current).toBe(true);
  });
});
