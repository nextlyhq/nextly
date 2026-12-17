/**
 * The Content panel's folds, kept for the person on the server.
 *
 * Before the preferences read answers, the panel draws the folds the server
 * last answered on this device; once it answers, the server's folds are drawn
 * and kept on the device for the next fresh tab. The folds the device alone
 * kept before are forgotten and never drawn. A toggle sends one fold and
 * whether it now differs, from what the page draws at that moment; one made
 * before the server answered builds on the folds the device kept. The device
 * keeps only what the server answered, never a fold drawn and not yet kept.
 *
 * The folds send no read of their own (the frame draws them before the
 * session is known): the panel's read brings the answer. So each render here
 * also mounts that read, on the same query client, unless a test says not.
 * The device keeps the server's whole last answer, of which the folds are
 * one preference; it is read here as stored.
 *
 * Each test loads the module afresh: it forgets the device-only folds once
 * per page, and the preferences hook counts the changes the page has sent.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyPreferencesChange,
  type MyPreferences,
  type MyPreferencesChange,
} from "@admin/hooks/queries/useMyPreferences";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

/** The person each page here confirms as signed in. */
const PERSON = "user-a";

/** Where the device keeps the server's last answer, for that person. */
const ANSWERED_KEY = `nextly:admin:preferences-answered:${PERSON}`;

/** Keep an answer with `contentFolds` on the device, as the server gave it. */
function keepFoldsOnDevice(contentFolds: string[]): void {
  localStorage.setItem(ANSWERED_KEY, JSON.stringify(preferences(contentFolds)));
}

/** The folds of the answer the device keeps, as stored; null when none. */
function foldsOnDevice(): unknown {
  const kept: unknown = JSON.parse(
    localStorage.getItem(ANSWERED_KEY) ?? "null"
  );
  return typeof kept === "object" && kept !== null && "contentFolds" in kept
    ? kept.contentFolds
    : null;
}

/** Where the device alone kept the folds, before the server kept them. */
const DEVICE_ONLY_KEY = "nextly:admin:content-panel-folds";

/** A promise settled by the test, for an answer still on its way. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function preferences(contentFolds: string[]): MyPreferences {
  return {
    contentFolds,
    contentLastList: null,
    editorPanel: "open",
    mediaView: "grid",
  };
}

/**
 * A server holding the person's preferences from `start`: each change sent
 * is applied to them, and answered with them all.
 */
function serverKeeping(start: MyPreferences): void {
  let held = start;
  api.patch.mockImplementation(
    async (_path: string, change: MyPreferencesChange) => {
      held = applyPreferencesChange(held, change);
      return { item: held };
    }
  );
}

/**
 * A fresh page: the module registry is reset, and the renderer, the query
 * client and the folds are loaded from it together, so they share one React.
 */
async function load() {
  vi.resetModules();
  const rtl = await import("@testing-library/react");
  const query = await import("@tanstack/react-query");
  const folds = await import("../content-folds");
  const preferencesHook = await import("@admin/hooks/queries/useMyPreferences");
  const memory = await import("@admin/lib/device-memory/device-memory");
  memory.resetDeviceMemoryForTests();
  // The page has confirmed who is signed in, as it has once the startup
  // request is answered: the device keeps the answer under their id.
  memory.confirmLabels({
    user: PERSON,
    schemaVersion: "1",
    permissionVersion: "p1",
  });
  return { rtl, query, folds, preferencesHook };
}

type Page = Awaited<ReturnType<typeof load>>;

let page: Page | undefined;

/**
 * The folds on a fresh page. `read` mounts the panel's preferences read
 * beside them, as the panel does; without it nothing on the page reads.
 */
async function renderFolds({ read = true }: { read?: boolean } = {}) {
  const loaded = await load();
  page = loaded;
  const { QueryClient, QueryClientProvider } = loaded.query;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }
  const { useContentFolds } = loaded.folds;
  const { useMyPreferences } = loaded.preferencesHook;
  function ReadingFolds() {
    useMyPreferences();
    return useContentFolds();
  }
  const view = loaded.rtl.renderHook(read ? ReadingFolds : useContentFolds, {
    wrapper,
  });
  return { ...view, rtl: loaded.rtl };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  // A change is drawn at once; its answer is left on its way.
  api.patch.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  page?.rtl.cleanup();
  page = undefined;
});

