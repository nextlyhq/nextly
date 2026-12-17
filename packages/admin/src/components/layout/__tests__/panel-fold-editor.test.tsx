// @vitest-environment jsdom
/**
 * An entry or Single editor's panel is the person's choice, kept with their
 * preferences on the server rather than on the device: open until they fold
 * it, folded from the editor's first render where they left it so, and open
 * whenever their preferences are not known. The bar's toggle sends the change
 * and the panel follows it at once. Where a collection's plugin declares its
 * screens folded, the plugin's fold holds and the editor declares nothing; a
 * plugin page's own fold stays on the device and sends nothing.
 *
 * Until the read answers, the panel is drawn as the server last answered on
 * this device. The frame's outline of an editor sends no read of its own.
 *
 * Folding is read where the shell reads it: whether chrome suppression has
 * released the `subSidebar` layer, and what `usePanelFold` offers the bar.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MY_PREFERENCES_PATH,
  type MyPreferences,
  useMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import {
  confirmLabels,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";
import type { PluginMetadata } from "@admin/types/branding";

import {
  ChromeSuppressionProvider,
  useSuppressedChrome,
} from "../ChromeSuppression";
import {
  PanelFoldProvider,
  useCollectionFoldedPanel,
  useEditorFoldablePanel,
  useEditorFoldablePanelWhere,
  useFoldedPanel,
  usePanelFold,
} from "../PanelFold";

/** The preferences read and the change sent, as the server answers them. */
const api = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  patch: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
}));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: api }));

/** The plugins the admin metadata answered with, or none while it has not. */
const metadata = vi.hoisted(() => ({
  answered: undefined as PluginMetadata[] | undefined,
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () =>
    metadata.answered !== undefined ? { plugins: metadata.answered } : {},
  useBrandingStatus: () => ({ isPending: metadata.answered === undefined }),
}));

/** The device storage key a page's fold is kept under. */
const deviceKey = (key: string) => `nextly:panel-open:${key}`;

/** The person each test is signed in as. */
const PERSON = "user-a";

/** Keep the server's answer on the device, as an earlier page would have. */
function keepOnDevice(answer: MyPreferences): void {
  window.localStorage.setItem(
    `nextly:admin:preferences-answered:${PERSON}`,
    JSON.stringify(answer)
  );
}

function preferences(editorPanel: "open" | "folded"): MyPreferences {
  return {
    contentFolds: [],
    contentLastList: null,
    editorPanel,
    mediaView: "grid",
  };
}

/** A promise settled by the test, for an answer still on its way. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Let every settled promise's handlers and the render's effects run. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(done => setTimeout(done, 0));
  });
}

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/**
 * A page client whose preferences read has settled with `answer`, as the
 * startup request has them before any editor draws.
 */
