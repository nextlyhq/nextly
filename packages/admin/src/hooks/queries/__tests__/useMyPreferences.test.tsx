/**
 * The person's preferences, read from and written to `/me/preferences`.
 *
 * A change is drawn at once and sent behind it. The server's answer replaces
 * what is drawn only when it answers the latest change, so an answer arriving
 * out of order never draws a state the person has already moved past; a
 * refused or failed change stays drawn, is not retried, and throws nowhere.
 * A change made while the first read is on its way lets that read go; if
 * the server refuses it, the preferences are read once more and the change
 * drawn on them. The requests are asserted as they leave the page, through the mocked
 * `protectedApi`.
 *
 * The device keeps the server's last answer, for the frame drawn before the
 * next read answers: written only from an answer (a read no change overtook,
 * the latest change's answer, or the read after a refusal), never from a
 * drawn change. A change made before the read answered builds on that copy.
 * It is read here as stored, not through the hook's own lenient reader.
 */
import {
  isCancelledError,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  confirmLabels,
  deviceMemorySession,
  forgetPerson,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

import {
  applyPreferencesChange,
  DEFAULT_PREFERENCES,
  MY_PREFERENCES_KEY,
  MY_PREFERENCES_PATH,
  type MyPreferences,
  onAnswerDrawn,
  preferencesAnsweredOnDevice,
  preferencesFromStartup,
  useChangeMyPreferences,
  useDrawnPreferences,
  noteAnswerDrawn,
  useChangeAwaitingAnswer,
  useHasDrawnAnAnswer,
  useKeepLastListOf,
  useMyPreferences,
} from "../useMyPreferences";
import { lastListOfHref } from "../my-preferences-sending";
import { authSessionKey } from "../useAuthSession";
import {
  beginStartupRequest,
  resetStartupRequestForTests,
  startupResponseHeaders,
} from "@admin/lib/api/startup-request";

/** What the server answers the read with. */
const SERVER: MyPreferences = {
  contentFolds: ["singles"],
  contentLastList: null,
  editorPanel: "open",
  mediaView: "grid",
};

/** The person each test is signed in as, unless it says otherwise. */
const PERSON = "user-a";

/** The labels the server's answer gives, for the person named. */
function labelsFor(user: string) {
  return { user, schemaVersion: "1", permissionVersion: "p1" };
}

/** Where the device keeps the server's last answer for `person`. */
function answeredKey(person = PERSON): string {
  return `nextly:admin:preferences-answered:${person}`;
}

/** The answer the device keeps for `person`, as stored, or null when none is. */
function keptOnDevice(person = PERSON): unknown {
  return JSON.parse(localStorage.getItem(answeredKey(person)) ?? "null");
}

/** Keep `answer` on the device, as an earlier page's server answer would. */
function keepOnDevice(answer: MyPreferences, person = PERSON): void {
  localStorage.setItem(answeredKey(person), JSON.stringify(answer));
}

/** A promise settled by the test, for an answer still on its way. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** The read, the change and the drawn state, on one page's cache. */
async function renderPreferences() {
  const view = renderHook(
    () => ({
      preferences: useMyPreferences(),
      change: useChangeMyPreferences(),
      drawn: useDrawnPreferences(),
    }),
    { wrapper }
  );
  await waitFor(() =>
    expect(view.result.current.preferences.data).toEqual(SERVER)
  );
  return view;
}

/** Let every settled promise's handlers run. */
async function settle() {
  await act(async () => {
    await new Promise(done => setTimeout(done, 0));
  });
}

// What sends a change is loaded with the first change; loaded here once, so
// each test's change is sent within the tick its settle waits for, as on a
// page that has made a change before.
beforeAll(async () => {
  await import("../my-preferences-sending");
});

// A change is sent a tick after it is drawn: what a test changed last is sent
// within that test, not into the next one's mocks.
afterEach(async () => {
  await settle();
});

beforeEach(() => {
  vi.clearAllMocks();
  // Answers a test queued and never used are not left for the next one.
  api.get.mockReset();
  api.patch.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  resetDeviceMemoryForTests();
  // The page has confirmed who is signed in, as it has once the startup
  // request is answered: the device keeps the answer under their id.
  confirmLabels(labelsFor(PERSON));
  api.get.mockResolvedValue(SERVER);
});

describe("applyPreferencesChange", () => {
  it("lets a fold that no longer differs go, keeps one that now differs last, and keeps the others", () => {
    const current: MyPreferences = {
      contentFolds: ["collections", "singles", "group:shop"],
      contentLastList: null,
      editorPanel: "open",
      mediaView: "grid",
    };

    const next = applyPreferencesChange(current, {
      contentFolds: { singles: false, "group:blog": true },
    });

    // Fails against a merge that replaces the list with the change's keys,
    // or prepends what now differs: the untouched folds keep their order and
    // the new one is last.
    expect(next.contentFolds).toEqual([
      "collections",
      "group:shop",
      "group:blog",
    ]);
    expect(next.contentLastList).toBeNull();
    expect(next.editorPanel).toBe("open");
    // The current preferences are not changed in place.
    expect(current.contentFolds).toEqual([
      "collections",
      "singles",
      "group:shop",
    ]);
  });

  it("sets the values a change names and leaves the folds alone when it names none", () => {
    const next = applyPreferencesChange(
      { ...DEFAULT_PREFERENCES, contentFolds: ["singles"] },
      { contentLastList: "single:home", editorPanel: "folded" }
    );

    // Fails against a merge that resets the folds whenever the change has
    // no `contentFolds`.
    expect(next).toEqual({
      contentFolds: ["singles"],
      contentLastList: "single:home",
      editorPanel: "folded",
      mediaView: "grid",
    });
  });

  it("sets Media's view and leaves the other preferences as they are", () => {
    const current: MyPreferences = {
      contentFolds: ["singles"],
      contentLastList: "single:home",
      editorPanel: "folded",
      mediaView: "grid",
    };
    expect(applyPreferencesChange(current, { mediaView: "list" })).toEqual({
      ...current,
      mediaView: "list",
    });
    // A change naming other preferences leaves the view alone.
    expect(
      applyPreferencesChange(
        { ...current, mediaView: "list" },
        { editorPanel: "open" }
      ).mediaView
    ).toBe("list");
  });

  it("keeps a fold named like an inherited property when the change does not name it", () => {
    const next = applyPreferencesChange(
      { ...DEFAULT_PREFERENCES, contentFolds: ["constructor", "group:a"] },
      { contentFolds: { "group:b": true } }
    );

    // Fails against a lookup with `in`, which finds `constructor` on every
    // object's prototype and so drops a fold the change never named.
    expect(next.contentFolds).toEqual(["constructor", "group:a", "group:b"]);
  });
});

describe("the answer kept on the device", () => {
  it("reads Media's view the server answered", () => {
    keepOnDevice({ ...SERVER, mediaView: "list" });
    expect(preferencesAnsweredOnDevice()?.mediaView).toBe("list");
  });

  it.each([
    // Kept before Media's view was one of the preferences.
    [
      "no view",
      { contentFolds: [], contentLastList: null, editorPanel: "folded" },
    ],
    [
      "a value that is no view",
      { ...SERVER, editorPanel: "folded", mediaView: "tiles" },
    ],
  ])("reads %s as the grid, keeping the rest", (_label, kept) => {
    window.localStorage.setItem(answeredKey(), JSON.stringify(kept));
    expect(preferencesAnsweredOnDevice()).toMatchObject({
      editorPanel: "folded",
      mediaView: "grid",
    });
  });
});

describe("lastListOfHref", () => {
  // Fails against a match that is not anchored at the end: an entry's page
  // or its create page would be kept as the collection's list.
  it.each([
    ["/admin/collections/posts", "collection:posts"],
    ["/admin/singles/home", "single:home"],
    // A Single opened in its own view, as the panel's link opens a Homepage in
    // the Page Builder: still that Single, its query left out.
    ["/admin/singles/homepage/builder?field=layout", "single:homepage"],
    // The Schema Builder's page for a Single, and anything deeper than one
    // view, are not the Single as the panel opens it.
    ["/admin/builder/singles/homepage", null],
    ["/admin/singles/homepage/builder/extra", null],
    ["/admin/content/waiting", "view:waiting"],
    ["/admin/collections/posts?page=2&sort=title", "collection:posts"],
    ["/admin/collections/posts/create", null],
    ["/admin/collections/posts/123", null],
    ["/admin/media", null],
    ["https://elsewhere.example/x", null],
  ])("keeps %s as %s", (href, kept) => {
    expect(lastListOfHref(href)).toBe(kept);
  });
});

describe("a change", () => {
  it("is drawn at once, before the server answers, and sends exactly the change", async () => {
    const answer = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(answer.promise);
    const { result } = await renderPreferences();
    expect(api.get).toHaveBeenCalledWith("/me/preferences");

    const change = { contentFolds: { collections: true } };
    act(() => {
      result.current.change(change);
    });

    // Fails against a change drawn only from the server's answer: the answer
    // is still on its way here.
    const drawn = {
      ...SERVER,
      contentFolds: ["singles", "collections"],
    };
    expect(result.current.drawn()).toEqual(drawn);
    await waitFor(() => expect(result.current.preferences.data).toEqual(drawn));
    // Fails against a write that sends the whole drawn state rather than the
    // change, which would undo another device's folds on the server.
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.patch.mock.calls[0]).toStrictEqual(["/me/preferences", change]);
  });

  it("sends a change once the one before it is answered, and draws only the latest's answer", async () => {
    const first = deferred<{ item: MyPreferences }>();
    const second = deferred<{ item: MyPreferences }>();
    api.patch
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { result } = await renderPreferences();

    act(() => {
      result.current.change({ editorPanel: "folded" });
      result.current.change({ editorPanel: "open" });
    });
    await settle();
    // Fails against sending both at once: the second would reach the server
    // while the first is on its way, and could be kept before it.
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.patch).toHaveBeenLastCalledWith(MY_PREFERENCES_PATH, {
      editorPanel: "folded",
    });

    // The first answer is told apart by a last list this page never drew.
    await act(async () => {
      first.resolve({
        item: { ...SERVER, editorPanel: "folded", contentLastList: "view:x" },
      });
      await first.promise;
    });
    await settle();
    expect(api.patch).toHaveBeenCalledTimes(2);
    expect(api.patch).toHaveBeenLastCalledWith(MY_PREFERENCES_PATH, {
      editorPanel: "open",
    });
    // Not the latest change's answer, so not drawn: the person's last choice
    // stays drawn while its own answer is on its way.
    expect(result.current.drawn()?.contentLastList).toBe(
      SERVER.contentLastList
    );
    expect(result.current.drawn()?.editorPanel).toBe("open");

    const secondAnswer: MyPreferences = {
      ...SERVER,
      contentLastList: "collection:posts",
      editorPanel: "open",
    };
    await act(async () => {
      second.resolve({ item: secondAnswer });
      await second.promise;
    });
    await settle();
    expect(result.current.drawn()).toEqual(secondAnswer);
  });

  it("sends the next change after one the server refused", async () => {
    api.patch
      .mockRejectedValueOnce(new Error("refused"))
      .mockResolvedValueOnce({ item: { ...SERVER, editorPanel: "folded" } });
    const { result } = await renderPreferences();
    act(() => {
      result.current.change({ contentFolds: { "group:x": true } });
      result.current.change({ editorPanel: "folded" });
    });
    await settle();
    // Fails against a queue that stops at a refusal.
    expect(api.patch).toHaveBeenCalledTimes(2);
    expect(result.current.drawn()?.editorPanel).toBe("folded");
  });

  it("sends no waiting change after the person signed out", async () => {
    const first = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(first.promise);
    const { result } = await renderPreferences();
    act(() => {
      result.current.change({ editorPanel: "folded" });
      result.current.change({ editorPanel: "open" });
    });
    await settle();
    expect(api.patch).toHaveBeenCalledTimes(1);
    forgetPerson();

    await act(async () => {
      first.resolve({ item: { ...SERVER, editorPanel: "folded" } });
      await first.promise;
    });
    await settle();
    // Fails against sending a waiting change whenever its turn comes: it
    // would go with the cookies of whoever signed in next, and change theirs.
    expect(api.patch).toHaveBeenCalledTimes(1);
  });

  it("reads once more when the latest change fails before any answer of the server's is drawn", async () => {
    const firstRead = deferred<MyPreferences>();
    const firstChange = deferred<{ item: MyPreferences }>();
    const fresh: MyPreferences = {
      contentFolds: ["group:kept-elsewhere"],
      contentLastList: "collection:posts",
      editorPanel: "open",
      mediaView: "grid",
    };
    api.get.mockReturnValueOnce(firstRead.promise).mockResolvedValueOnce(fresh);
    api.patch
      .mockReturnValueOnce(firstChange.promise)
      .mockRejectedValueOnce(new Error("refused"));
    const { result } = renderHook(
      () => ({
        preferences: useMyPreferences(),
        change: useChangeMyPreferences(),
        drawn: useDrawnPreferences(),
      }),
      { wrapper }
    );
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.change({ editorPanel: "folded" });
      result.current.change({ contentLastList: "single:home" });
    });
    // The first change is answered, but it is no longer the latest, so its
    // answer is not drawn; the latest is then refused.
    await act(async () => {
      firstChange.resolve({ item: { ...fresh, editorPanel: "folded" } });
      await firstChange.promise;
    });
    await settle();
    await settle();
    // Fails against judging "answered" by the cache holding anything: the
    // first change put its own drawing there, so no second read was sent,
    // and the folds kept elsewhere stayed at their defaults for the page.
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(result.current.drawn()).toEqual({
      ...fresh,
      contentLastList: "single:home",
    });
  });

  it("drops an answer that arrives after the person signed out", async () => {
    const answer = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(answer.promise);
    const { result } = await renderPreferences();
    await waitFor(() => expect(keptOnDevice()).toEqual(SERVER));
    act(() => {
      result.current.change({ editorPanel: "folded" });
    });
    // Sent before the sign-out, so it is its answer that arrives after.
    await settle();
    expect(api.patch).toHaveBeenCalledTimes(1);
    forgetPerson();

    await act(async () => {
      answer.resolve({
        item: { ...SERVER, editorPanel: "folded", contentLastList: "view:x" },
      });
      await answer.promise;
    });
    await settle();
    // Fails against keeping every answer of the latest change: the person who
    // left would be drawn and kept on the device for whoever signs in next.
    // The sign-out took what was drawn for them; the answer draws nothing.
    expect(keptOnDevice()).toBeNull();
    expect(result.current.drawn()).toBeUndefined();
  });

  it("stays drawn when the server refuses it, throws nowhere, and is not sent again", async () => {
    api.patch.mockRejectedValueOnce(new Error("refused"));
    const { result } = await renderPreferences();

    act(() => {
      expect(() =>
        result.current.change({ contentFolds: { collections: true } })
      ).not.toThrow();
    });
    await settle();
    await settle();

    // Fails against rolling the change back on a refusal.
    const drawn = {
      ...SERVER,
      contentFolds: ["singles", "collections"],
    };
    expect(result.current.drawn()).toEqual(drawn);
    expect(result.current.preferences.data).toEqual(drawn);
    // Fails against keeping the drawn change on the device: the server never
    // kept it, so the device keeps the read's answer.
    expect(keptOnDevice()).toEqual(SERVER);
    // Fails against retrying from the refusal. A refusal left uncaught fails
    // the run as an unhandled rejection.
    expect(api.patch).toHaveBeenCalledTimes(1);
  });

  it("reads nothing more when the server refuses it after the read answered", async () => {
    api.patch.mockRejectedValueOnce(new Error("refused"));
    const { result } = await renderPreferences();

    act(() => {
      result.current.change({ contentFolds: { collections: true } });
    });
    await settle();
    await settle();

    // Fails against reading the preferences again after every refusal: the
    // read answered before this change, so the drawn state is the server's
    // apart from the refused fold.
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(result.current.drawn()).toEqual({
      ...SERVER,
      contentFolds: ["singles", "collections"],
    });
  });

  // Fails against keeping the device copy from an effect over the drawn
  // preferences, or from anything but the change's own answer: an answer
  // equal to what is drawn leaves the query's data as it was (structural
  // sharing keeps the drawn object), so such an effect never runs again and
  // the device would keep the read's answer, without the change.
  it("keeps on the device the latest change's answer, even one equal to what is drawn", async () => {
    const answer = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(answer.promise);
    const { result } = await renderPreferences();
    await waitFor(() => expect(keptOnDevice()).toEqual(SERVER));

    act(() => {
      result.current.change({ contentFolds: { collections: true } });
    });
    await settle();
    const drawn: MyPreferences = {
      ...SERVER,
      contentFolds: ["singles", "collections"],
    };
    expect(result.current.drawn()).toEqual(drawn);
    // Control: the drawn change alone is not kept, so the copy below is the
    // answer's.
    expect(keptOnDevice()).toEqual(SERVER);

    await act(async () => {
      answer.resolve({
        item: { ...drawn, contentFolds: [...drawn.contentFolds] },
      });
      await answer.promise;
    });
    await settle();
    expect(result.current.drawn()).toEqual(drawn);
    expect(keptOnDevice()).toEqual(drawn);
  });

  // Fails against keeping every change's answer on the device as it arrives,
  // even where only the latest one's is drawn: an older answer arriving after
  // a newer change was sent knows nothing of that change.
  it("keeps on the device no answer to a change older than the latest sent", async () => {
    const first = deferred<{ item: MyPreferences }>();
    const second = deferred<{ item: MyPreferences }>();
    api.patch
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { result } = await renderPreferences();
    await waitFor(() => expect(keptOnDevice()).toEqual(SERVER));

    act(() => {
      result.current.change({ contentFolds: { collections: true } });
      result.current.change({ editorPanel: "folded" });
    });

    await act(async () => {
      first.resolve({
        item: { ...SERVER, contentFolds: ["singles", "collections"] },
      });
      await first.promise;
    });
    await settle();
    expect(keptOnDevice()).toEqual(SERVER);

    // Control: the latest change's answer is kept, so the absence above is
    // the older answer's, not a device copy that is never written again.
    const secondAnswer: MyPreferences = {
      contentFolds: ["singles", "collections"],
      contentLastList: null,
      editorPanel: "folded",
      mediaView: "grid",
    };
    await act(async () => {
      second.resolve({ item: secondAnswer });
      await second.promise;
    });
    await settle();
    expect(keptOnDevice()).toEqual(secondAnswer);
  });
});

