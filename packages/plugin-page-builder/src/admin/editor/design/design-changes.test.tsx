// @vitest-environment jsdom
/**
 * Publishing and discarding from the editor: what each sends (the marks the
 * list showed), that a discard remounts the studios once the read holds the
 * values put back, as an undo does, and that the control shows where no
 * Design panel draws it (the Fonts page).
 */
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  writes: [] as { path: string; body: unknown }[],
  order: [] as string[],
  data: undefined as unknown,
  readFails: false,
  /** How each surface asked to read the site style. */
  readOptions: [] as unknown[],
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  writePluginRoute: vi.fn(async (args: { path: string; body: unknown }) => {
    calls.writes.push({ path: args.path, body: args.body });
    calls.order.push("write");
    return {};
  }),
  // The page's Publish registers its question here; nothing publishes in
  // these cases.
  useBeforeDocumentAction: () => {},
  usePluginClientConfig: () => undefined,
}));
vi.mock("@nextlyhq/plugin-sdk/client", () => ({ useCan: () => true }));
vi.mock("../../site-style-read", () => ({
  useStoredSiteStyle: (options?: unknown) => {
    calls.readOptions.push(options);
    return {
      data: calls.data,
      refetch: async () => {
        calls.order.push("refetch");
        return { isError: calls.readFails };
      },
      readFresh: async () => calls.data,
    };
  },
}));

const { SiteStyleHistoryContext } = await import("../../site-style-client");
const { useDesignChanges } = await import("./design-changes");
const { StyleRevisionContext } = await import("./site-style-history");
const { PublishDesignChangesInHeader } = await import(
  "./publish-design-changes"
);
const { draftedChanges, NO_DESIGN_CHANGES } = await import(
  "../../../site-style-drafts"
);
const { DesignChangesOffer } = await import("../top-bar/design-changes-offer");
const { askPageStyles } = await import("../../page-style-question");
const { pageWearing } = await import("../../__tests__/page-style.fixture");

afterEach(() => {
  cleanup();
  calls.writes.length = 0;
  calls.order.length = 0;
  calls.readOptions.length = 0;
});

const brand = (light: string) => ({
  id: "brand",
  name: "color.brand",
  label: "Brand color",
  kind: "color",
  values: { light },
});

/** The editor's read once ana changed the brand color. */
function waiting() {
  const published = {
    tokens: { tokens: [brand("#2563EB")] },
    fonts: null,
    classes: null,
  };
  const sections = {
    tokens: { tokens: [brand("#1D4ED8")] },
    fonts: null,
    classes: null,
  };
  return {
    ...sections,
    breakpoints: null,
    designChanges: draftedChanges(NO_DESIGN_CHANGES, {
      before: published,
      after: sections,
      by: "ana",
      at: "2026-12-15T05:00:00.000Z",
    }),
  };
}

describe("the editor's design changes", () => {
  it("publishes by the marks the list showed: digests of its values, never the values", async () => {
    calls.data = waiting();
    const { result } = renderHook(() => useDesignChanges(undefined));
    await act(() => result.current.publish(result.current.items));
    expect(calls.writes).toEqual([
      {
        path: "/site/style/changes/publish",
        body: {
          changes: [
            {
              key: "token:brand",
              before: expect.stringMatching(/^[0-9a-z]+\.[0-9a-z]+$/),
              after: expect.stringMatching(/^[0-9a-z]+\.[0-9a-z]+$/),
            },
          ],
        },
      },
    ]);
  });

  it("remounts the studios once a discard's read holds the values put back", async () => {
    calls.data = waiting();
    const rewritten = vi.fn(() => calls.order.push("remount"));
    const history = {
      record: () => () => undefined,
      settled: new Map(),
      rewritten,
    };
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        SiteStyleHistoryContext.Provider,
        { value: history },
        children
      );
    const { result } = renderHook(() => useDesignChanges(undefined), {
      wrapper,
    });
    await act(() => result.current.discard(result.current.items));
    expect(calls.order).toEqual(["write", "refetch", "remount"]);
  });

  it("shows the control where no Design panel draws it, as on the Fonts page", () => {
    calls.data = waiting();
    render(
      createElement(PublishDesignChangesInHeader, { defaults: undefined })
    );
    expect(
      screen.getByRole("button", { name: "Publish design changes · 1" })
    ).toBeTruthy();
  });
});

describe("a discard where no editor holds the studios", () => {
  it("reloads the screen where nothing says which part shows the values, so no control keeps the value put away", async () => {
    calls.data = waiting();
    const reload = vi.fn();
    const real = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...real, reload },
    });
    try {
      const { result } = renderHook(() => useDesignChanges(undefined));
      await act(() => result.current.discard(result.current.items));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: real,
      });
    }
  });
});

