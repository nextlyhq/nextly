/**
 * Which view Media opens in: the grid for someone who never chose, as the
 * agreed Media design does, and otherwise the view the person last chose on
 * any device, kept on the server with their other preferences. It is drawn
 * from the first render that draws either view: the other view is never drawn
 * first and then swapped, which a person sees as a flash. Until the page has
 * the person's answer, Media draws neither.
 *
 * The grid and the list are watched by counting their renders, so "never
 * drawn" covers the loading render too, not only what is on screen at the
 * end.
 */
import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestQueryClient,
  renderWithProviders,
} from "@admin/__tests__/utils";
import {
  DEFAULT_PREFERENCES,
  MY_PREFERENCES_KEY,
  MY_PREFERENCES_PATH,
  type MyPreferences,
  type MyPreferencesChange,
  noteAnswerDrawn,
  useChangeMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import { authSessionKey } from "@admin/hooks/queries/useAuthSession";
import {
  beginStartupRequest,
  resetStartupRequestForTests,
  startupResponseHeaders,
} from "@admin/lib/api/startup-request";
import {
  confirmLabels,
  deviceMemorySession,
  forgetPerson,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";

/**
 * The person's preferences read, and each change sent, as the server answers.
 */
const prefs = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: prefs }));

const api = vi.hoisted(() => ({ fetchMedia: vi.fn() }));
vi.mock("@admin/services/mediaApi", () => ({
  fetchMedia: (...a: unknown[]) => api.fetchMedia(...a),
  listRootFolders: vi.fn(() => Promise.resolve([])),
  listSubfolders: vi.fn(() => Promise.resolve([])),
  getFolderContents: vi.fn(),
  updateMedia: vi.fn(),
  bulkDeleteMedia: vi.fn(),
  deleteMedia: vi.fn(),
  getMediaById: vi.fn(),
  uploadMedia: vi.fn(),
  createFolder: vi.fn(),
  getFolderById: vi.fn(),
  updateFolder: vi.fn(),
  deleteFolder: vi.fn(),
  moveMediaToFolder: vi.fn(),
  mediaFetchJson: vi.fn(),
}));

vi.mock("../media-library-api", () => ({
  fetchMediaLibraryCounts: vi.fn(() =>
    Promise.resolve({
      all: 1,
      missingAltText: 0,
      unused: 0,
      usageRecorded: true,
      root: 1,
      folders: {},
    })
  ),
  fetchMediaUsage: vi.fn(),
  deleteMediaLater: vi.fn(),
  undoMediaDelete: vi.fn(),
  replaceMediaFile: vi.fn(),
}));

vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));

/** How many times each view has been drawn, the loading render included. */
const drawn = vi.hoisted(() => ({ grid: 0, list: 0 }));

vi.mock("../MediaGrid", async importOriginal => {
  const actual = await importOriginal<typeof import("../MediaGrid")>();
  return {
    ...actual,
    MediaGrid: (props: React.ComponentProps<typeof actual.MediaGrid>) => {
      drawn.grid += 1;
      return <actual.MediaGrid {...props} />;
    },
  };
});

vi.mock("../MediaListView", async importOriginal => {
  const actual = await importOriginal<typeof import("../MediaListView")>();
  return {
    ...actual,
    MediaListView: (
      props: React.ComponentProps<typeof actual.MediaListView>
    ) => {
      drawn.list += 1;
      return <actual.MediaListView {...props} />;
    },
  };
});

import { MediaProvider } from "@admin/context/providers/MediaProvider";

import { MediaLibrary } from "..";

/** The person each test is signed in as, and another who used the browser. */
const PERSON = "user-a";
const OTHER = "user-b";

/** Where the device keeps the server's last answer for a person. */
const answeredKey = (person: string) =>
  `nextly:admin:preferences-answered:${person}`;

/** Where a device alone kept the view, before the server kept it. */
const DEVICE_VIEW_KEY = "nextly:admin:media:view-mode";

/** What the server answers for the person, at their defaults otherwise. */
function answer(mediaView: "grid" | "list"): MyPreferences {
  return { ...DEFAULT_PREFERENCES, mediaView };
}

/**
 * Keep `preferences` on this device as the server's last answer for `person`.
 */