describe("another person confirmed with no sign-out between", () => {
  /** The first person's answer, kept: no preference at its default. */
  const FIRST: MyPreferences = {
    contentFolds: ["group:shop"],
    contentLastList: "collection:posts",
    editorPanel: "folded",
    mediaView: "list",
  };

  it("draws the next person's first change on the defaults, not the last person's copy", async () => {
    confirmLabels(labelsFor("user-a"));
    keepOnDevice(FIRST);
    // Control: the first person's copy is what the frame would draw.
    expect(preferencesAnsweredOnDevice()).toEqual(FIRST);

    confirmLabels(labelsFor("user-b"));
    // Fails against a copy kept under no one's id: it would be drawn for the
    // next person.
    expect(preferencesAnsweredOnDevice()).toBeUndefined();
    // The last person's own copy stays theirs, for their next sign-in here.
    expect(keptOnDevice("user-a")).toEqual(FIRST);

    api.get.mockReturnValueOnce(new Promise(() => {}));
    api.patch.mockReturnValueOnce(new Promise(() => {}));
    const { result } = renderHook(
      () => ({
        preferences: useMyPreferences(),
        change: useChangeMyPreferences(),
        drawn: useDrawnPreferences(),
      }),
      { wrapper }
    );
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.change({ contentFolds: { collections: true } });
    });
    expect(result.current.drawn()).toEqual({
      ...DEFAULT_PREFERENCES,
      contentFolds: ["collections"],
    });
  });

  it("sends no change of the last person's still waiting its turn", async () => {
    confirmLabels(labelsFor("user-a"));
    const first = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(first.promise);
    const { result } = await renderPreferences();
    act(() => {
      result.current.change({ editorPanel: "folded" });
      result.current.change({ editorPanel: "open" });
    });
    await settle();
    expect(api.patch).toHaveBeenCalledTimes(1);

    // The next person's own read, which a screen still drawing sends at once.
    const theirs: MyPreferences = { ...SERVER, contentFolds: ["users"] };
    api.get.mockResolvedValue(theirs);
    confirmLabels(labelsFor("user-b"));
    await act(async () => {
      first.resolve({ item: { ...SERVER, editorPanel: "folded" } });
      await first.promise;
    });
    await settle();
    // Fails against a confirm that leaves the session as it was: the waiting
    // change would go with the next person's cookies, and change theirs.
    expect(api.patch).toHaveBeenCalledTimes(1);
    // The answer asked for the last person is kept for neither: the next
    // person keeps only their own read's.
    expect(keptOnDevice("user-a")).toEqual(SERVER);
    expect(keptOnDevice("user-b")).toEqual(theirs);
  });

  it("keeps no list the last person clicked while what sends it was loading", async () => {
    const view = renderHook(
      () => ({
        preferences: useMyPreferences(),
        keepLastListOf: useKeepLastListOf(),
      }),
      { wrapper }
    );
    await waitFor(() =>
      expect(view.result.current.preferences.data).toEqual(SERVER)
    );
    api.patch.mockResolvedValue({
      item: { ...SERVER, contentLastList: "collection:posts" },
    });

    act(() => {
      view.result.current.keepLastListOf("/admin/collections/posts");
      // Before what sends it has answered the click, the person signs out
      // and the next one signs in.
      forgetPerson();
      confirmLabels(labelsFor("user-b"));
    });
    await settle();
    // Fails against a click whose session is read only once the sending code
    // has loaded: the list would be sent with the next person's cookies.
    expect(api.patch).not.toHaveBeenCalled();

    // Control: the next person's own click is kept.
    act(() => {
      view.result.current.keepLastListOf("/admin/collections/posts");
    });
    await settle();
    expect(api.patch).toHaveBeenCalledWith(MY_PREFERENCES_PATH, {
      contentLastList: "collection:posts",
    });
  });
});