async function settled(answer: MyPreferences | Error): Promise<QueryClient> {
  api.get.mockImplementation(async path => {
    if (path !== MY_PREFERENCES_PATH) throw new Error(`unexpected ${path}`);
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const client = newClient();
  const { result, unmount } = renderHook(() => useMyPreferences(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.isPending).toBe(false));
  unmount();
  return client;
}

/** Reads what the shell would: whether the panel is released, and the fold. */
function Probe(): React.JSX.Element {
  const released = useSuppressedChrome().has("subSidebar");
  const { declared, open, toggle } = usePanelFold();
  return (
    <div>
      <span data-testid="released">{String(released)}</span>
      <span data-testid="declared">{declared ?? "none"}</span>
      <button type="button" onClick={toggle} aria-pressed={open}>
        toggle
      </button>
    </div>
  );
}

function Shell({
  client,
  children,
}: {
  client: QueryClient;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <QueryClientProvider client={client}>
      <ChromeSuppressionProvider>
        <PanelFoldProvider>
          <Probe />
          {children}
        </PanelFoldProvider>
      </ChromeSuppressionProvider>
    </QueryClientProvider>
  );
}

/** A Single editor, which names no collection. */
function SingleEditor(): React.JSX.Element {
  useEditorFoldablePanel();
  return <p>single editor</p>;
}

/** An entry editor, calling both folds as the entry page does. */
function EntryEditor({ slug }: { slug: string }): React.JSX.Element {
  useCollectionFoldedPanel(slug);
  useEditorFoldablePanel(slug);
  return <p>entry editor</p>;
}

/** The frame's outline of an editor, drawn before the session is known. */
function EditorOutline(): React.JSX.Element {
  useEditorFoldablePanelWhere(true);
  return <p>outline</p>;
}

/** A plugin page that asks for its panel to start folded. */
function FoldingPage({ id }: { id: string }): React.JSX.Element {
  useFoldedPanel(id);
  return <p>builder</p>;
}

const released = () => screen.getByTestId("released").textContent;
const declared = () => screen.getByTestId("declared").textContent;
const toggleButton = () => screen.getByRole("button", { name: "toggle" });

beforeEach(() => {
  window.localStorage.clear();
  resetDeviceMemoryForTests();
  // Confirmed as signed in, as the page is once the startup request answers.
  confirmLabels({ user: PERSON, schemaVersion: "1", permissionVersion: "p1" });
  metadata.answered = undefined;
  api.get.mockReset();
  api.patch.mockReset();
  // A change is drawn before its answer: the answer never comes here unless
  // a test answers it, so what is drawn can only be the change itself. The
  // next change is sent only once one is answered.
  api.patch.mockReturnValue(new Promise(() => {}));
});
afterEach(cleanup);

describe("an editor's panel, as the person left it", () => {
  // Fails against an editor that ignored the preferences (or kept its fold on
  // the device, where a never-chosen panel starts open): it would draw open.
  it("draws folded from its first render where the person folded it", async () => {
    const client = await settled(preferences("folded"));
    render(
      <Shell client={client}>
        <SingleEditor />
      </Shell>
    );

    expect(released()).toBe("true");
    expect(declared()).toBe("editor");
    expect(toggleButton()).toHaveAttribute("aria-pressed", "false");
  });

  // Fails against an editor declared through `useFoldedPanel("editor")`,
  // which starts folded on a device that never chose.
  it("draws open where the person left it open", async () => {
    const client = await settled(preferences("open"));
    render(
      <Shell client={client}>
        <SingleEditor />
      </Shell>
    );

    expect(released()).toBe("false");
    expect(declared()).toBe("editor");
    expect(toggleButton()).toHaveAttribute("aria-pressed", "true");
  });

  // Fails against `editorPanel === "open"` as the test for open, which folds
  // the panel whenever the preferences are not known.
  it("draws open when the preferences read failed", async () => {
    const client = await settled(new Error("offline"));
    render(
      <Shell client={client}>
        <EntryEditor slug="posts" />
      </Shell>
    );

    expect(released()).toBe("false");
    expect(declared()).toBe("editor");
  });

  // The same mistake while the read is still on its way.
  it("draws open while the preferences read has not answered", () => {
    api.get.mockReturnValue(new Promise(() => {}));
    render(
      <Shell client={newClient()}>
        <SingleEditor />
      </Shell>
    );

    expect(released()).toBe("false");
    expect(declared()).toBe("editor");
  });
});

describe("an editor's panel before the read answers", () => {
  // Fails against an outline drawn from the read alone, open until it
  // answers: the editor that replaces it would then fold the panel away.
  it("draws the frame's outline folded where the device kept the server's answer folded, and sends no read", async () => {
    keepOnDevice(preferences("folded"));
    api.get.mockReturnValue(new Promise(() => {}));
    render(
      <Shell client={newClient()}>
        <EditorOutline />
      </Shell>
    );

    expect(released()).toBe("true");
    expect(declared()).toBe("editor");
    expect(toggleButton()).toHaveAttribute("aria-pressed", "false");
    await act(async () => {
      await new Promise(done => setTimeout(done, 0));
    });
    // Fails against an outline or a provider that reads the preferences: the
    // frame is drawn before the session is known.
    expect(api.get).not.toHaveBeenCalled();
  });

  // Fails against an outline drawn folded until the read answers, whatever
  // the device kept, or folded wherever the device keeps any answer at all.
  it("draws the frame's outline open where the device kept the server's answer open", () => {
    keepOnDevice(preferences("open"));
    api.get.mockReturnValue(new Promise(() => {}));
    render(
      <Shell client={newClient()}>
        <EditorOutline />
      </Shell>
    );

    expect(released()).toBe("false");
    expect(declared()).toBe("editor");
    expect(toggleButton()).toHaveAttribute("aria-pressed", "true");
  });

  // The editor itself sends the read; while it is on its way the editor is
  // drawn as its outline was, from the device's copy.
  it("draws the editor folded while its read is on its way, as the device kept it", async () => {
    keepOnDevice(preferences("folded"));
    api.get.mockReturnValue(new Promise(() => {}));
    render(
      <Shell client={newClient()}>
        <SingleEditor />
      </Shell>
    );

    expect(released()).toBe("true");
    // Control: the editor sent the read, which has not answered.
    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith(MY_PREFERENCES_PATH)
    );
    expect(released()).toBe("true");
  });
});

describe("the bar's toggle on an editor", () => {
  // Fails against a toggle that keeps the choice on the device (no PATCH, a
  // `nextly:panel-open:editor` key) or that waits for the server's answer
  // before folding (each answer is held back while the panel is read).
  it("sends the person's choice and folds and opens the panel at once", async () => {
    const client = await settled(preferences("open"));
    const folded = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(folded.promise);
    render(
      <Shell client={client}>
        <SingleEditor />
      </Shell>
    );

    act(() => toggleButton().click());
    // Sent a tick after it is drawn, once what sends changes has loaded.
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(api.patch).toHaveBeenLastCalledWith(MY_PREFERENCES_PATH, {
      editorPanel: "folded",
    });
    // Drawn from the cache the click changed, handed on the next tick; the
    // PATCH has not answered, so the panel moves on the change alone.
    await waitFor(() => expect(released()).toBe("true"));
    expect(toggleButton()).toHaveAttribute("aria-pressed", "false");

    // The first change is answered, so the next is sent as soon as it is
    // made; that one's answer never comes.
    await act(async () => {
      folded.resolve({ item: preferences("folded") });
      await folded.promise;
    });
    await settle();
    expect(released()).toBe("true");

    act(() => toggleButton().click());
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));
    expect(api.patch).toHaveBeenLastCalledWith(MY_PREFERENCES_PATH, {
      editorPanel: "open",
    });
    await waitFor(() => expect(released()).toBe("false"));

    expect(window.localStorage.getItem(deviceKey("editor"))).toBeNull();
  });

  // Fails against a toggle that reads whether the panel is open from the
  // render it was pressed in: the cache's change reaches the render only on
  // a later tick, so both presses would send "folded" and the second press
  // would be lost.
  it("opens again on a second press made before the panel draws again", async () => {
    const client = await settled(preferences("open"));
    const folded = deferred<{ item: MyPreferences }>();
    api.patch.mockReturnValueOnce(folded.promise);
    render(
      <Shell client={client}>
        <SingleEditor />
      </Shell>
    );

    act(() => {
      toggleButton().click();
      toggleButton().click();
    });
    // The second press is sent once the first is answered.
    await waitFor(() =>
      expect(api.patch.mock.calls).toStrictEqual([
        [MY_PREFERENCES_PATH, { editorPanel: "folded" }],
      ])
    );

    await act(async () => {
      folded.resolve({ item: preferences("folded") });
      await folded.promise;
    });
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(2));
    // What the second press made, not what was drawn when it was pressed:
    // a stale read would send "folded" again.
    expect(api.patch.mock.calls).toStrictEqual([
      [MY_PREFERENCES_PATH, { editorPanel: "folded" }],
      [MY_PREFERENCES_PATH, { editorPanel: "open" }],
    ]);

    // The first answer is not the latest change's, so it is not drawn, and
    // the second press stays drawn while its own answer is on its way.
    await settle();
    expect(released()).toBe("false");
    expect(toggleButton()).toHaveAttribute("aria-pressed", "true");
  });

  // Fails against a choice kept per editor or per page: the next editor, a
  // Single after an entry, draws as the person just left the first.
  it("draws the next editor as the person left the last one", async () => {
    const client = await settled(preferences("open"));
    const { unmount } = render(
      <Shell client={client}>
        <EntryEditor slug="posts" />
      </Shell>
    );
    act(() => toggleButton().click());
    unmount();

    render(
      <Shell client={client}>
        <SingleEditor />
      </Shell>
    );
    expect(released()).toBe("true");
  });
});

