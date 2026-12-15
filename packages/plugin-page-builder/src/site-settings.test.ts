/**
 * The site's settings: the one door its breakpoints change through, the route
 * that is that door, and what a caller is told it may change.
 *
 * @module site-settings.test
 */
import { describe, expect, it, vi } from "vitest";

import { BUILT_IN_BREAKPOINTS } from "@nextlyhq/blocks-engine";

import type { BreakpointRun, HoldingRun } from "./breakpoint-removal/run-store";
import type { BreakpointRemovalService } from "./breakpoint-removal/service";
import { LAYOUTS_SLUG } from "./collections/layouts";
import {
  MANAGE_SITE_PERMISSION,
  siteBreakpointRemovalStatusRoute,
  type BreakpointRemoval,
  writeSiteBreakpoints,
  type SiteSettingsDirectApi,
  type SiteSettingsRouteContext,
} from "./site-settings";
import { readSiteSettings } from "./site-settings-read";
import { codeSiteStyle } from "./site-style";
import {
  BREAKPOINTS_OUTSIDE_SETTINGS,
  refuseBreakpointsOutsideSettings,
  SITE_SETTINGS_WRITE_CONTEXT,
  SITE_STYLE_SLUG,
} from "./site-style-storage";

const SET = {
  viewport: [
    { id: "desktop", label: "Desktop" },
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
  ],
  container: [],
};
/** The same set, stored with its keys in another order, as `jsonb` returns it. */
const SET_REORDERED = {
  container: [],
  viewport: [
    { label: "Desktop", id: "desktop" },
    { maxWidth: 1024, label: "Tablet", id: "tablet" },
  ],
};
const CHANGED = {
  viewport: [...SET.viewport, { id: "mobile", label: "Mobile", maxWidth: 640 }],
  container: [],
};
const author = { id: "user-1" };

