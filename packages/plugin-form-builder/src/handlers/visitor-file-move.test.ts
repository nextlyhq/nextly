/**
 * The log's one line about moving visitors' files sent before they were
 * private: how many will move, or that they wait for private storage, and
 * nothing when none are left or when counting fails. The run it is said in
 * is never held up or failed by it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { announceMove, type MoveDeps } from "./visitor-file-move";

function context(local: boolean) {
  const info = vi.fn();
  const warn = vi.fn();
  return {
    ctx: {
      self: { name: "@nextlyhq/plugin-form-builder", collections: {} },
      logger: { info, warn, error: vi.fn(), debug: vi.fn() },
      files: {
        storageOf: () => ({ type: local ? "local" : "s3", local }),
      },
    } as unknown as Parameters<typeof announceMove>[0],
    info,
    warn,
  };
}

function deps(count: () => Promise<number>) {
  const counting = vi.fn(count);
  return {
    deps: {
      own: { count: counting },
      uploadsSlug: "form-uploads",
    } as unknown as MoveDeps,
    counting,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the line about files sent before files were private", () => {
  it("says how many will move, in the background", async () => {
    const { ctx, info, warn } = context(false);
    announceMove(ctx, deps(async () => 3).deps);
    await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
    expect(info.mock.calls[0]![0]).toContain(
      "3 visitors' files sent before files were private will move"
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("says they wait where the site cannot keep files privately", async () => {
    vi.stubEnv("VERCEL", "1");
    const { ctx, info, warn } = context(true);
    announceMove(ctx, deps(async () => 1).deps);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect(warn.mock.calls[0]![0]).toContain(
      "1 visitor's file sent before files were private is still in the media library"
    );
    expect(info).not.toHaveBeenCalled();
  });

  it("says nothing when none are left, or when counting fails", async () => {
    const none = context(false);
    const counted = deps(async () => 0);
    announceMove(none.ctx, counted.deps);
    await vi.waitFor(() => expect(counted.counting).toHaveBeenCalled());
    const failing = context(false);
    announceMove(
      failing.ctx,
      deps(() => Promise.reject(new Error("no database at build"))).deps
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const { info, warn } of [none, failing]) {
      expect(info).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    }
  });
});