describe("the folds drawn", () => {
  it("are the device's last answered folds until the server answers, then the server's", async () => {
    keepFoldsOnDevice(["singles"]);
    const read = deferred<MyPreferences>();
    api.get.mockReturnValue(read.promise);
    const { result, rtl } = await renderFolds();

    // Fails against folds drawn only from the server: nothing would be
    // folded before it answers, and the heading would close under the reader.
    expect(result.current.isFolded("singles")).toBe(true);
    expect(result.current.isFolded("collections")).toBe(false);

    await rtl.act(async () => {
      read.resolve(preferences(["collections"]));
      await read.promise;
    });

    // Fails against preferring, or merging in, the device's list once the
    // server has answered: the server's folds win.
    await rtl.waitFor(() =>
      expect(result.current.isFolded("collections")).toBe(true)
    );
    expect(result.current.isFolded("singles")).toBe(false);
  });

  it("keeps the server's folds on the device for the next fresh tab", async () => {
    keepFoldsOnDevice(["singles"]);
    api.get.mockResolvedValue(preferences(["group:shop", "collections"]));
    const { rtl } = await renderFolds();

    // Fails against keeping the device list only on a toggle, or never: the
    // next fresh tab would draw the folds of an earlier visit.
    await rtl.waitFor(() =>
      expect(foldsOnDevice()).toEqual(["group:shop", "collections"])
    );
  });

  // Fails against folds that send the preferences read themselves: the frame
  // draws them before the session is known, and a read sent then could send
  // a signed-out person elsewhere.
  it("send no preferences read of their own, and draw the device's folds", async () => {
    keepFoldsOnDevice(["singles"]);
    api.get.mockReturnValue(new Promise(() => {}));
    const { result, rtl } = await renderFolds({ read: false });
    await rtl.act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });

    expect(api.get).not.toHaveBeenCalled();
    // Control: the folds are drawn, from the device's copy.
    expect(result.current.isFolded("singles")).toBe(true);
  });

  it("forgets the folds the device alone kept, and never draws them", async () => {
    localStorage.setItem(DEVICE_ONLY_KEY, JSON.stringify(["collections"]));
    const read = deferred<MyPreferences>();
    api.get.mockReturnValue(read.promise);
    const { result, rtl } = await renderFolds();

    // Fails against falling back to the device-only folds while the server
    // has not answered, and against leaving them in storage.
    expect(result.current.isFolded("collections")).toBe(false);
    expect(localStorage.getItem(DEVICE_ONLY_KEY)).toBeNull();

    await rtl.act(async () => {
      read.resolve(preferences([]));
      await read.promise;
    });

    // Fails against carrying the device-only folds into what the device
    // keeps from the server's answer.
    await rtl.waitFor(() => expect(foldsOnDevice()).toEqual([]));
    expect(result.current.isFolded("collections")).toBe(false);
  });
});

describe("a toggle", () => {
  it("sends a fold not folded as differing, and a folded one as not", async () => {
    api.get.mockResolvedValue(preferences(["singles"]));
    serverKeeping(preferences(["singles"]));
    const { result, rtl } = await renderFolds();
    await rtl.waitFor(() =>
      expect(result.current.isFolded("singles")).toBe(true)
    );

    rtl.act(() => {
      result.current.toggle("collections");
    });
    // Sent a tick after it is drawn, once what sends changes has loaded.
    await rtl.waitFor(() =>
      expect(api.patch.mock.calls).toStrictEqual([
        ["/me/preferences", { contentFolds: { collections: true } }],
      ])
    );
    // Answered (the device keeps the answer), so the next toggle is sent as
    // soon as it is made.
    await rtl.waitFor(() =>
      expect(foldsOnDevice()).toEqual(["singles", "collections"])
    );
    await rtl.act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    rtl.act(() => {
      result.current.toggle("singles");
    });

    // Fails against sending the whole list, or a fixed `true` per toggle.
    await rtl.waitFor(() =>
      expect(api.patch.mock.calls).toStrictEqual([
        ["/me/preferences", { contentFolds: { collections: true } }],
        ["/me/preferences", { contentFolds: { singles: false } }],
      ])
    );
    await rtl.waitFor(() =>
      expect(result.current.isFolded("collections")).toBe(true)
    );
    expect(result.current.isFolded("singles")).toBe(false);
  });

  it("sends both of two quick toggles of different folds", async () => {
    api.get.mockResolvedValue(preferences([]));
    serverKeeping(preferences([]));
    const { result, rtl } = await renderFolds();
    await rtl.waitFor(() => expect(foldsOnDevice()).toEqual([]));

    // Both from one render, as two clicks before the panel draws again.
    const { toggle } = result.current;
    rtl.act(() => {
      toggle("group:shop");
      toggle("group:blog");
    });
    // The second is sent once the first is answered (the order itself is
    // held by the preferences hook's own tests).
    await rtl.waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));

    // Fails against coalescing quick toggles into one request, or sending
    // the folds of the render the toggle was made in, where the second
    // request would undo the first fold on the server.
    expect(api.patch.mock.calls).toStrictEqual([
      ["/me/preferences", { contentFolds: { "group:shop": true } }],
      ["/me/preferences", { contentFolds: { "group:blog": true } }],
    ]);
    await rtl.waitFor(() =>
      expect(result.current.isFolded("group:shop")).toBe(true)
    );
    expect(result.current.isFolded("group:blog")).toBe(true);
  });

  it("unfolds again on a second quick toggle of the same fold", async () => {
    api.get.mockResolvedValue(preferences([]));
    serverKeeping(preferences([]));
    const { result, rtl } = await renderFolds();
    await rtl.waitFor(() => expect(foldsOnDevice()).toEqual([]));

    const { toggle } = result.current;
    rtl.act(() => {
      toggle("collections");
      toggle("collections");
    });
    // The second is sent once the first is answered (the order itself is
    // held by the preferences hook's own tests).
    await rtl.waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));

    // Fails against reading the folds from the render the toggle was made
    // in: both requests would say `true`, and the second click would be lost.
    expect(api.patch.mock.calls).toStrictEqual([
      ["/me/preferences", { contentFolds: { collections: true } }],
      ["/me/preferences", { contentFolds: { collections: false } }],
    ]);
    // Unfolded before the toggles too, so the drawn state is read only once
    // the second answer and the cache's notifications have reached the render.
    await rtl.act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    expect(result.current.isFolded("collections")).toBe(false);
  });
});