function keptOnDevice(person: string, preferences: MyPreferences): void {
  window.localStorage.setItem(answeredKey(person), JSON.stringify(preferences));
}

function serveMedia() {
  api.fetchMedia.mockResolvedValue({
    data: [
      {
        id: "m1",
        filename: "photo-1.jpg",
        originalFilename: "photo-1.jpg",
        mimeType: "image/jpeg",
        size: 1000,
        width: 1600,
        height: 900,
        url: "/uploads/photo-1.jpg",
        altText: "Photo 1",
        folderId: null,
        uploadedAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        uploadedBy: "u1",
      },
    ],
    meta: { total: 1, page: 1, limit: 24, totalPages: 1 },
  });
}

/** Another preference's change, as the editors' panel toggle makes one. */
const changeAnother = vi.hoisted(() => ({
  send: undefined as undefined | ((change: MyPreferencesChange) => void),
}));

/** What another screen of the page renders: one that changes a preference. */
function OtherPreference() {
  changeAnother.send = useChangeMyPreferences();
  return null;
}

function renderMedia(queryClient = createTestQueryClient()) {
  serveMedia();
  renderWithProviders(
    <MediaProvider>
      <MediaLibrary />
      <OtherPreference />
    </MediaProvider>,
    { queryClient }
  );
  return queryClient;
}

/** The items have arrived, so the loading render is behind what is counted. */
async function itemsShown() {
  await waitFor(() =>
    expect(screen.getAllByText("photo-1.jpg").length).toBeGreaterThan(0)
  );
}

/**
 * `preferences` drawn as the server's answer for the person confirmed now, as
 * the page's read, or a change's answer, draws it.
 */
function serverAnswered(queryClient: QueryClient, preferences: MyPreferences) {
  queryClient.setQueryData(MY_PREFERENCES_KEY, preferences);
  noteAnswerDrawn(queryClient, deviceMemorySession());
}

/** A promise and the means to settle it from the test. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  drawn.grid = 0;
  drawn.list = 0;
  window.localStorage.clear();
  resetDeviceMemoryForTests();
  // Signed in, as Media only ever is: its screen draws once the server has
  // confirmed the session.
  confirmLabels({ user: PERSON, schemaVersion: "1", permissionVersion: "p1" });
  prefs.get.mockReset();
  prefs.patch.mockReset();
  prefs.get.mockImplementation(path =>
    path === MY_PREFERENCES_PATH
      ? Promise.resolve(answer("grid"))
      : new Promise(() => {})
  );
  prefs.patch.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
  resetStartupRequestForTests();
});

/**
 * A page whose startup request answered for `startupEmail`, carrying
 * `preferences`, and whose session the server confirmed for `confirmedEmail`:
 * the query client Media is drawn in, as the admin's is when Media first
 * renders.
 */
async function pageAfterStartup(
  startupEmail: string,
  confirmedEmail: string,
  preferences: MyPreferences
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            parts: [
              {
                path: "/auth/session",
                status: 200,
                body: { data: { user: { id: "u1", email: startupEmail } } },
              },
              { path: MY_PREFERENCES_PATH, status: 200, body: preferences },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    )
  );
  beginStartupRequest("http://localhost/admin/api", [
    "/auth/session",
    MY_PREFERENCES_PATH,
  ]);
  await startupResponseHeaders();
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(authSessionKey, {
    isSetup: true,
    isAuthenticated: true,
    hasRole: true,
    email: confirmedEmail,
  });
  return queryClient;
}