function refused(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("the site-style Single's one door for breakpoints", () => {
  it("refuses a signed-in write that changes the breakpoints, saying where they change", () => {
    const error = refused(() =>
      refuseBreakpointsOutsideSettings({
        data: { breakpoints: CHANGED },
        originalData: { breakpoints: SET },
        user: author,
        context: {},
      })
    );
    expect(error).toMatchObject({
      code: "FORBIDDEN",
      publicMessage: BREAKPOINTS_OUTSIDE_SETTINGS,
    });
  });

  it("refuses a person a plugin signs in, as it refuses a user", () => {
    const error = refused(() =>
      refuseBreakpointsOutsideSettings({
        data: { breakpoints: CHANGED },
        originalData: { breakpoints: SET },
        principal: { type: "principal", kind: "member", id: "m-1" },
        context: {},
      })
    );
    expect(error).toMatchObject({ code: "FORBIDDEN" });
  });

  it("lets the Settings route's own write through", () => {
    expect(
      refused(() =>
        refuseBreakpointsOutsideSettings({
          data: { breakpoints: CHANGED },
          originalData: { breakpoints: SET },
          user: author,
          context: { ...SITE_SETTINGS_WRITE_CONTEXT },
        })
      )
    ).toBeUndefined();
  });

  it("lets through a write that leaves the breakpoints alone", () => {
    for (const data of [
      { tokens: { tokens: [] } },
      { breakpoints: SET_REORDERED, tokens: { tokens: [] } },
    ]) {
      expect(
        refused(() =>
          refuseBreakpointsOutsideSettings({
            data,
            originalData: { breakpoints: SET },
            user: author,
            context: {},
          })
        )
      ).toBeUndefined();
    }
  });

  it("lets server code acting as nobody change them", () => {
    expect(
      refused(() =>
        refuseBreakpointsOutsideSettings({
          data: { breakpoints: CHANGED },
          originalData: { breakpoints: SET },
          context: {},
        })
      )
    ).toBeUndefined();
  });
});

function route(over: Partial<SiteSettingsRouteContext> = {}) {
  return {
    self: {
      collections: { [LAYOUTS_SLUG]: "site_layouts" },
      singles: { [SITE_STYLE_SLUG]: "site_style" },
    },
    user: author,
    caller: null,
    ...over,
  } satisfies SiteSettingsRouteContext;
}

function post(body: unknown): Request {
  return new Request("http://local/site/breakpoints", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("the breakpoints route", () => {
  it("is guarded by the site permission", async () => {
    const { siteBreakpointsRoute } = await import("./site-settings");
    expect(siteBreakpointsRoute().requiredPermission).toBe(
      "manage-page-builder-site"
    );
    expect(MANAGE_SITE_PERMISSION).toBe("manage-page-builder-site");
  });

  it("stores the set on the RESOLVED Single, marked as the Settings write, whatever is stored", async () => {
    const updateSingle = vi.fn<SiteSettingsDirectApi["updateSingle"]>(
      async () => ({})
    );
    const response = await writeSiteBreakpoints(
      post({ breakpoints: CHANGED }),
      route(),
      { updateSingle }
    );
    expect(response.status).toBe(200);
    expect(updateSingle).toHaveBeenCalledWith({
      slug: "site_style",
      // The screen saves the whole set it shows, without reading first.
      data: { breakpoints: CHANGED, _overwrite: true },
      overrideAccess: true,
      context: SITE_SETTINGS_WRITE_CONTEXT,
      user: author,
    });
  });

  it("refuses a set the Single would refuse, and stores nothing", async () => {
    const updateSingle = vi.fn<SiteSettingsDirectApi["updateSingle"]>(
      async () => ({})
    );
    const duplicated = {
      viewport: [
        ...SET.viewport,
        { id: "tablet", label: "Again", maxWidth: 900 },
      ],
      container: [],
    };
    for (const body of [
      { breakpoints: duplicated },
      { breakpoints: SET, extra: true },
      {},
      "not json",
    ]) {
      await expect(
        writeSiteBreakpoints(post(body), route(), { updateSingle })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
    expect(updateSingle).not.toHaveBeenCalled();
  });
});

describe("emptying the site's screen sizes through the route", () => {
  it("is refused before anything is read or stored, on a dry run, a save and a confirmed removal alike", async () => {
    // A site whose code states no sizes: an empty stored set reads back as
    // "not configured", and the built-in Tablet and Mobile would return after
    // a save that said it removed every size.
    const stored = vi.fn(async () => ({ breakpoints: SET, version: "v1" }));
    const removal = {
      stored,
      count: async () => ({ removed: [], unreadable: 0, complete: true }),
      cascade: { service: () => ({}), walkMs: 1000, countMs: 1000 },
    } as unknown as BreakpointRemoval;
    const updateSingle = vi.fn(async () => ({}));
    const empty = { viewport: [], container: [] };
    for (const body of [
      { breakpoints: empty, dryRun: true },
      { breakpoints: empty },
      { breakpoints: empty, confirmRemoval: true, version: "v1" },
    ]) {
      await expect(
        writeSiteBreakpoints(
          post(body),
          route({
            caller: holding("manage-page-builder-site").caller,
          }) as never,
          { updateSingle } as never,
          removal
        )
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
    expect(stored).not.toHaveBeenCalled();
    expect(updateSingle).not.toHaveBeenCalled();
  });
});

describe("a confirmed removal's write of the shared styles", () => {
  it("is not made when what it takes out cannot be kept, and the removal is dropped", async () => {
    const stored = {
      breakpoints: CHANGED,
      classes: [
        {
          id: "c-1",
          slug: "one",
          orderIndex: 0,
          styles: { base: { base: { color: "#0" }, mobile: { color: "#9" } } },
        },
      ],
      version: "v1",
    };
    const service = {
      holding: vi.fn(async () => []),
      retire: vi.fn(async () => {}),
      begin: vi.fn(async () => ({ id: "run-1" })),
      abandon: vi.fn(async () => {}),
      publish: vi.fn(async () => {}),
      discardFragment: vi.fn(async () => {}),
      keepFragment: vi.fn(async () => {
        throw new Error("the fragments table refused the row");
      }),
    };
    const removal = {
      stored: async () => stored,
      count: async () => ({ removed: [], unreadable: 0, complete: true }),
      cascade: { service: () => service, walkMs: 1000, countMs: 1000 },
    } as unknown as BreakpointRemoval;
    const updateSingle = vi.fn(async () => ({}));
    await expect(
      writeSiteBreakpoints(
        post({ breakpoints: SET, confirmRemoval: true, version: "v1" }),
        route({ caller: holding("manage-page-builder-site").caller }) as never,
        { updateSingle } as never,
        removal
      )
    ).rejects.toThrow("refused the row");
    // What it would take out was offered to be kept, before any write.
    expect(service.keepFragment).toHaveBeenCalledWith({
      runId: "run-1",
      host: null,
      form: "site",
      fragment: {
        classes: { "c-1": { base: { mobile: { color: "#9" } } } },
        overridden: [],
      },
    });
    expect(updateSingle).not.toHaveBeenCalled();
    expect(service.abandon).toHaveBeenCalledWith("run-1");
  });
});

/** A caller holding exactly the grants named, recording what it was asked. */
function holding(...grants: string[]) {
  const asked: string[] = [];
  return {
    asked,
    caller: {
      can: async (action: string, resource: string) => {
        asked.push(`${action}-${resource}`);
        return grants.includes(`${action}-${resource}`);
      },
    },
  };
}

const LAYOUTS = [
  { id: "main", title: "Main" },
  { id: "bare", title: "No header or footer" },
];

/** The Direct API slice the read uses, recording what it was asked. */
function siteData(
  defaultLayout: string | null,
  layouts: ReadonlyArray<{ id: string; title: string }> = LAYOUTS,
  pageSize = 100
) {
  const finds: Array<Record<string, unknown>> = [];
  return {
    finds,
    nextly: {
      findSingle: async (args: { slug: string }) =>
        args.slug === "site_style" ? { breakpoints: SET } : { defaultLayout },
      find: async (args: Record<string, unknown>) => {
        finds.push(args);
        const where = args.where as { id?: { in?: string[] } } | undefined;
        const only = where?.id?.in;
        const all = layouts.filter(
          l => only === undefined || only.includes(l.id)
        );
        const page = (args.page as number | undefined) ?? 1;
        return {
          items: all.slice((page - 1) * pageSize, page * pageSize),
          meta: { hasNext: page * pageSize < all.length },
        };
      },
    } as unknown as Parameters<typeof readSiteSettings>[1],
  };
}

describe("what the Site tab reads", () => {
  it("shows the built-in screen sizes to a site that states none", async () => {
    const { caller } = holding("manage-page-builder-site");
    const data = siteData("main");
    const nextly = {
      ...data.nextly,
      findSingle: async (args: { slug: string }) =>
        args.slug === "site_style" ? {} : { defaultLayout: "main" },
    } as unknown as Parameters<typeof readSiteSettings>[1];
    const read = await readSiteSettings(route({ caller }), nextly);
    // The set the canvas and the published page draw with, so the list of
    // screen sizes names the ones the pages use.
    expect(read.breakpoints).toBe(BUILT_IN_BREAKPOINTS);
  });

  it("tells a caller without the site permission nothing, whatever else it holds", async () => {
    const { caller } = holding("update-site_layouts", "publish-site_layouts");
    const data = siteData("main");
    expect(await readSiteSettings(route({ caller }), data.nextly)).toEqual({
      mayManageSite: false,
      mayChooseDefaultLayout: false,
      defaultLayout: null,
      breakpoints: null,
      layouts: [],
    });
    expect(data.finds).toEqual([]);
  });

  it("names the current default, and says the caller may choose it, to a caller who may", async () => {
    const all = holding(
      "manage-page-builder-site",
      "update-site_layouts",
      "publish-site_layouts"
    );
    const data = siteData("main");
    expect(
      await readSiteSettings(route({ caller: all.caller }), data.nextly)
    ).toEqual({
      mayManageSite: true,
      mayChooseDefaultLayout: true,
      defaultLayout: "main",
      breakpoints: SET,
      // The stored set, and no code set it could have changed.
      breakpointsFromCode: { changed: false, locked: false },
      // The default only: the tab names it, and the list of sets is where
      // another is chosen.
      layouts: [{ id: "main", title: "Main" }],
      // Nothing sets a prefix here, so the pages are written under --site-.
      prefix: { current: "--site-" },
    });
    // Published only, from the RESOLVED Layouts collection, by id.
    expect(data.finds).toEqual([
      expect.objectContaining({
        collection: "site_layouts",
        status: "published",
        where: { id: { in: ["main"] } },
      }),
    ]);
  });

  it("names only the current default to a caller who may not choose it", async () => {
    for (const grants of [
      ["manage-page-builder-site"],
      ["manage-page-builder-site", "update-site_layouts"],
      ["manage-page-builder-site", "publish-site_layouts"],
    ]) {
      const data = siteData("bare");
      const read = await readSiteSettings(
        route({ caller: holding(...grants).caller }),
        data.nextly
      );
      expect(read).toEqual({
        mayManageSite: true,
        mayChooseDefaultLayout: false,
        defaultLayout: "bare",
        breakpoints: SET,
        breakpointsFromCode: { changed: false, locked: false },
        layouts: [{ id: "bare", title: "No header or footer" }],
        prefix: { current: "--site-" },
      });
    }
  });

  it("reads no sets for a site with no default, whoever asks", async () => {
    for (const grants of [
      ["manage-page-builder-site"],
      [
        "manage-page-builder-site",
        "update-site_layouts",
        "publish-site_layouts",
      ],
    ]) {
      const data = siteData(null);
      const read = await readSiteSettings(
        route({ caller: holding(...grants).caller }),
        data.nextly
      );
      expect(read.layouts).toEqual([]);
      expect(data.finds).toEqual([]);
    }
  });

  it("tells a caller who may manage the site why the header & footer conversion has not finished", async () => {
    const read = await readSiteSettings(
      route({ caller: holding("manage-page-builder-site").caller }),
      siteData("main").nextly,
      undefined,
      undefined,
      async () => "database-behind"
    );
    expect(read.carryOverProblem).toBe("database-behind");
  });

  it("never tells a caller without the site permission about the conversion, and never asks", async () => {
    const asked = vi.fn(async () => "database-behind" as const);
    for (const caller of [
      holding("update-site_layouts", "publish-site_layouts", "update-pages")
        .caller,
      null,
    ]) {
      const read = await readSiteSettings(
        route({ caller }),
        siteData("main").nextly,
        undefined,
        undefined,
        asked
      );
      expect(read).not.toHaveProperty("carryOverProblem");
    }
    expect(asked).not.toHaveBeenCalled();
  });

  it("says nothing about the conversion while nothing stopped it, or while that cannot be read", async () => {
    for (const reader of [
      async () => null,
      async () => {
        throw new Error("options table unreadable");
      },
    ]) {
      const read = await readSiteSettings(
        route({ caller: holding("manage-page-builder-site").caller }),
        siteData("main").nextly,
        undefined,
        undefined,
        reader
      );
      expect(read.mayManageSite).toBe(true);
      expect(read).not.toHaveProperty("carryOverProblem");
    }
  });

  it("tells nobody nothing", async () => {
    const data = siteData("main");
    expect(
      await readSiteSettings(route({ caller: null }), data.nextly)
    ).toMatchObject({ mayManageSite: false, layouts: [] });
  });

  it("reports the removals still holding what they removed: the open one first, then the newest done ones", async () => {
    const { removal, holdingAsked } = removals([
      held(run("0190a000-0000-7000-8000-000000000001", ["mobile"], false), [
        "pending-draft",
      ]),
      // The oldest: a done run opened again to retry what it left.
      held(run("0190a000-0000-7000-8000-000000000000", ["phone"], true), []),
      held(run("0190a000-0000-7000-8000-000000000003", ["mobile"], false), [
        "pending-draft",
        "unreadable",
      ]),
      held(run("0190a000-0000-7000-8000-000000000002", ["tablet"], false), [
        "pending-draft",
      ]),
      // Every id defined again: it holds none of them.
      held(run("0190a000-0000-7000-8000-000000000005", [], false), [
        "pending-draft",
      ]),
      // A save still preparing it: it may yet be abandoned.
      held(
        run("0190a000-0000-7000-8000-000000000006", ["mobile"], true, true),
        []
      ),
    ]);
    const read = await readSiteSettings(
      route({ caller: holding("manage-page-builder-site").caller }),
      siteData("main").nextly,
      undefined,
      removal
    );
    expect(read.removals).toEqual([
      {
        runId: "0190a000-0000-7000-8000-000000000000",
        labels: ["Phone"],
        open: true,
        left: 0,
        waitingOnDrafts: false,
      },
      {
        runId: "0190a000-0000-7000-8000-000000000003",
        labels: ["Mobile"],
        open: false,
        left: 2,
        waitingOnDrafts: false,
      },
      {
        runId: "0190a000-0000-7000-8000-000000000002",
        labels: ["Tablet"],
        open: false,
        left: 1,
        waitingOnDrafts: true,
      },
    ]);
    expect(holdingAsked()).toBe(1);
  });

  it("offers no undo of a removal where the site's code locks the screen sizes, in either read", async () => {
    const undoable = {
      run: run("0190a000-0000-7000-8000-000000000007", ["mobile"], false),
      removedAt: new Date("2026-12-01T00:00:00Z"),
      until: new Date("2026-12-31T00:00:00Z"),
    };
    const removalOver = (locked: boolean) => {
      const { removal } = removals([]);
      const service = removal.cascade?.service();
      Object.assign(service ?? {}, { undoable: async () => undoable });
      const defaults = codeSiteStyle({
        breakpoints: locked ? { value: SET, locked: true } : SET,
      });
      return { removal: { ...removal, defaults }, defaults };
    };
    // The Settings read.
    const settingsWith = async (locked: boolean) => {
      const { removal, defaults } = removalOver(locked);
      return readSiteSettings(
        route({ caller: holding("manage-page-builder-site").caller }),
        siteData("main").nextly,
        defaults,
        removal
      );
    };
    // The status read the Screen sizes tab follows a removal with, which
    // must agree with the Settings read or the tab reads both again forever.
    const statusWith = async (locked: boolean) => {
      const { removal } = removalOver(locked);
      const answer = await siteBreakpointRemovalStatusRoute(
        removal as Parameters<typeof siteBreakpointRemovalStatusRoute>[0]
      ).handler(
        new Request("http://site.test/site/breakpoints/removal"),
        route() as never
      );
      return (await answer.json()) as { undoable: unknown };
    };
    const offered = { runId: "0190a000-0000-7000-8000-000000000007" };
    expect((await settingsWith(false)).undoable).toMatchObject(offered);
    expect((await statusWith(false)).undoable).toMatchObject(offered);
    expect((await settingsWith(true)).undoable).toBeNull();
    expect((await statusWith(true)).undoable).toBeNull();
  });

  it("asks nothing about removals for a caller who may not manage the site", async () => {
    const { removal, holdingAsked } = removals([]);
    const read = await readSiteSettings(
      route({ caller: holding().caller }),
      siteData("main").nextly,
      undefined,
      removal
    );
    expect(read).not.toHaveProperty("removals");
    expect(holdingAsked()).toBe(0);
  });

  it("still answers, with no removals and the failure logged, when the runs cannot be read", async () => {
    const logError = vi.fn();
    const { removal } = removals(new Error("runs unreadable"), logError);
    const read = await readSiteSettings(
      route({ caller: holding("manage-page-builder-site").caller }),
      siteData("main").nextly,
      undefined,
      removal
    );
    expect(read).toMatchObject({ mayManageSite: true, breakpoints: SET });
    expect(read).not.toHaveProperty("removals");
    expect(logError).toHaveBeenCalledTimes(1);
  });
});

describe("reading one removal", () => {
  const RUNS = [
    held(run("0190a000-0000-7000-8000-000000000004", ["phone"], false), [
      "unreadable",
    ]),
    held(run("0190a000-0000-7000-8000-000000000003", ["tablet"], false), [
      "unreadable",
    ]),
    held(run("0190a000-0000-7000-8000-000000000002", ["tablet"], false), [
      "unreadable",
    ]),
    // The oldest, past the list's cap of three.
    held(run("0190a000-0000-7000-8000-000000000001", ["mobile"], false), [
      "pending-draft",
      "pending-draft",
    ]),
    held(
      run("0190a000-0000-7000-8000-000000000009", ["mobile"], true, true),
      []
    ),
  ];

  async function ask(query: string) {
    const { removal } = removals(RUNS);
    const statusRoute = siteBreakpointRemovalStatusRoute(
      removal as Parameters<typeof siteBreakpointRemovalStatusRoute>[0]
    );
    return statusRoute.handler(
      new Request(`http://site.test/site/breakpoints/removal${query}`),
      route() as never
    );
  }

  it("answers a run the Site tab's list leaves out past its cap", async () => {
    const answer = await ask("?runId=0190a000-0000-7000-8000-000000000001");
    expect(await answer.json()).toEqual({
      removal: {
        runId: "0190a000-0000-7000-8000-000000000001",
        labels: ["Mobile"],
        open: false,
        left: 2,
        waitingOnDrafts: true,
      },
    });
  });

  it("answers null for a run holding nothing, an unknown one, or one still preparing", async () => {
    for (const id of [
      "0190a000-0000-7000-8000-00000000000f",
      "0190a000-0000-7000-8000-000000000009",
    ]) {
      expect(await (await ask(`?runId=${id}`)).json()).toEqual({
        removal: null,
      });
    }
  });

  it("answers a read naming no run with the removals alone, as the Site tab reports them", async () => {
    const answer = (await (await ask("")).json()) as {
      removals: { runId: string }[];
      undoable: unknown;
    };
    expect(answer.removals.length).toBeGreaterThan(0);
    expect(answer.undoable).toBeNull();
  });

  it("refuses a read naming a run that is not one", async () => {
    await expect(ask("?runId=")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });
});

/** The set every run here removed from, as the stylesheet was emitted then. */
const EMITTED = {
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
    { id: "phone", label: "Phone", maxWidth: 400 },
  ],
  container: [],
};

/** A removal run, as the run store hands it out. */
function run(
  id: string,
  removedIds: string[],
  open: boolean,
  preparing = false
): BreakpointRun {
  return {
    id,
    phase: open ? "converting" : "done",
    cursor: null,
    removedIds,
    readdedIds: [],
    before: null,
    beforeEmitted: EMITTED,
    startedBy: "user:user-1",
    open,
    preparing,
    undoes: null,
  };
}

function held(r: BreakpointRun, leftReasons: string[]): HoldingRun {
  return { run: r, leftReasons };
}

/** An installed removal whose runs are `runs`, or whose read throws it. */
function removals(
  runs: HoldingRun[] | Error,
  logError?: (message: string, meta: Record<string, unknown>) => void
) {
  let asked = 0;
  const service = {
    holding: async () => {
      asked += 1;
      if (runs instanceof Error) throw runs;
      return runs;
    },
    undoable: async () => null,
  } as unknown as BreakpointRemovalService;
  const removal = {
    stored: async () => ({}),
    count: async () => ({ removed: [], unreadable: 0, complete: true }),
    cascade: {
      service: () => service,
      walkMs: 1000,
      countMs: 1000,
      ...(logError === undefined ? {} : { logError }),
    },
  } as unknown as BreakpointRemoval;
  return { removal, holdingAsked: () => asked };
}