describe("a discard on a screen that says which part shows the values", () => {
  it("has that part drawn afresh and reloads nothing, so the screen's other drafts stay", async () => {
    calls.data = waiting();
    const reload = vi.fn();
    const rewritten = vi.fn(() => calls.order.push("remount"));
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        StyleRevisionContext.Provider,
        { value: { revision: 0, rewrites: 0, settling: false, rewritten } },
        children
      );
    const real = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...real, reload },
    });
    try {
      const { result } = renderHook(() => useDesignChanges(undefined), {
        wrapper,
      });
      await act(() => result.current.discard(result.current.items));
      expect(calls.order).toEqual(["write", "refetch", "remount"]);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: real,
      });
    }
  });
});

describe("a discard on a screen that draws none of the values", () => {
  it("reloads nothing, so a draft on another of its tabs is kept", async () => {
    calls.data = waiting();
    const reload = vi.fn();
    const real = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...real, reload },
    });
    try {
      const { result } = renderHook(() =>
        useDesignChanges(undefined, { reloadWhereNoEditor: false })
      );
      await act(() => result.current.discard(result.current.items));
      expect(calls.order).toEqual(["write", "refetch"]);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: real,
      });
    }
  });
});

describe("a refused discard", () => {
  it("remounts nothing, so the refusal stays on screen", async () => {
    calls.data = waiting();
    const { writePluginRoute } = await import("@nextlyhq/plugin-sdk/admin");
    vi.mocked(writePluginRoute).mockRejectedValueOnce(
      new Error("Brand color was changed by Ben Ito")
    );
    const rewritten = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        SiteStyleHistoryContext.Provider,
        {
          value: {
            record: () => () => undefined,
            settled: new Map(),
            rewritten,
          },
        },
        children
      );
    const { result } = renderHook(() => useDesignChanges(undefined), {
      wrapper,
    });
    await expect(
      act(() => result.current.discard(result.current.items))
    ).rejects.toThrow("Brand color was changed by Ben Ito");
    expect(rewritten).not.toHaveBeenCalled();
  });
});

describe("a discard whose read back fails", () => {
  it("says so, and remounts nothing over the earlier answer", async () => {
    calls.data = waiting();
    calls.readFails = true;
    const rewritten = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        SiteStyleHistoryContext.Provider,
        {
          value: {
            record: () => () => undefined,
            settled: new Map(),
            rewritten,
          },
        },
        children
      );
    try {
      const { result } = renderHook(() => useDesignChanges(undefined), {
        wrapper,
      });
      await expect(
        act(() => result.current.discard(result.current.items))
      ).rejects.toThrow("couldn't be read again");
      expect(rewritten).not.toHaveBeenCalled();
    } finally {
      calls.readFails = false;
    }
  });
});

describe("when the site style is read", () => {
  it("is read as the Design panel's list mounts, and only on demand for the page's Publish", async () => {
    calls.data = waiting();
    renderHook(() => useDesignChanges(undefined));
    expect(calls.readOptions.at(-1)).toEqual({ readOnMount: true });

    calls.readOptions.length = 0;
    render(createElement(DesignChangesOffer));
    expect(calls.readOptions.length).toBeGreaterThan(0);
    expect(
      calls.readOptions.every(
        options =>
          (options as { readOnMount?: boolean } | undefined)?.readOnMount ===
          false
      )
    ).toBe(true);
  });
});

describe("what a page's Publish names of the waiting design changes", () => {
  it("names the changed styles the page draws with also where one of its stored documents is damaged", async () => {
    const look = (fontSize: string) => ({
      id: "lead",
      slug: "lead",
      label: "Lead",
      orderIndex: 0,
      styles: { base: { base: { fontSize } } },
    });
    const site = (fontSize: string) => ({
      tokens: null,
      fonts: null,
      classes: [look(fontSize)],
    });
    calls.data = {
      ...site("2rem"),
      breakpoints: null,
      designChanges: draftedChanges(NO_DESIGN_CHANGES, {
        before: site("1rem"),
        after: site("2rem"),
        by: "ana",
        at: "2026-12-15T05:00:00.000Z",
      }),
    };
    const form = {};
    render(createElement(DesignChangesOffer, { control: form as never }));
    // The page's second blocks field holds what no editor stored.
    for (const damaged of [null, "{}", { nodes: "none" }]) {
      const named = await askPageStyles(form, () => [
        pageWearing("lead"),
        damaged,
      ]);
      expect(named?.items.map(item => item.key)).toEqual(["style:lead"]);
    }
  });
});