describe("the view Media opens in", () => {
  it("is the grid for someone who has never chosen one", async () => {
    renderMedia();
    await itemsShown();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });

  it("is the list the server keeps for the person, the grid never drawn", async () => {
    prefs.get.mockResolvedValue(answer("list"));
    renderMedia();
    await itemsShown();

    expect(drawn.list).toBeGreaterThan(0);
    expect(drawn.grid).toBe(0);
  });

  it("is the grid the server keeps for the person, the list never drawn", async () => {
    // The device kept the list once: the server's answer is what is drawn.
    keptOnDevice(PERSON, answer("list"));
    prefs.get.mockResolvedValue(answer("grid"));
    renderMedia();
    await itemsShown();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });

  it("draws the answer this page already has in its first render, without a wait", () => {
    // A visit after the first read, or a move from another screen: the
    // answer is in before Media is.
    const queryClient = createTestQueryClient();
    serverAnswered(queryClient, answer("list"));
    renderMedia(queryClient);

    // Synchronously, before anything is awaited.
    expect(drawn.list).toBeGreaterThan(0);
    expect(drawn.grid).toBe(0);
    expect(document.querySelector("[data-media-view-pending]")).toBeNull();
  });

  it("draws neither view until the person's answer is in, then that one", async () => {
    // A device that kept nothing, with the read still on its way.
    const read = deferred<MyPreferences>();
    prefs.get.mockReturnValue(read.promise);
    renderMedia();

    await waitFor(() =>
      expect(document.querySelector("[data-media-view-pending]")).not.toBeNull()
    );
    expect(drawn.grid).toBe(0);
    expect(drawn.list).toBe(0);

    await act(async () => read.resolve(answer("list")));
    await itemsShown();

    expect(drawn.list).toBeGreaterThan(0);
    expect(drawn.grid).toBe(0);
    expect(document.querySelector("[data-media-view-pending]")).toBeNull();
  });

  it("waits for the answer even where the device kept a view, so a change made elsewhere is drawn", async () => {
    // The device kept the list; the person chose the grid in another browser.
    keptOnDevice(PERSON, answer("list"));
    const read = deferred<MyPreferences>();
    prefs.get.mockReturnValue(read.promise);
    renderMedia();

    await waitFor(() =>
      expect(document.querySelector("[data-media-view-pending]")).not.toBeNull()
    );
    await act(async () => read.resolve(answer("grid")));
    await itemsShown();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });
});

describe("the startup request's answer", () => {
  it("is drawn in Media's first render, with no wait", async () => {
    // The page's own read has not answered: only the startup request has.
    prefs.get.mockReturnValue(new Promise(() => {}));
    const queryClient = await pageAfterStartup(
      "a@example.com",
      "a@example.com",
      answer("list")
    );
    renderMedia(queryClient);

    // Synchronously, before anything is awaited.
    expect(drawn.list).toBeGreaterThan(0);
    expect(drawn.grid).toBe(0);
    expect(document.querySelector("[data-media-view-pending]")).toBeNull();
  });

  it("is never drawn for another person the page confirmed since", async () => {
    const read = deferred<MyPreferences>();
    prefs.get.mockReturnValue(read.promise);
    const queryClient = await pageAfterStartup(
      "a@example.com",
      "b@example.com",
      answer("list")
    );
    renderMedia(queryClient);

    expect(document.querySelector("[data-media-view-pending]")).not.toBeNull();
    await act(async () => read.resolve(answer("grid")));
    await itemsShown();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });
});

describe("the startup request's answer, after the person signed out and back in on the same page", () => {
  it("is not drawn: Media waits for their answer now, which may have changed since", async () => {
    const read = deferred<MyPreferences>();
    prefs.get.mockReturnValue(read.promise);
    const queryClient = await pageAfterStartup(
      "a@example.com",
      "a@example.com",
      answer("list")
    );
    // Signed out, then the same person signed back in, with no reload: the
    // startup answer is still the first page load's.
    forgetPerson();
    confirmLabels({
      user: PERSON,
      schemaVersion: "1",
      permissionVersion: "p1",
    });
    renderMedia(queryClient);

    expect(document.querySelector("[data-media-view-pending]")).not.toBeNull();
    // Meanwhile they chose the grid on another device.
    await act(async () => read.resolve(answer("grid")));
    await itemsShown();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });
});

