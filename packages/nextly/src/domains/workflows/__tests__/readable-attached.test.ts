/**
 * What a workflow holds that a caller may read: every attached collection and
 * Single, each once, narrowed by the one read-access answer; and, with no
 * workflow attached anywhere, nothing, without asking that answer at all, so
 * the admin's workspace payload costs a site without workflows no read.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { registered, readable, shared } = vi.hoisted(() => ({
  registered: { value: [] as { collections: string[]; singles: string[] }[] },
  readable: vi.fn(),
  // The slugs a collection and a Single both hold in the content registry.
  shared: { value: new Set<string>() },
}));

vi.mock("../registry", () => ({
  registeredWorkflows: () => registered.value,
}));

vi.mock("../../../auth/entity-read-access", () => ({
  readableEntities: readable,
}));

vi.mock("../../../services/lib/registered-content-slugs", () => ({
  registeredContentSnapshot: () =>
    Promise.resolve({
      kinds: new Map(),
      degraded: false,
      shared: shared.value,
    }),
}));

import type { ReadAccessCaller } from "../../../auth/entity-read-access";
import {
  attachedEntitySlugs,
  readableAttachedEntities,
} from "../readable-attached";

const caller = { userId: "u1" } as unknown as ReadAccessCaller;

describe("readableAttachedEntities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registered.value = [];
    shared.value = new Set();
  });

  it("answers nothing, asking nothing, where no workflow is attached", async () => {
    expect(await readableAttachedEntities(caller)).toEqual(new Set());
    expect(readable).not.toHaveBeenCalled();
  });

  it("asks once about every attached collection and Single, each named once", async () => {
    registered.value = [
      { collections: ["posts", "notes"], singles: ["home"] },
      { collections: ["notes"], singles: [] },
    ];
    readable.mockResolvedValue(new Set(["posts", "home"]));

    expect(await readableAttachedEntities(caller)).toEqual(
      new Set(["posts", "home"])
    );
    expect(readable).toHaveBeenCalledTimes(1);
    expect(readable).toHaveBeenCalledWith(
      ["posts", "notes", "home"],
      caller,
      expect.any(Function)
    );
    expect(attachedEntitySlugs()).toEqual(["posts", "notes", "home"]);
  });

  it("reads each attached slug as the kind attached, and a slug both kinds hold as both", async () => {
    // The answer is kept by slug, so a departed entity of either kind under a
    // shared slug keeps the slug out; any other slug is read as its kind.
    registered.value = [
      { collections: ["posts", "about"], singles: ["home", "about"] },
    ];
    shared.value = new Set(["posts"]);
    readable.mockResolvedValue(new Set());
    await readableAttachedEntities(caller);
    const kinds = readable.mock.calls[0]?.[2] as (slug: string) => unknown;
    expect(kinds("posts")).toBe("both");
    expect(kinds("about")).toBe("both");
    expect(kinds("home")).toBe("single");
  });
});