describe("an entry editor whose collection's plugin folds its screens", () => {
  const forms: PluginMetadata = {
    name: "@acme/forms",
    collections: ["forms"],
    foldedPanels: ["forms"],
  };

  // Fails against an editor that declares itself whatever the plugin says:
  // its declaration lands after the plugin's, so the bar would drive the
  // person's choice (a PATCH) and its fold would hold the panel folded.
  // The person's choice here is "folded", so an editor fold left applied
  // keeps the panel released after the plugin's fold opens it.
  it("leaves the plugin's fold in charge, kept on the device", async () => {
    metadata.answered = [forms];
    const client = await settled(preferences("folded"));
    render(
      <Shell client={client}>
        <EntryEditor slug="forms" />
      </Shell>
    );

    expect(declared()).toBe("collections/forms");
    expect(released()).toBe("true");

    act(() => toggleButton().click());
    expect(released()).toBe("false");
    expect(window.localStorage.getItem(deviceKey("collections/forms"))).toBe(
      "1"
    );
    expect(api.patch).not.toHaveBeenCalled();
  });

  // The control: the same editor on a collection the plugin does not fold
  // declares the editor's panel, so the absence above is the plugin's doing.
  it("declares the editor's panel on a collection the plugin does not fold", async () => {
    metadata.answered = [forms];
    const client = await settled(preferences("folded"));
    render(
      <Shell client={client}>
        <EntryEditor slug="posts" />
      </Shell>
    );

    expect(declared()).toBe("editor");
    expect(released()).toBe("true");
  });
});