describe("a toggle before the server has answered", () => {
  it("builds on the device's folds while the read is on its way, and sends only the toggled fold", async () => {
    keepFoldsOnDevice(["singles", "group:shop"]);
    api.get.mockReturnValue(new Promise(() => {}));
    const { result, rtl } = await renderFolds();
    // Control: the device's folds are drawn before the toggle.
    expect(result.current.isFolded("singles")).toBe(true);

    rtl.act(() => {
      result.current.toggle("collections");
    });

    await rtl.waitFor(() =>
      expect(api.patch.mock.calls).toStrictEqual([
        ["/me/preferences", { contentFolds: { collections: true } }],
      ])
    );
    await rtl.waitFor(() =>
      expect(result.current.isFolded("collections")).toBe(true)
    );
    // Fails against building the change on the empty defaults: the page
    // would draw `collections` alone, unfolding the device's other folds.
    expect(result.current.isFolded("singles")).toBe(true);
    expect(result.current.isFolded("group:shop")).toBe(true);
  });

  it("builds on the device's folds after the read failed", async () => {
    keepFoldsOnDevice(["singles", "group:shop"]);
    api.get.mockRejectedValue(new Error("offline"));
    const { result, rtl } = await renderFolds();
    await rtl.waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    await rtl.act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    expect(result.current.isFolded("singles")).toBe(true);

    rtl.act(() => {
      result.current.toggle("collections");
    });

    await rtl.waitFor(() =>
      expect(api.patch.mock.calls).toStrictEqual([
        ["/me/preferences", { contentFolds: { collections: true } }],
      ])
    );
    await rtl.waitFor(() =>
      expect(result.current.isFolded("collections")).toBe(true)
    );
    // Fails against building the change on the empty defaults, as above.
    expect(result.current.isFolded("singles")).toBe(true);
    expect(result.current.isFolded("group:shop")).toBe(true);
  });
});

describe("the folds kept on the device", () => {
  /** Let every settled promise's handlers and the render's effects run. */
  async function settle(rtl: Page["rtl"]) {
    await rtl.act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
  }

  it("hold a fold only once the server's answer to it arrives", async () => {
    api.get.mockResolvedValue(preferences([]));
    const answer = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValue(answer.promise);
    const { result, rtl } = await renderFolds();
    await rtl.waitFor(() => expect(foldsOnDevice()).toEqual([]));

    rtl.act(() => {
      result.current.toggle("collections");
    });
    await rtl.waitFor(() =>
      expect(result.current.isFolded("collections")).toBe(true)
    );
    await settle(rtl);
    // Fails against keeping the drawn folds on the device: a fold the server
    // has not kept would be drawn by the next fresh tab.
    expect(foldsOnDevice()).toEqual([]);

    await rtl.act(async () => {
      answer.resolve({ item: preferences(["collections"]) });
      await answer.promise;
    });
    // Control: the server's answer to the change is kept, so the absence
    // above is the answer's, not a device copy that is never written again.
    // The answer equals the drawn folds, so this also fails against keeping
    // the copy from an effect over the drawn folds: structural sharing keeps
    // the drawn list, and such an effect never runs again.
    await rtl.waitFor(() => expect(foldsOnDevice()).toEqual(["collections"]));
  });

  it("never hold a fold the server refused", async () => {
    api.get.mockResolvedValue(preferences([]));
    api.patch.mockRejectedValue(new Error("refused"));
    const { result, rtl } = await renderFolds();
    await rtl.waitFor(() => expect(foldsOnDevice()).toEqual([]));

    rtl.act(() => {
      result.current.toggle("collections");
    });
    await rtl.waitFor(() =>
      expect(result.current.isFolded("collections")).toBe(true)
    );
    await settle(rtl);
    await settle(rtl);

    // Fails against keeping the drawn folds on the device: the refused fold
    // stays drawn on this page, and the device copy stays the server's.
    expect(result.current.isFolded("collections")).toBe(true);
    expect(foldsOnDevice()).toEqual([]);
    expect(api.patch).toHaveBeenCalledTimes(1);
  });
});