describe("once Media has drawn a view", () => {
  it("keeps it when a later answer carries a view chosen on another device", async () => {
    const queryClient = renderMedia();
    await itemsShown();
    expect(drawn.grid).toBeGreaterThan(0);

    // The server's answer to a change of another preference (a fold, say),
    // carrying the list the person chose on another device meanwhile.
    act(() => {
      serverAnswered(queryClient, answer("list"));
    });
    // Past the query cache's own notice of the change, which comes on a later
    // task, so a redraw it would cause has happened.
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));

    expect(drawn.list).toBe(0);
    expect(screen.getByRole("button", { name: "Grid view" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });
});

describe("another person confirmed while Media stays open", () => {
  it("is drawn their own view, not the view held for the last person", async () => {
    const queryClient = renderMedia();
    await itemsShown();
    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await waitFor(() => expect(drawn.list).toBeGreaterThan(0));

    // Another person confirmed in this page with no sign-out between (a new
    // session begins), and their own preferences answered: the grid.
    act(() => {
      confirmLabels({
        user: OTHER,
        schemaVersion: "1",
        permissionVersion: "p1",
      });
      serverAnswered(queryClient, answer("grid"));
    });
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));

    expect(screen.getByRole("button", { name: "Grid view" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(document.querySelector("tr[data-row-id]")).toBeNull();
  });
});

describe("preferences drawn ahead of the server's first answer", () => {
  it("are not taken for the person's view: Media waits for the server's", async () => {
    // The page's first read is on its way, and another preference (the
    // editors' panel) is changed meanwhile: the read is let go, and the page
    // draws its preferences on the defaults, whose grid the server never
    // confirmed.
    prefs.get.mockReturnValue(new Promise(() => {}));
    const saved = deferred<unknown>();
    prefs.patch.mockReturnValue(saved.promise);
    renderMedia();
    await waitFor(() => expect(prefs.get).toHaveBeenCalledTimes(1));
    act(() => changeAnother.send?.({ editorPanel: "folded" }));
    await waitFor(() => expect(prefs.patch).toHaveBeenCalledTimes(1));
    // Past the let-go read's own settling, so a fallback it caused is seen.
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));

    expect(document.querySelector("[data-media-view-pending]")).not.toBeNull();
    expect(drawn.grid).toBe(0);

    // The change's answer: every preference as the server keeps them.
    await act(async () =>
      saved.resolve({ item: { ...answer("list"), editorPanel: "folded" } })
    );
    await itemsShown();

    expect(drawn.list).toBeGreaterThan(0);
    expect(drawn.grid).toBe(0);
  });
});

describe("the server's answer, equal to what was drawn ahead of it", () => {
  it("still ends Media's wait", async () => {
    // Drawn ahead of any answer (another preference changed on the defaults
    // before the first read answered), and settled, nothing on its way.
    const ahead = { ...DEFAULT_PREFERENCES, editorPanel: "folded" as const };
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(MY_PREFERENCES_KEY, ahead);
    renderMedia(queryClient);
    // Media's own items in and settled first, so nothing but the answer
    // could draw Media again.
    await waitFor(() => expect(api.fetchMedia).toHaveBeenCalled());
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));
    expect(document.querySelector("[data-media-view-pending]")).not.toBeNull();

    // The change's answer holds exactly what was drawn: the data stays as it
    // is, and only the answer's arrival is news.
    act(() => serverAnswered(queryClient, { ...ahead }));
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));

    expect(drawn.grid).toBeGreaterThan(0);
    expect(document.querySelector("[data-media-view-pending]")).toBeNull();
  });
});

describe("when the person's preferences could never be read", () => {
  /**
   * The page's first read was let go for a change of another preference made
   * while it was on its way, and that change and the read after it both
   * failed: the route answered 500 each time.
   */
  async function neverRead() {
    const failed = Object.assign(new Error("Internal error"), { status: 500 });
    prefs.get
      .mockReset()
      .mockReturnValueOnce(new Promise(() => {}))
      .mockRejectedValue(failed);
    prefs.patch.mockReset().mockRejectedValue(failed);
    renderMedia();
    await waitFor(() => expect(prefs.get).toHaveBeenCalledTimes(1));
    act(() => changeAnother.send?.({ editorPanel: "folded" }));
    await waitFor(() => expect(prefs.patch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(prefs.get).toHaveBeenCalledTimes(2));
  }

  it("opens the grid, and its files show", async () => {
    await neverRead();
    await itemsShown();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
    expect(document.querySelector("[data-media-view-pending]")).toBeNull();
  });

  it("opens the view the server last answered on this device for the person", async () => {
    keptOnDevice(PERSON, answer("list"));
    await neverRead();
    await itemsShown();

    expect(drawn.list).toBeGreaterThan(0);
    expect(drawn.grid).toBe(0);
  });
});

describe("while Media waits for the person's view", () => {
  beforeEach(() => {
    prefs.get.mockReturnValue(new Promise(() => {}));
  });

  it("draws the neutral outline where the device kept no view", async () => {
    renderMedia();

    await waitFor(() =>
      expect(document.querySelector("[data-media-view-pending]")).not.toBeNull()
    );
    expect(
      document.querySelector(
        '[data-media-view-pending] [data-media-outline="neutral"]'
      )
    ).not.toBeNull();
    expect(drawn.grid).toBe(0);
    expect(drawn.list).toBe(0);
    // The toolbar says no view either.
    for (const name of ["Grid view", "List view"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "false"
      );
    }
  });

  it("draws the outline of the view the device kept, and neither view itself", async () => {
    keptOnDevice(PERSON, answer("list"));
    renderMedia();

    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-media-view-pending] [data-media-outline="list"]'
        )
      ).not.toBeNull()
    );
    expect(drawn.grid).toBe(0);
    expect(drawn.list).toBe(0);
  });
});