describe("a plugin page's own fold", () => {
  // Fails against a provider that reads every page's fold from the person's
  // preferences: "open" there would draw the builder open, and its toggle
  // would send a PATCH rather than write the device key.
  it("starts folded on a device that never chose, and keeps the choice there", async () => {
    const client = await settled(preferences("open"));
    render(
      <Shell client={client}>
        <FoldingPage id="forms.builder" />
      </Shell>
    );

    expect(declared()).toBe("forms.builder");
    expect(released()).toBe("true");

    act(() => toggleButton().click());
    expect(released()).toBe("false");
    expect(window.localStorage.getItem(deviceKey("forms.builder"))).toBe("1");

    act(() => toggleButton().click());
    expect(released()).toBe("true");
    expect(window.localStorage.getItem(deviceKey("forms.builder"))).toBe("0");

    expect(api.patch).not.toHaveBeenCalled();
  });

  // Fails the other way round: a person whose editors are folded does not
  // fold a builder this device left open.
  it("draws open where this device left it open, whatever the editors' choice", async () => {
    window.localStorage.setItem(deviceKey("forms.builder"), "1");
    const client = await settled(preferences("folded"));
    render(
      <Shell client={client}>
        <FoldingPage id="forms.builder" />
      </Shell>
    );

    expect(released()).toBe("false");
    expect(api.patch).not.toHaveBeenCalled();
  });
});
