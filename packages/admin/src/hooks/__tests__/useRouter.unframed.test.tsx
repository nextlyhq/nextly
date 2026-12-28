/**
 * A page nobody may frame is drawn only in a document loaded at its own
 * address: the headers that forbid framing come with the document, and the
 * admin moves between its pages without loading one.
 *
 * Driven through the real `useRouter` and the real history methods, with what
 * the browser says of the document it loaded, and the load itself, stood in.
 */
import { act, renderHook } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

import {
  clearPluginPages,
  registerPluginPage,
} from "@admin/lib/plugins/plugin-route-registry";
import * as unframed from "@admin/lib/plugins/unframed-document";

import { useRouter } from "../useRouter";

vi.mock("../useHydration", () => ({ useHydration: () => true }));

const UNFRAMED = "/admin/alone/acme/consent";
/** The component of the plugin page declared at that address. */
const CONSENT = "@acme/plugin/admin#Consent";

let load: MockInstance<typeof unframed.loadThisAddress>;

/** The document the browser says it loaded, or that it can't say. */
function documentLoadedAt(pathname: string | null): void {
  vi.spyOn(performance, "getEntriesByType").mockReturnValue(
    pathname === null
      ? []
      : ([
          // `reload`, as it stays for every move made after a reload.
          { name: `${window.location.origin}${pathname}`, type: "reload" },
        ] as unknown as PerformanceEntryList)
  );
}

beforeEach(() => {
  load = vi
    .spyOn(unframed, "loadThisAddress")
    .mockImplementation(() => undefined);
  window.history.replaceState(null, "", "/admin/login");
});

afterEach(() => {
  clearPluginPages();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

/** Lets the history patch's deferred `locationchange` arrive. */
const settled = () => act(async () => Promise.resolve());

describe("a move to a page nobody may frame", () => {
  it.each([
    [
      "pushed, as after signing in",
      () => window.history.pushState(null, "", UNFRAMED),
    ],
    ["replaced", () => window.history.replaceState(null, "", UNFRAMED)],
  ])("loads it as a document of its own when %s", async (_how, move) => {
    documentLoadedAt("/admin/login");
    const { result, unmount } = renderHook(() => useRouter());
    move();
    await settled();
    expect(load).toHaveBeenCalledTimes(1);
    // Until the browser has loaded it, the page being left stays.
    expect(result.current.pathname).toBe("/admin/login");
    unmount();
  });

  it("draws it in the document loaded at its address", () => {
    window.history.replaceState(null, "", `${UNFRAMED}?request=1`);
    documentLoadedAt(`${UNFRAMED}/?request=1`);
    const { result, unmount } = renderHook(() => useRouter());
    expect(load).not.toHaveBeenCalled();
    expect(result.current.pathname).toBe(UNFRAMED);
    unmount();
  });

  it("loads it on arriving from a page of the site that isn't the admin's", () => {
    window.history.replaceState(null, "", UNFRAMED);
    documentLoadedAt("/");
    const { unmount } = renderHook(() => useRouter());
    expect(load).toHaveBeenCalledTimes(1);
    unmount();
  });

  it.each([
    ["the browser names another address still", "/admin/login"],
    ["the browser can't say what it loaded", null],
  ])("loads it once, and then doesn't draw it, where %s", (_why, at) => {
    window.history.replaceState({ held: 1 }, "", UNFRAMED);
    documentLoadedAt(at);
    load.mockRestore();
    // jsdom loads no document: what the load leaves on the entry is what counts.
    unframed.loadThisAddress();
    expect(window.history.state).toMatchObject({ held: 1 });
    expect(unframed.unframedStanding(UNFRAMED)).toBe("refuse");

    // Another page nobody may frame, moved to from here, is loaded in turn.
    window.history.pushState(null, "", "/admin/alone/acme/other");
    expect(unframed.unframedStanding("/admin/alone/acme/other")).toBe("load");
  });

  it.each([
    ["isn't drawn", "names another address", "/admin/login", undefined],
    ["isn't drawn", "can't say what it loaded", null, undefined],
    ["is drawn", "names its own", UNFRAMED, CONSENT],
  ])(
    "%s after its load was tried, where the browser %s",
    (_drawn, _says, at, component) => {
      registerPluginPage({
        slug: "acme",
        path: "consent",
        component: CONSENT,
        forbidsFraming: true,
      });
      window.history.replaceState(
        { nextlyLoadedAsDocument: true },
        "",
        UNFRAMED
      );
      documentLoadedAt(at);
      const { result, unmount } = renderHook(() => useRouter());
      expect(load).not.toHaveBeenCalled();
      expect(result.current.pathname).toBe(UNFRAMED);
      expect(result.current.route).not.toBeNull();
      expect(result.current.route?.pluginComponentPath).toBe(component);
      unmount();
    }
  );

  it("leaves every other move as it was", async () => {
    documentLoadedAt("/admin/login");
    const { result, unmount } = renderHook(() => useRouter());
    window.history.pushState(null, "", "/admin/plugins/acme/overview");
    await settled();
    expect(load).not.toHaveBeenCalled();
    expect(result.current.pathname).toBe("/admin/plugins/acme/overview");
    unmount();
  });
});