describe("when the person's preferences can't be read", () => {
  beforeEach(() => {
    prefs.get.mockRejectedValue(new Error("unreachable"));
  });

  it("opens the grid where the device kept nothing for the person", async () => {
    // What a device alone kept before the server did is not read.
    window.localStorage.setItem(DEVICE_VIEW_KEY, "list");
    renderMedia();
    await itemsShown();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });

  it("opens the view the server last answered on this device for the person", async () => {
    keptOnDevice(PERSON, answer("list"));
    renderMedia();
    await itemsShown();

    expect(drawn.list).toBeGreaterThan(0);
    expect(drawn.grid).toBe(0);
  });

  it("does not open the view another person kept in this browser", async () => {
    keptOnDevice(OTHER, answer("list"));
    renderMedia();
    await itemsShown();

    expect(drawn.grid).toBeGreaterThan(0);
    expect(drawn.list).toBe(0);
  });
});

describe("choosing a view", () => {
  it("draws it at once and keeps it for the person on the server", async () => {
    renderMedia();
    await itemsShown();

    fireEvent.click(screen.getByRole("button", { name: "List view" }));

    // Drawn without waiting for the server, which never answers here.
    await waitFor(() => expect(drawn.list).toBeGreaterThan(0));
    await waitFor(() =>
      expect(prefs.patch).toHaveBeenCalledWith(MY_PREFERENCES_PATH, {
        mediaView: "list",
      })
    );
  });

  it("draws the later of two quick choices, whatever the first one's answer says", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    prefs.patch
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    renderMedia();
    await itemsShown();

    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await waitFor(() => expect(drawn.list).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: "Grid view" }));

    // The first change's answer is not the latest, so it is not drawn.
    await act(async () => first.resolve({ item: answer("list") }));
    await waitFor(() => expect(prefs.patch).toHaveBeenCalledTimes(2));
    await act(async () => second.resolve({ item: answer("grid") }));

    expect(prefs.patch.mock.calls.map(call => call[1])).toEqual([
      { mediaView: "list" },
      { mediaView: "grid" },
    ]);
    expect(screen.getByRole("button", { name: "Grid view" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    // The grid is what is on screen: its tiles, and no list row.
    expect(
      document.querySelector('div[role="button"][data-row-id]')
    ).not.toBeNull();
    expect(document.querySelector("tr[data-row-id]")).toBeNull();
  });

  it("leaves a choice the server refused drawn, and does not keep it on the device", async () => {
    keptOnDevice(PERSON, answer("grid"));
    prefs.patch.mockRejectedValue(new Error("refused"));
    renderMedia();
    await itemsShown();

    fireEvent.click(screen.getByRole("button", { name: "List view" }));
    await waitFor(() => expect(prefs.patch).toHaveBeenCalledTimes(1));
    await act(async () => {});

    expect(screen.getByRole("button", { name: "List view" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const kept = JSON.parse(
      window.localStorage.getItem(answeredKey(PERSON)) ?? "null"
    ) as MyPreferences | null;
    expect(kept?.mediaView).toBe("grid");
  });
});

describe("the view a device alone kept", () => {
  it("is forgotten once Media opens", async () => {
    window.localStorage.setItem(DEVICE_VIEW_KEY, "list");
    renderMedia();
    await itemsShown();

    expect(window.localStorage.getItem(DEVICE_VIEW_KEY)).toBeNull();
  });
});
