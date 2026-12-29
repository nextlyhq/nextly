/**
 * The fill's own order, beyond what the integration suite drives: what it
 * does when the settings write fails, when it is refused as stale, and when
 * the site's default is chosen while it holds the claim.
 *
 * A fill that kept its mark after a failed write would leave the part
 * unfillable for good; one that wrote from a stale read would drop another
 * fill's choice; one that wrote after the author chose would undo it.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import type { FillMark, FillMarks, FillMarkStore } from "./fill-mark";
import { fillDefaultOnFirstPublish, type FirstFillDeps } from "./first-fill";
import { starterFingerprint } from "./starter-record";

const STARTER_HEADER = { nodes: [{ id: "n1", type: "core/heading" }] };

/** The marks, in memory, with the same claim and take rules as the table's. */
function memoryMarks(): FillMarkStore & { marks: Record<string, FillMark> } {
  const marks: Record<string, FillMark> = {};
  const holds = (area: string, component: string, tell: string | null) =>
    marks[area]?.component === component && marks[area]?.tell === tell;
  return {
    marks,
    read: async () => ({ ...marks }) as FillMarks,
    claim: async (area, component) => {
      if (marks[area] !== undefined) return false;
      marks[area] = { component, tell: null };
      return true;
    },
    release: async (area, component) => {
      if (holds(area, component, null)) delete marks[area];
    },
    announce: async (area, component, user) => {
      if (holds(area, component, null)) marks[area] = { component, tell: user };
    },
    take: async user => {
      const taken: { area: "header" | "footer"; component: string }[] = [];
      for (const area of ["header", "footer"] as const) {
        const mark = marks[area];
        if (mark === undefined || mark.tell !== user) continue;
        marks[area] = { component: mark.component, tell: null };
        taken.push({ area, component: mark.component });
      }
      return taken;
    },
  };
}

interface Stored {
  settings: Record<string, unknown>;
}

function depsOver(
  stored: Stored,
  updateSingle: (args: { data: Record<string, unknown> }) => Promise<unknown>
): FirstFillDeps & { marks: ReturnType<typeof memoryMarks> } {
  const nextly = {
    findSingle: vi.fn(async () => ({ ...stored.settings })),
    find: vi.fn(async () => ({
      items: [{ id: "starter-h", content: STARTER_HEADER }],
    })),
    updateSingle: vi.fn(updateSingle),
  };
  return {
    nextly: nextly as never,
    slugs: { settings: "page-builder-settings" },
    components: "components",
    componentField: "content",
    marks: memoryMarks(),
    starter: {
      read: async () => ({
        header: {
          id: "starter-h",
          fingerprint: starterFingerprint(STARTER_HEADER),
        },
        footer: { id: "starter-f", fingerprint: "x" },
      }),
    },
  };
}

/** A fresh site: its starter chosen as both defaults. */
function freshSite(): Stored {
  return {
    settings: {
      defaultHeader: "starter-h",
      defaultFooter: "starter-f",
      _rev: "r1",
    },
  };
}

const NEW_HEADER = { id: "mine", area: "header", by: "u1" } as const;

describe("the fill of the default by a first published header", () => {
  it("writes the site's default header from the version it read", async () => {
    const deps = depsOver(freshSite(), async () => ({}));
    expect(await fillDefaultOnFirstPublish(deps, NEW_HEADER)).toBe(true);
    expect(deps.nextly.updateSingle).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "page-builder-settings",
        data: { defaultHeader: "mine", noDefaultHeader: false, _rev: "r1" },
      })
    );
    expect(deps.marks.marks.header).toEqual({ component: "mine", tell: "u1" });
  });

  it("removes its mark and rethrows when the write fails, so a later publish can still fill the part", async () => {
    const deps = depsOver(freshSite(), async () => {
      throw new Error("the settings refused");
    });
    await expect(fillDefaultOnFirstPublish(deps, NEW_HEADER)).rejects.toThrow(
      "the settings refused"
    );
    expect(deps.marks.marks.header).toBeUndefined();
  });

  it("tells nobody while the settings are being written, and still lets go of a claim whose write fails", async () => {
    let asked: readonly unknown[] = ["not asked"];
    const deps = depsOver(freshSite(), async () => {
      // The publisher's other tab asks while the settings are written.
      asked = await deps.marks.take("u1");
      throw new Error("the settings refused");
    });
    await expect(fillDefaultOnFirstPublish(deps, NEW_HEADER)).rejects.toThrow(
      "the settings refused"
    );
    expect(asked).toEqual([]);
    expect(deps.marks.marks.header).toBeUndefined();
  });

  it("reads the settings again and writes on what is stored then, when its write is refused as stale", async () => {
    const stored = freshSite();
    let writes = 0;
    const deps = depsOver(stored, async () => {
      writes += 1;
      if (writes === 1) {
        // A footer's fill landed in between.
        stored.settings = {
          defaultHeader: "starter-h",
          defaultFooter: "their-footer",
          _rev: "r2",
        };
        throw new NextlyError({
          code: "STALE_VERSION",
          publicMessage: "stale",
        });
      }
      return {};
    });
    expect(await fillDefaultOnFirstPublish(deps, NEW_HEADER)).toBe(true);
    expect(deps.nextly.updateSingle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { defaultHeader: "mine", noDefaultHeader: false, _rev: "r2" },
      })
    );
  });

  it("lets go of its claim and writes nothing when the author chose the default after it claimed", async () => {
    const stored = freshSite();
    // The settings refuse a write from a version no longer stored, as the
    // marked write does.
    const deps = depsOver(stored, async ({ data }) => {
      if (data._rev !== stored.settings._rev) {
        throw new NextlyError({
          code: "STALE_VERSION",
          publicMessage: "stale",
        });
      }
      return {};
    });
    const claim = deps.marks.claim.bind(deps.marks);
    deps.marks.claim = async (area, component) => {
      const landed = await claim(area, component);
      // The author chooses their own header right after the claim.
      stored.settings = {
        defaultHeader: "their-own",
        defaultFooter: "starter-f",
        _rev: "r2",
      };
      return landed;
    };
    expect(await fillDefaultOnFirstPublish(deps, NEW_HEADER)).toBe(false);
    // Its one write, from the read before the author's choice, was refused;
    // judged again on the author's choice, it wrote nothing more.
    expect(deps.nextly.updateSingle).toHaveBeenCalledTimes(1);
    expect(deps.marks.marks.header).toBeUndefined();
  });

  it("leaves a default the author chose alone, None among them", async () => {
    const deps = depsOver(
      { settings: { noDefaultHeader: true, defaultFooter: "starter-f" } },
      async () => ({})
    );
    expect(await fillDefaultOnFirstPublish(deps, NEW_HEADER)).toBe(false);
    expect(deps.nextly.updateSingle).not.toHaveBeenCalled();
    expect(deps.marks.marks.header).toBeUndefined();
  });

  it("never fills with the starter itself", async () => {
    const deps = depsOver(freshSite(), async () => ({}));
    expect(
      await fillDefaultOnFirstPublish(deps, {
        id: "starter-f",
        area: "footer",
        by: "u1",
      })
    ).toBe(false);
    expect(deps.nextly.updateSingle).not.toHaveBeenCalled();
  });
});
