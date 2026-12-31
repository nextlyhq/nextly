/**
 * A write by nobody signed in is asked by the Public role's grants: read
 * through the asking service's own loader where it hands one, on the write's
 * transaction, else the process's Public role. Never trusted, whatever it
 * asks.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { visitorActor } from "../../../auth/access/actor";
import { fieldWriteCaller } from "../field-write-caller";

const processVisitor = vi.hoisted(() => vi.fn());
vi.mock("../../../auth/access/resolve-actor", async importOriginal => ({
  ...(await importOriginal<object>()),
  actorForVisitor: processVisitor,
}));

const grant = (action: string, resource: string) => ({
  slug: `${action}-${resource}`,
  action,
  resource,
});

afterEach(() => {
  processVisitor.mockReset();
});

describe("a field write by nobody signed in", () => {
  it("holds what the Public role grants, and nothing more", async () => {
    processVisitor.mockResolvedValue(
      visitorActor([grant("edit-page-builder-content", "pages")])
    );
    const caller = fieldWriteCaller({});
    expect(caller.kind).toBe("visitor");
    expect(await caller.can("edit-page-builder-content", "pages")).toBe(true);
    expect(await caller.can("edit-page-builder-structure", "pages")).toBe(
      false
    );
  });

  it("reads Public through the service's own loader, on the write's transaction", async () => {
    const tx = { transaction: "t1" };
    const own = vi
      .fn()
      .mockResolvedValue(
        visitorActor([grant("edit-page-builder-structure", "pages")])
      );
    const caller = fieldWriteCaller({ visitor: own }, tx);
    expect(await caller.can("edit-page-builder-structure", "pages")).toBe(true);
    expect(own).toHaveBeenCalledWith(tx);
    // The process's Public role is not asked when the service hands its own.
    expect(processVisitor).not.toHaveBeenCalled();
  });

  it("reads the process's Public role on the write's transaction without a loader", async () => {
    const tx = { transaction: "t2" };
    processVisitor.mockResolvedValue(visitorActor([]));
    const caller = fieldWriteCaller({}, tx);
    expect(await caller.can("update", "pages")).toBe(false);
    expect(processVisitor).toHaveBeenCalledWith({ executor: tx });
  });

  it("is refused where the Public role's grants can't be read", async () => {
    processVisitor.mockRejectedValue(new Error("unreadable"));
    await expect(fieldWriteCaller({}).can("update", "pages")).rejects.toThrow(
      "unreadable"
    );
  });

  it("names trusted code as such, without asking Public", async () => {
    const caller = fieldWriteCaller({ overrideAccess: true });
    expect(caller.kind).toBe("system");
    expect(await caller.can("anything", "at-all")).toBe(true);
    expect(processVisitor).not.toHaveBeenCalled();
  });
});