describe("whether the page has drawn an answer, read by a component", () => {
  it("draws the component again once one is drawn, whatever the query reports", () => {
    const view = renderHook(
      () => ({ answered: useHasDrawnAnAnswer(), client: useQueryClient() }),
      { wrapper }
    );
    expect(view.result.current.answered).toBe(false);

    // Drawn with no change to the query at all: an answer the same as the
    // change already on screen keeps the query's data, so a component told
    // only by the query would not be drawn again. Fails against reading the
    // flag during render alone.
    act(() => {
      noteAnswerDrawn(view.result.current.client, deviceMemorySession());
    });
    expect(view.result.current.answered).toBe(true);
  });
});

describe("a change made while the first read is on its way", () => {
  /** The read, the change and the drawn state, the read not yet answered. */
  async function renderBeforeRead() {
    const view = renderHook(
      () => ({
        preferences: useMyPreferences(),
        change: useChangeMyPreferences(),
        drawn: useDrawnPreferences(),
      }),
      { wrapper }
    );
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    return view;
  }

  it("is awaited until its answer, or the read after its refusal, settles", async () => {
    // Before any answer of the server's is drawn, what the page draws is
    // the device's copy with the change on it. Content waits for the answer
    // rather than deciding on that copy; the page says when one is coming.
    api.get.mockReturnValueOnce(new Promise(() => {}));
    const answered = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(answered.promise);
    const view = renderHook(
      () => ({
        preferences: useMyPreferences(),
        change: useChangeMyPreferences(),
        awaiting: useChangeAwaitingAnswer(),
      }),
      { wrapper }
    );
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    expect(view.result.current.awaiting).toBe(false);

    act(() => {
      view.result.current.change({ contentLastList: "collection:posts" });
    });
    expect(view.result.current.awaiting).toBe(true);

    await act(async () => {
      answered.resolve({
        item: { ...SERVER, contentLastList: "collection:posts" },
      });
      await answered.promise;
    });
    await settle();
    // Fails against never saying the change is answered: Content would
    // wait for good.
    expect(view.result.current.awaiting).toBe(false);

    // The control: once an answer is drawn, a further change is not awaited,
    // since what the page draws is already the server's.
    api.patch.mockReturnValueOnce(new Promise(() => {}));
    act(() => {
      view.result.current.change({ editorPanel: "folded" });
    });
    expect(view.result.current.awaiting).toBe(false);
  });

  it("is awaited through the read after its refusal, and no longer once that read fails too", async () => {
    api.get.mockReturnValueOnce(new Promise(() => {}));
    const fresh = deferred<MyPreferences>();
    api.get.mockReturnValueOnce(fresh.promise);
    api.patch.mockRejectedValueOnce(new Error("refused"));
    const view = renderHook(
      () => ({
        preferences: useMyPreferences(),
        change: useChangeMyPreferences(),
        awaiting: useChangeAwaitingAnswer(),
      }),
      { wrapper }
    );
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));

    act(() => {
      view.result.current.change({ contentLastList: "collection:posts" });
    });
    await settle();
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    // Refused, with the read that brings the person's preferences still on
    // its way: still awaited. Fails against ending the wait at the refusal.
    expect(view.result.current.awaiting).toBe(true);

    await act(async () => {
      fresh.reject(new Error("offline"));
      await fresh.promise.catch(() => undefined);
    });
    await settle();
    // Both failed: nothing is on its way, and Content opens its fallback.
    expect(view.result.current.awaiting).toBe(false);
  });

  it("is not awaited once the session it was made in ends, by them or by whoever signs in next", async () => {
    // The change's answer never comes: a session ending with it on its way
    // must not leave the next person's Content waiting on it for good.
    api.get.mockReturnValue(new Promise(() => {}));
    api.patch.mockReturnValue(new Promise(() => {}));
    const view = renderHook(
      () => ({
        change: useChangeMyPreferences(),
        awaiting: useChangeAwaitingAnswer(),
        preferences: useMyPreferences(),
      }),
      { wrapper }
    );
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    act(() => {
      view.result.current.change({ contentLastList: "collection:posts" });
    });
    expect(view.result.current.awaiting).toBe(true);

    // Signed out, the change still on its way. Fails against counting the
    // change for the page rather than for the session it was made in.
    act(() => {
      forgetPerson();
    });
    expect(view.result.current.awaiting).toBe(false);
    act(() => {
      confirmLabels(labelsFor("user-b"));
    });
    expect(view.result.current.awaiting).toBe(false);

    // The control: a change the next person makes is awaited for them.
    act(() => {
      view.result.current.change({ editorPanel: "folded" });
    });
    expect(view.result.current.awaiting).toBe(true);
  });

  it("settles the preferences in error when neither its answer nor a read since came, until a later answer", async () => {
    api.get
      .mockReturnValueOnce(new Promise(() => {}))
      .mockRejectedValueOnce(new Error("500"));
    api.patch
      .mockRejectedValueOnce(new Error("500"))
      .mockResolvedValueOnce({ item: { ...SERVER, editorPanel: "open" } });
    const { result } = await renderBeforeRead();

    act(() => {
      result.current.change({ editorPanel: "folded" });
    });
    // The change refused, the read after it refused: never read. Not the
    // let-go read's own cancellation, which says nothing of a failure.
    await waitFor(() => {
      expect(result.current.preferences.isError).toBe(true);
      expect(isCancelledError(result.current.preferences.error)).toBe(false);
    });
    // What was drawn is still drawn: only the answer's absence is said.
    expect(result.current.drawn()).toEqual({
      ...DEFAULT_PREFERENCES,
      editorPanel: "folded",
    });
    expect(result.current.preferences.fetchStatus).toBe("idle");

    // A later change, whose answer comes, settles it again.
    act(() => {
      result.current.change({ editorPanel: "open" });
    });
    await waitFor(() => expect(result.current.preferences.isError).toBe(false));
    expect(result.current.drawn()).toEqual({ ...SERVER, editorPanel: "open" });
  });

  it("sends the next person's first change at once, behind no request of the last person's", async () => {
    api.get.mockReturnValue(new Promise(() => {}));
    // The last person's change is never answered.
    api.patch.mockReturnValueOnce(new Promise(() => {}));
    const answered = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(answered.promise);
    const view = renderHook(
      () => ({
        change: useChangeMyPreferences(),
        awaiting: useChangeAwaitingAnswer(),
        preferences: useMyPreferences(),
      }),
      { wrapper }
    );
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    act(() => {
      view.result.current.change({ contentLastList: "collection:posts" });
    });
    await settle();
    expect(api.patch).toHaveBeenCalledTimes(1);

    act(() => {
      forgetPerson();
    });
    act(() => {
      confirmLabels(labelsFor("user-b"));
    });
    act(() => {
      view.result.current.change({ editorPanel: "folded" });
    });
    await settle();
    // Fails against one queue for the page: the next person's change would
    // wait behind the request that never comes back, and Content with it.
    expect(api.patch).toHaveBeenCalledTimes(2);
    expect(api.patch).toHaveBeenLastCalledWith(MY_PREFERENCES_PATH, {
      editorPanel: "folded",
    });

    await act(async () => {
      answered.resolve({ item: { ...SERVER, editorPanel: "folded" } });
      await answered.promise;
    });
    await settle();
    // Answered: nothing of theirs is on its way, and Content settles.
    expect(view.result.current.awaiting).toBe(false);
  });

  it("keeps the same person's changes in order across a sign-out and back in", async () => {
    api.get.mockReturnValue(new Promise(() => {}));
    const first = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(first.promise);
    api.patch.mockReturnValueOnce(new Promise(() => {}));
    const view = renderHook(
      () => ({
        change: useChangeMyPreferences(),
        preferences: useMyPreferences(),
      }),
      { wrapper }
    );
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    act(() => {
      view.result.current.change({ contentLastList: "collection:posts" });
    });
    await settle();
    expect(api.patch).toHaveBeenCalledTimes(1);

    // Out, and back in as the same person, with the first still on its way.
    act(() => {
      forgetPerson();
    });
    act(() => {
      confirmLabels(labelsFor(PERSON));
    });
    act(() => {
      view.result.current.change({ contentLastList: "collection:pages" });
    });
    await settle();
    // Fails against a queue per session: the second would be sent at once,
    // and the first, landing after it, would keep the older choice.
    expect(api.patch).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve({
        item: { ...SERVER, contentLastList: "collection:posts" },
      });
      await first.promise;
    });
    await settle();
    expect(api.patch).toHaveBeenCalledTimes(2);
    expect(api.patch).toHaveBeenLastCalledWith(MY_PREFERENCES_PATH, {
      contentLastList: "collection:pages",
    });
  });

  it("is not drawn away when that read answers after it", async () => {
    const device: MyPreferences = {
      ...DEFAULT_PREFERENCES,
      contentFolds: ["group:shop"],
    };
    keepOnDevice(device);
    const read = deferred<MyPreferences>();
    api.get.mockReturnValueOnce(read.promise);
    api.patch.mockReturnValueOnce(new Promise(() => {}));
    const { result } = await renderBeforeRead();

    act(() => {
      result.current.change({ contentFolds: { collections: true } });
    });
    // Built on the server's last answer the device kept.
    const drawn: MyPreferences = {
      ...DEFAULT_PREFERENCES,
      contentFolds: ["group:shop", "collections"],
    };
    expect(result.current.drawn()).toEqual(drawn);

    await act(async () => {
      read.resolve(SERVER);
      await read.promise;
    });
    await settle();

    // Fails against leaving the read in flight: its answer, which knows
    // nothing of the change, would land last and unfold `collections`.
    expect(result.current.drawn()).toEqual(drawn);
    expect(result.current.preferences.data).toEqual(drawn);
    expect(api.get).toHaveBeenCalledTimes(1);
    // Fails against keeping every read's answer on the device: this one was
    // overtaken by the change, whose own answer (never come here) is newer.
    expect(keptOnDevice()).toEqual(device);
  });

  it("is drawn on a fresh read when the server refuses it, read once more only", async () => {
    const read = deferred<MyPreferences>();
    // The server's own state differs from the defaults in every preference,
    // so a change drawn on the fresh read is told apart from one drawn on
    // what the page drew before.
    const fresh: MyPreferences = {
      contentFolds: ["singles"],
      contentLastList: "collection:posts",
      editorPanel: "folded",
      mediaView: "grid",
    };
    keepOnDevice({ ...DEFAULT_PREFERENCES, contentFolds: ["group:shop"] });
    api.get.mockReturnValueOnce(read.promise).mockResolvedValueOnce(fresh);
    api.patch.mockRejectedValueOnce(new Error("refused"));
    const { result } = await renderBeforeRead();

    act(() => {
      result.current.change({ contentFolds: { collections: true } });
    });
    await settle();
    await settle();

    // Fails against leaving the refused change drawn on the defaults: the
    // read let go for it never answers, so the other preferences would stay
    // the page's guesses for the whole page.
    const drawn: MyPreferences = {
      ...fresh,
      contentFolds: ["singles", "collections"],
    };
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(result.current.drawn()).toEqual(drawn);
    // The fresh read is the server's answer and is kept; the refused change
    // drawn on it is not.
    expect(keptOnDevice()).toEqual(fresh);

    // The read let go for the change answers last, and is still not drawn.
    await act(async () => {
      read.resolve(SERVER);
      await read.promise;
    });
    await settle();
    expect(result.current.drawn()).toEqual(drawn);
    // Fails against retrying the read or the change.
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(keptOnDevice()).toEqual(fresh);
  });

  // Fails against building the change on the device's folds alone, the rest
  // at their defaults: the last list would be drawn on the defaults, and the
  // editors' panel drawn open where the person had folded it.
  it("keeps the device copy's other preferences drawn", async () => {
    const device: MyPreferences = {
      contentFolds: ["group:shop"],
      contentLastList: "collection:posts",
      editorPanel: "folded",
      mediaView: "list",
    };
    keepOnDevice(device);
    api.get.mockReturnValueOnce(new Promise(() => {}));
    api.patch.mockReturnValueOnce(new Promise(() => {}));
    const { result } = await renderBeforeRead();

    act(() => {
      result.current.change({ contentLastList: "single:home" });
    });

    expect(result.current.drawn()).toEqual({
      ...device,
      contentLastList: "single:home",
    });
    await settle();
    expect(api.patch.mock.calls).toStrictEqual([
      ["/me/preferences", { contentLastList: "single:home" }],
    ]);
    // The drawn change is not kept; the device keeps the server's answer.
    expect(keptOnDevice()).toEqual(device);
  });
});

describe("the preferences the startup request answered", () => {
  const startupFetch = vi.fn();

  /**
   * A startup request whose session names `email`, carrying `preferences`, or
   * no preferences part for `null`.
   */
  async function startupAnswered(
    email: string,
    preferences: unknown = { ...SERVER, mediaView: "list" }
  ) {
    startupFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          parts: [
            {
              path: "/auth/session",
              status: 200,
              body: { data: { user: { id: "u1", email } } },
            },
            ...(preferences === null
              ? []
              : [
                  { path: MY_PREFERENCES_PATH, status: 200, body: preferences },
                ]),
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    beginStartupRequest("http://localhost/admin/api", [
      "/auth/session",
      MY_PREFERENCES_PATH,
    ]);
    await startupResponseHeaders();
  }

  /** A page whose confirmed session is `email`'s, or signed out. */
  function pageConfirmedAs(email: string | null) {
    const queryClient = new QueryClient();
    queryClient.setQueryData(authSessionKey, {
      isSetup: true,
      isAuthenticated: email !== null,
      hasRole: email !== null,
      email,
    });
    return queryClient;
  }

  beforeEach(() => {
    resetStartupRequestForTests();
    startupFetch.mockReset();
    vi.stubGlobal("fetch", startupFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetStartupRequestForTests();
  });

  it("are read for the person the page confirmed, without a request of their own", async () => {
    await startupAnswered("a@example.com");

    expect(preferencesFromStartup(pageConfirmedAs("a@example.com"))).toEqual({
      ...SERVER,
      mediaView: "list",
    });
    // The startup request alone; the read sent nothing.
    expect(startupFetch).toHaveBeenCalledTimes(1);
    expect(api.get).not.toHaveBeenCalled();
  });

  it("are never read for another person the page confirmed since", async () => {
    await startupAnswered("a@example.com");

    expect(
      preferencesFromStartup(pageConfirmedAs("b@example.com"))
    ).toBeUndefined();
  });

  it("are not read once the page is signed out", async () => {
    await startupAnswered("a@example.com");

    expect(preferencesFromStartup(pageConfirmedAs(null))).toBeUndefined();
  });

  it("are none where the startup request did not carry them", async () => {
    await startupAnswered("a@example.com", null);

    expect(
      preferencesFromStartup(pageConfirmedAs("a@example.com"))
    ).toBeUndefined();
  });
});

describe("the person's session ending or passing to someone else", () => {
  it("takes the preferences read with it, and reads nothing while signed out", async () => {
    const { result } = await renderPreferences();
    expect(result.current.drawn()).toEqual(SERVER);

    act(() => {
      forgetPerson();
    });

    expect(result.current.drawn()).toBeUndefined();
    await settle();
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it("leaves nothing of a read still on its way as the session ends", async () => {
    const read = deferred<MyPreferences>();
    api.get.mockReturnValueOnce(read.promise);
    const { result } = renderHook(
      () => ({ preferences: useMyPreferences(), drawn: useDrawnPreferences() }),
      { wrapper }
    );
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));

    act(() => {
      forgetPerson();
    });
    await act(async () => {
      read.resolve(SERVER);
      await read.promise;
    });
    await settle();

    expect(result.current.drawn()).toBeUndefined();
    expect(keptOnDevice()).toBeNull();
  });

  it("reads the next person's at once where a screen still draws them", async () => {
    const { result } = await renderPreferences();
    const theirs: MyPreferences = { ...SERVER, contentFolds: ["users"] };
    api.get.mockResolvedValue(theirs);

    act(() => {
      confirmLabels(labelsFor("user-b"));
    });

    expect(result.current.drawn()).not.toEqual(SERVER);
    await waitFor(() => expect(result.current.drawn()).toEqual(theirs));
    expect(api.get).toHaveBeenCalledTimes(2);
  });
});

describe("an answer of the server's read", () => {
  it("is stored before whoever waits for the server's word is told", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const read = deferred<MyPreferences>();
    api.get.mockReturnValueOnce(read.promise);
    renderHook(() => useMyPreferences(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    // Drawn ahead of the answer, as a change made before it would be.
    client.setQueryData(MY_PREFERENCES_KEY, {
      ...DEFAULT_PREFERENCES,
      mediaView: "list",
    });
    const seen: unknown[] = [];
    const stop = onAnswerDrawn(() => {
      seen.push(client.getQueryData(MY_PREFERENCES_KEY));
    });

    await act(async () => {
      read.resolve(SERVER);
      await read.promise;
    });
    stop();

    expect(seen).toEqual([SERVER]);
  });
});
