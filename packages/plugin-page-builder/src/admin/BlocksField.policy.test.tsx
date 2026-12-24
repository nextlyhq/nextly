// @vitest-environment jsdom

/**
 * The host-fetch policy reaching the two surfaces that enforce it.
 *
 * `host-policy.test.ts` asserts the derivation: that the plugin's published
 * patterns read back into a predicate answering as the engine does. What is
 * only true HERE is the wiring — that the derived values are actually handed to
 * the canvas and to the inspector. The derivation can be perfect while both
 * props are absent, and then the canvas draws media the published page drops
 * and the Style tab accepts a URL the compiler refuses.
 *
 * The builder shell and the admin hooks are replaced with recorders rather than
 * rendered. What is under test is which props this component passes, so
 * observing the arguments the real call receives is the assertion; rendering a
 * canvas would add a tree whose behaviour belongs to another package's tests.
 *
 * @module admin/BlocksField.policy.test
 */
import { BASE_BREAKPOINT } from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@nextlyhq/ui";
import * as React from "react";
import { useForm, type FieldValues } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closedDocumentSession } from "../__tests__/closed-document-session";

/** Props the recorders captured on the most recent render. */
const seen: {
  inspector: Record<string, unknown> | undefined;
  canvas: Record<string, unknown> | undefined;
  breakpoints: Record<string, unknown> | undefined;
  classes: Record<string, unknown> | undefined;
} = {
  inspector: undefined,
  canvas: undefined,
  breakpoints: undefined,
  classes: undefined,
};

/**
 * The rail panel the shell mock asks the editor to draw, when one is asked
 * for. The real shell draws one at a time and this mock draws none unless
 * told, so a case about a panel's props names the panel.
 */
let shownPanel: "styles" | null = null;

/** What `usePluginClientConfig` answers with for the test in hand. */
let clientConfig: Record<string, unknown> | undefined;

/**
 * The document the editor holds, as the shell stub reports it.
 *
 * Empty for every case not about the page's content; a case that needs an
 * instance on the page puts one here. Hoisted because the mock factory reads
 * it.
 */
const EMPTY_PAGE = { formatVersion: 1, kind: "page", nodes: [] as unknown[] };
let editorDocument: { formatVersion: number; kind: string; nodes: unknown[] } =
  EMPTY_PAGE;

/**
 * What the component route answers with for the test in hand.
 *
 * `pending: false` with no data says the read ANSWERED with nothing — a site
 * with no components — which is the state every case not about the gate was
 * written against.
 */
let componentRead: {
  data: unknown;
  pending: boolean;
  error: Error | null;
  refetch: () => void;
} = { data: undefined, pending: false, error: null, refetch: () => {} };

/** What the stored-style read answers with for the test in hand. */
let siteStyleRead: { data: unknown; isPending: boolean; error: Error | null } =
  {
    data: undefined,
    isPending: false,
    error: null,
  };
/** What reached the plugin's routes, in order. */
const routeWrites: unknown[] = [];

/**
 * The document around the field and the person signed in: none for every
 * case but the one about the canvas's bindings read, which needs both to
 * ask anything.
 */
let documentIdentity: unknown = null;
let signedIn: string | null = null;

vi.mock("@nextlyhq/builder/shell", async importOriginal => {
  /*
   * The real module SPREAD, with only the surfaces this file drives replaced.
   * A closed object literal here answers `undefined` for every export it does
   * not list, so adding one to the shell breaks these tests and leaves the
   * builder's own suite green — a failure that reads as a fault in this file
   * rather than as a stale list. Measured: the real module imports cleanly
   * under vitest and the overrides below win over the spread.
   */
  const real = await importOriginal<Record<string, unknown>>();
  const record =
    (key: "inspector" | "canvas" | "classes") =>
    (props: Record<string, unknown>): React.JSX.Element => {
      seen[key] = props;
      return <div data-recorder={key} />;
    };
  const nothing = (): null => null;
  // The canvas sits inside this one, so it has to pass its children through.
  const passthrough = ({
    children,
  }: {
    children?: React.ReactNode;
  }): React.JSX.Element => <>{children}</>;
  return {
    ...real,
    // Renders the inspector slot and its CHILDREN, because the canvas is a
    // child of the shell rather than one of its slots — a stub dropping them
    // would leave the canvas unrendered and its assertion passing on absence.
    BuilderShell: ({
      inspector,
      topBar,
      topBarCenter,
      topBarEnd,
      children,
      renderPanel,
      renderSettings,
    }: {
      inspector: React.ReactNode;
      topBar?: React.ReactNode;
      topBarCenter?: React.ReactNode;
      topBarEnd?: React.ReactNode;
      children?: React.ReactNode;
      renderPanel?: (
        panel: string,
        view: { current: string | null; choose: (view: string) => void }
      ) => React.ReactNode;
      renderSettings?: (dialog: {
        open: boolean;
        onOpenChange: (open: boolean) => void;
        returnFocus: () => HTMLElement | null;
        openedBy: "rail" | "request";
      }) => React.ReactNode;
    }): React.JSX.Element => (
      // Inside a tooltip provider, as the real shell renders everything: the
      // top bar's controls, the device buttons among them, carry tooltips.
      <TooltipProvider>
        <div>
          {/*
           * The top bar is rendered for the same reason the children are: the
           * breakpoint manager lives there, and a stub that dropped the slot
           * would leave its assertions passing on absence.
           */}
          {/* The real shell renders the host's Settings on every pass, open
            or not; the gear's is the site's Settings, where the breakpoint
            manager lives. */}
          {renderSettings?.({
            open: true,
            onOpenChange: () => {},
            returnFocus: () => null,
            openedBy: "rail",
          })}
          {topBar}
          {topBarCenter}
          {topBarEnd}
          {inspector}
          {shownPanel === null
            ? null
            : renderPanel?.("design", {
                current: shownPanel,
                choose: () => {},
              })}
          {children}
        </div>
      </TooltipProvider>
    ),
    BreakpointManager: nothing,
    InspectorPanel: record("inspector"),
    Canvas: record("canvas"),
    // Passed through: the canvas renders inside its frame, which jsdom never
    // loads a page into.
    CanvasFrame: ({
      children,
    }: {
      children?: React.ReactNode;
    }): React.JSX.Element => <>{children}</>,
    SharedStylesPanel: record("classes"),
    BlockKeyboardActions: passthrough,
    /*
     * Passed THROUGH, not stubbed to nothing: the canvas renders inside it, so
     * a stub would take the recorder below out of the tree along with it. The
     * real one reads the verbs context, which the passthrough above does not
     * provide.
     */
    BlockContextMenu: passthrough,
    BlockToolbar: nothing,
    EditorCommandPalette: nothing,
    DropIndicator: nothing,
    InsertPanel: nothing,
    RepairNotice: nothing,
    LayersPanel: nothing,
    OnboardingChecklist: nothing,
    SelectionBreadcrumb: nothing,
    SpacingOverlay: nothing,
    useBuilderChecklist: () => ({
      visible: false,
      steps: [],
      dismiss: () => {},
    }),
    // `draggingBlockName` is part of the state this hook reports and is what
    // the editor asks "is a drag happening" — a stub omitting it answers
    // `undefined`, which is not `null`, so the editor hides its chrome for a
    // drag that is not happening.
    useCanvasDrag: () => ({
      handlers: {},
      target: null,
      draggingId: null,
      draggingBlockName: null,
    }),
    useEditorState: () => ({
      document: editorDocument,
      selectedId: null,
      selection: { ids: [], primary: null },
      apply: () => null,
      applyAll: () => null,
      select: () => {},
      undo: () => {},
      redo: () => {},
      canUndo: false,
      canRedo: false,
      undoDepth: 0,
    }),
    useInlineText: () => ({ onDoubleClick: () => {} }),
  };
});

// Page settings, drawn closed beside the site's Settings, is not this
// file's to judge.
vi.mock("./editor/page-settings/settings-dialog", () => ({
  SettingsDialog: (): null => null,
}));

// What the site's Settings is told about the breakpoints is what its
// manager is: recorded from the dialog the gear opens, which the shell
// renders on every pass.
vi.mock("./editor/site-settings/settings-site", async importOriginal => ({
  ...(await importOriginal<
    typeof import("./editor/site-settings/settings-site")
  >()),
  SiteSettingsDialog: (props: {
    breakpoints: Record<string, unknown>;
  }): null => {
    seen.breakpoints = props.breakpoints;
    return null;
  },
}));

/*
 * A designer. The variables studio surrounds every Design tab, so it is drawn
 * whenever the classes manager is, and it asks whether the variables may be
 * changed.
 */
vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (permission: string) => permission === "update-site-style",
}));

/** Asking the stored style again, as the editor does after a save. */
const refetchStoredStyle = vi.fn(async () => ({ isError: false }));
// The stored site style arrives through the editor's one read, the plugin's
// route; that read's request is asserted in `site-style-read.test`.
vi.mock("./site-style-read", () => ({
  useStoredSiteStyle: () => ({ ...siteStyleRead, refetch: refetchStoredStyle }),
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async () => ({
  // No second view of the page: the editor draws no Details.
  useDocumentDetails: () => null,
  // No history offered here: the editor draws no History.
  useDocumentViewHistory: () => null,
  DocumentHistoryPanel: () => null,
  // No share, no publish holds and no rows for the page's menu here: each
  // has its own component's tests.
  DocumentSharePreview: ({ children }: { children: unknown }) => children,
  useCanSharePreview: () => false,
  useDocumentPublishHolds: () => null,
  useDocumentMenuActions: () => null,
  // The site's environment in the editor's bar: the admin's own, tested
  // beside it, and nothing here.
  EnvironmentBarMark: () => null,
  // Where the page opens and the pin's id, which the top bar reads; no
  // collection is named here, so the exit goes to the form.
  useDocumentOpensIn: () => null,
  PIN_TO_DASHBOARD_ACTION: "pin-to-dashboard",
  // The canvas's media read, answering nothing: these cases draw no image.
  // One function for every call, as the admin's own hook keeps it.
  useMediaResolver: (
    read => () =>
      read
  )(() => Promise.resolve(null)),
  // The Fallback picker's library search, finding nothing: no case here
  // opens it. One function for every call, as the admin's own hook keeps it.
  useMediaSearcher: (
    search => () =>
      search
  )(() => Promise.resolve([])),
  // The host's font table, which the real entry re-exports from core.
  WEB_FONT_FORMATS: (await import("nextly/config")).WEB_FONT_FORMATS,
  // The editor mount asks for the variant-use writer; no case here opens a
  // component, so it is never called.
  usePluginRouteMutation: () => ({
    write: async () => undefined,
    pending: false,
    error: null,
  }),
  /*
   * Never awaited by these cases: the loader is reached only when an author
   * double-clicks a passage, and none of them do. Present because the mock
   * REPLACES the module wholesale, so an export the subject imports and this
   * omits is a missing-export error rather than an unused stub.
   */
  // The media library, drawn as nothing: these cases never open it.
  MediaPickerDialog: () => null,
  loadInlineRichTextEditor: () => new Promise<never>(() => {}),
  usePluginClientConfig: () => clientConfig,
  // No document around the field: the state every case here was written
  // against, and the one that offers every component.
  useDocumentIdentity: () => documentIdentity,
  // The template's live address, read by the publish question: none here.
  useDocumentValues: () => null,
  useDocumentFieldsOfType: () => null,
  usePublishPartsSection: () => undefined,
  navigateTo: vi.fn(),
  // Nor a language the field could know: the component read asks for the
  // app default.
  useDocumentLocale: () => null,
  /*
   * The library read. Absent here rather than stubbed with patterns, because
   * these cases are about other surfaces and an offered pattern would change
   * what the palette contains. `pending: false` says the read ANSWERED with
   * nothing, which is the site with an empty library — the state every one of
   * these cases was written against.
   */
  // Discriminated BY PATH, so the component read's state — the one gate this
  // file drives — cannot reach a read of something else.
  usePluginRoute: (args: { path: string }) =>
    args.path === "/library/components"
      ? componentRead
      : { data: undefined, pending: false, error: null, refetch: () => {} },
  useDocumentCheckpoint: () => ({ record: () => {}, clear: () => {} }),
  useEntryFieldsPanel: () => null,
  useReportUnsavedWork: () => {},
  useSuppressAdminChrome: () => {},
  // The form's storing gate, which site style writes are tracked with.
  useTrackedWrite: () => () => {},
  useBeforeDocumentAction: () => {},
  // The session a header edited in place opens; none is opened here.
  useDocumentSession: () => closedDocumentSession(),
  // The header's controls the bar places; drawn by the admin, not here.
  DocumentLanguages: () => null,
  DocumentSaveAndPublish: () => null,
  useDocumentLifeStage: () => null,
  useDocumentActions: () => null,
  // The page menu's New page dialog, which the top bar mounts.
  useLeaveWithoutWarning: () => () => {},
  // `null` is a real answer the pill handles — "no status has been persisted",
  // which is what a create form and a preview both look like — so this mounts
  // the top bar without putting a second subject in the assertions below.
  // No preview here: the top bar's Preview draws nothing.
  useDocumentPreview: () => null,
  // No one signed in: the editor keeps no preferences.
  useCurrentUserId: () => signedIn,
  // What the editor remembers for a signed-in person, kept nowhere: only
  // the bindings case signs anyone in.
  // The schema never moves here.
  schemaVersion: () => 1,
  onSchemaChange: () => () => {},
  readPluginRoute: async () => ({ items: [], meta: {} }),
  devicePreferenceStore: () => ({
    read: () => null,
    write: () => {},
    remove: () => {},
  }),
  useDocumentStatus: () => null,
  // The editor registers its restore; nothing here offers one.
  useDocumentRestore: () => undefined,
  // The stored style tier. Answered as "nothing stored yet" here, because what
  // this file asserts is which props reach the two enforcing surfaces — the
  // merge of stored over defaults is `site-style-client`'s own question and has
  // its own coverage. Standing a real query client up here would put a second
  // subject in every assertion below.
  // The site's breakpoints are written through Settings' route.
  writePluginRoute: async (write: unknown) => {
    routeWrites.push(write);
    return {};
  },
  useUpdateSingleDocument: () => ({
    mutateAsync: async () => ({ success: true }),
    isPending: false,
  }),
}));

// Imported after the mocks, which is what makes them take effect: the module
// resolves the shell at import time, and a specifier already bound to the real
// module cannot be replaced afterwards.
const { PageBuilderView } = await import("./editor/PageBuilderView");

/**
 * The blocks field's declaration, as the admin hands it to the view. Typed at
 * the boundary because `FieldConfig` is the closed union of the built-in
 * shapes, and a contributed type such as `blocks` has no arm in it.
 */
const BODY_FIELD = { name: "body", type: "blocks" } as never;

/*
 * The REAL Shared styles tab, which the shell mock above replaces with a
 * recorder. A case about what the tab tells an author renders this with the
 * props the editor actually handed the recorder, so the assertion reads the
 * summary the author sees rather than which arguments were passed.
 */
const { SharedStylesPanel: RealSharedStylesPanel } = await vi.importActual<
  typeof import("@nextlyhq/builder/shell")
>("@nextlyhq/builder/shell");

/**
 * The builder's document view around a form, since the editor reads the
 * field's value through the form's control.
 */
function Host(): React.JSX.Element {
  const { control } = useForm<FieldValues>({
    defaultValues: { body: undefined },
  });
  return (
    <PageBuilderView
      control={control}
      field={BODY_FIELD}
      readOnly={false}
      exit={() => {}}
    />
  );
}

/** Mount the builder's view, whose editor is where the two surfaces live. */
function openEditor(): void {
  render(<Host />);
}

beforeEach(() => {
  seen.inspector = undefined;
  seen.canvas = undefined;
  seen.breakpoints = undefined;
  clientConfig = undefined;
  siteStyleRead = { data: undefined, isPending: false, error: null };
  componentRead = {
    data: undefined,
    pending: false,
    error: null,
    refetch: () => {},
  };
  editorDocument = EMPTY_PAGE;
  documentIdentity = null;
  signedIn = null;
  shownPanel = null;
  seen.classes = undefined;
});

afterEach(() => {
  cleanup();
});

describe("what the editor hands its two enforcing surfaces", () => {
  it("gives the canvas the site's patterns as its host policy", () => {
    clientConfig = { remotePatterns: [{ hostname: "cdn.example" }] };

    openEditor();

    // Reached through `render`, which is what `Canvas` forwards to
    // `PageRenderer`. Absent, the image and embed boundaries there read
    // `patterns === undefined` as permissive.
    expect(seen.canvas?.render).toMatchObject({
      hostPolicy: { remotePatterns: [{ hostname: "cdn.example" }] },
    });
  });

  it("gives the inspector a policy that refuses a disallowed host", () => {
    clientConfig = { remotePatterns: [{ hostname: "cdn.example" }] };

    openEditor();

    // Asserted by asking the predicate rather than by comparing it to a
    // function: what matters is the verdict it produces, and a reference
    // comparison would pass on a policy derived from the wrong patterns.
    const policy = seen.inspector?.policy as
      | { mayFetchUrl?: (url: string) => boolean }
      | undefined;
    expect(policy?.mayFetchUrl?.("https://cdn.example/a.png")).toBe(true);
    expect(policy?.mayFetchUrl?.("https://evil.example/a.png")).toBe(false);
  });

  it("asks nothing of either surface when the host declared no patterns", () => {
    // A site that configured nothing keeps rendering every remote image it
    // renders today. This is the assertion that would fail if an absent list
    // narrowed to an empty one, which is a closed policy rather than no policy.
    clientConfig = { checklist: false };

    openEditor();

    expect(seen.canvas?.render).not.toHaveProperty("hostPolicy");
    const policy = seen.inspector?.policy as
      | { mayFetchUrl?: (url: string) => boolean }
      | undefined;
    expect(policy?.mayFetchUrl).toBeUndefined();
  });
});

describe("what the canvas waits for", () => {
  it("holds the canvas back while the stored style is still arriving", () => {
    // The defaults `useSiteStyle` answers with meanwhile are a real design, not
    // a placeholder — so a canvas mounted on them looks finished and is wrong
    // wherever an admin overrode something. An author would watch the page
    // re-lay-out, and could drag against a design the site does not have.
    siteStyleRead = { data: undefined, isPending: true, error: null };

    openEditor();

    expect(seen.canvas).toBeUndefined();
    expect(
      document.querySelector('[data-canvas-state="loading"]')
    ).not.toBeNull();
  });

  it("mounts the canvas once the read has answered", () => {
    // The control. Without it a build that never mounted the canvas at all
    // would pass the test above.
    siteStyleRead = { data: undefined, isPending: false, error: null };

    openEditor();

    expect(seen.canvas).toBeDefined();
    expect(document.querySelector('[data-canvas-state="loading"]')).toBeNull();
  });
});

describe("when the stored style cannot be read at all", () => {
  it("holds the canvas back and says so, rather than mounting on defaults", () => {
    // The failure path into the same defect the pending gate exists to stop.
    // A read that exhausts its retry — a network fault, or a 403 for an editor
    // without `read-site-style` — leaves `pending` false while the merged value
    // falls back to the config defaults. Gating on `pending` alone would mount a
    // finished-looking canvas over a stored tier nobody has read.
    siteStyleRead = {
      data: undefined,
      isPending: false,
      error: new Error("Forbidden"),
    };

    openEditor();

    expect(seen.canvas).toBeUndefined();
    expect(
      document.querySelector('[data-canvas-state="failed"]')
    ).not.toBeNull();
  });

  it("tells a FAILED read apart from a pending one", () => {
    // Two different sentences for two different states: "still coming" and
    // "will not come". Collapsing them would leave an author watching a
    // loading message that never resolves.
    siteStyleRead = { data: undefined, isPending: true, error: null };
    openEditor();

    expect(
      document.querySelector('[data-canvas-state="loading"]')
    ).not.toBeNull();
    expect(document.querySelector('[data-canvas-state="failed"]')).toBeNull();
  });
});

describe("when the stored style was read, and a later read of it fails", () => {
  it("keeps the canvas on the style already read when a later read fails, and says so with a retry", () => {
    // A read that answered and then could not answer again (asked after a
    // save or a publish, on a slow site) keeps its answer, so there is a real
    // style to draw with. Taking the canvas away left the author a blank
    // editor that only a reload brought back.
    siteStyleRead = {
      data: { tokens: { tokens: [] } },
      isPending: false,
      error: new Error("timed out"),
    };

    openEditor();

    expect(seen.canvas).toBeDefined();
    expect(document.querySelector('[data-canvas-state="failed"]')).toBeNull();
    // What the inspector says of the page on screen goes on with it.
    expect(seen.inspector?.cascade).toBeDefined();
    const note = document.querySelector('[data-canvas-state="style-stale"]');
    expect(note?.textContent).toContain("could not be reloaded");
    refetchStoredStyle.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetchStoredStyle).toHaveBeenCalledTimes(1);
  });

  it("holds every change to the site's own styles back until they are read again, while the page goes on being edited", () => {
    // What is drawn may be behind a colleague's save, so nothing is offered
    // that would be composed from it: the screen sizes are stored whole, with
    // no version for the server to refuse, and shared styles and variables
    // wait with them.
    siteStyleRead = {
      data: { tokens: { tokens: [] }, classes: [] },
      isPending: false,
      error: new Error("timed out"),
    };
    shownPanel = "styles";

    openEditor();

    expect(seen.canvas).toBeDefined();
    expect(seen.breakpoints?.status).toBe("unavailable");
    expect(seen.inspector?.tokens).toBeUndefined();
    expect(seen.classes).toMatchObject({ absence: "failed" });
    expect(seen.classes?.library).toBeUndefined();
    cleanup();

    // The control: the same styles, read without a failure, open them all.
    siteStyleRead = { ...siteStyleRead, error: null };
    openEditor();
    expect(seen.breakpoints?.status).toBe("ready");
    expect(seen.inspector?.tokens).toBeDefined();
    expect(seen.classes?.library).toBeDefined();
  });
});

describe("what the canvas waits for, the component read", () => {
  it("holds the canvas back while the definitions are still arriving", () => {
    // Mounted without them, every instance on the page flashes as
    // could-not-be-loaded and then re-lays-out when the read lands — the same
    // finished-looking wrong picture the style gate refuses.
    componentRead = {
      data: undefined,
      pending: true,
      error: null,
      refetch: () => {},
    };

    openEditor();

    expect(seen.canvas).toBeUndefined();
    expect(
      document.querySelector('[data-canvas-state="loading"]')
    ).not.toBeNull();
  });

  it("still mounts the canvas when the components could not be read, and says so beside it", () => {
    // The route refuses a role that may edit pages but not read components,
    // and a least-privilege page editor must keep the canvas for every page,
    // block-only pages included. So the failure does not gate; it is said
    // above the canvas, with the one remedy reachable from here — and told
    // apart from a failed STYLE read, which does gate and is fixed by a reload.
    const refetch = vi.fn();
    componentRead = {
      data: undefined,
      pending: false,
      error: new Error("Forbidden"),
      refetch,
    };

    openEditor();

    expect(seen.canvas).toBeDefined();
    expect(document.querySelector('[data-canvas-state="failed"]')).toBeNull();
    const note = document.querySelector(
      '[data-canvas-state="components-unavailable"]'
    );
    expect(note?.textContent).toContain("components could not be loaded");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe("what the canvas says of a component read that failed to refresh", () => {
  it("draws the canvas from the cached definitions and says they may be out of date", () => {
    // A read that answered once and then could not answer again keeps its
    // last answer, so the canvas draws — from definitions an edit elsewhere
    // may have changed. Said as that, with the retry, and not as the
    // never-read sentence, which would claim instances draw as missing while
    // they are drawn.
    const refetch = vi.fn();
    componentRead = {
      data: { items: [], meta: { count: 0, truncated: false } },
      pending: false,
      error: new Error("Forbidden"),
      refetch,
    };

    openEditor();

    expect(seen.canvas).toBeDefined();
    expect(
      document.querySelector('[data-canvas-state="components-unavailable"]')
    ).toBeNull();
    const note = document.querySelector(
      '[data-canvas-state="components-stale"]'
    );
    expect(note?.textContent).toContain("could not be reloaded");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe("what the token picker waits for", () => {
  /**
   * A site whose config defines a colour token.
   *
   * Required by every case here, including the negatives: with no token defined
   * anywhere, `tokens` is undefined whatever the gate does, and the two
   * withholding assertions would pass on the fixture rather than on the gate.
   * Measured — the control below failed until this was supplied.
   */
  beforeEach(() => {
    clientConfig = {
      siteStyle: {
        tokens: {
          tokens: [
            { name: "color.ink", kind: "color", values: { light: "#111111" } },
          ],
        },
      },
    };
  });

  it("offers no tokens while the stored style is still arriving", () => {
    // The same reasoning that holds the canvas back, one surface over. The
    // defaults `useSiteStyle` answers with meanwhile are a real design, so a
    // picker fed from them offers a token by a name and colour the site may
    // have overridden — and the identity an author chose then resolves to
    // something else on the published page.
    siteStyleRead = { data: undefined, isPending: true, error: null };

    openEditor();

    expect(seen.inspector).toBeDefined();
    expect(seen.inspector?.tokens).toBeUndefined();
  });

  it("offers no tokens when the stored style cannot be read at all", () => {
    // `pending` is false on this path while the merged value falls back to the
    // config defaults, so gating on `pending` alone would hand the picker a
    // tier nobody has read.
    siteStyleRead = {
      data: undefined,
      isPending: false,
      error: new Error("Forbidden"),
    };

    openEditor();

    expect(seen.inspector?.tokens).toBeUndefined();
  });

  it("offers the merged tokens once the read has answered", () => {
    // The control. Without it a build that never passed tokens at all would
    // pass both tests above.
    siteStyleRead = { data: undefined, isPending: false, error: null };

    openEditor();

    expect(seen.inspector?.tokens).toBeDefined();
  });
});

describe("the shell mock keeps up with the shell", () => {
  it("still provides every export this file's subject imports", async () => {
    /*
     * The stale-list failure, pinned. A `vi.mock` factory returning a closed
     * object literal answers `undefined` for every export it does not name — so
     * a surface added to the shell and imported by the editor arrives here
     * as `undefined`, and the component throws only once something renders it.
     * The break is then invisible in the builder's own suite, which passes, and
     * reads in this package as a fault in the subject rather than as a mock
     * that stopped covering it.
     *
     * Asserted over the names the editor actually imports rather than over
     * the whole module, because the mock is entitled to omit what nothing here
     * uses.
     */
    const shell = (await import("@nextlyhq/builder/shell")) as Record<
      string,
      unknown
    >;
    for (const name of [
      "BuilderShell",
      "Canvas",
      "InspectorPanel",
      "InsertPanel",
      "LayersPanel",
      "TokensPanel",
      "useEditorState",
    ]) {
      expect(shell[name], name).toBeDefined();
    }
  });
});

describe("the shell mock", () => {
  it("carries exports this file never named, so a new one cannot break it here", () => {
    // The property the spread exists for, asserted directly rather than left to
    // be noticed the next time it fails.
    //
    // Named exports are checked rather than a count, because a count agrees with
    // any list of the same size: a spread that dropped `StyleInspectorPanel` and
    // gained something else would match a total and still break the import this
    // is protecting. `StyleInspectorPanel` is named first for being the likeliest
    // next import — it is the surface a per-control provenance badge lives on.
    return import("@nextlyhq/builder/shell").then(shell => {
      for (const name of [
        "StyleInspectorPanel",
        "useShellIsActive",
        "MAX_HISTORY",
        "CANVAS_ROOT_CLASS",
      ]) {
        expect(shell, name).toHaveProperty(name);
      }
    });
  });

  it("still overrides the surfaces it records, so the spread did not undo them", () => {
    // The other half, and the reason a spread cannot simply be trusted: it
    // brings the REAL components with it, and an override that stopped winning
    // would leave these tests rendering the live inspector while every
    // assertion above went on reading a `seen` nothing writes to any more.
    openEditor();

    expect(seen.inspector).toBeDefined();
    expect(seen.canvas).toBeDefined();
  });
});

describe("what the breakpoint manager is told", () => {
  it("is NOT ready while the stored style is still arriving", () => {
    /*
     * The same gate the canvas and the cascade are held behind, and the one
     * whose failure is a write rather than a wrong pixel. Until the read
     * answers, the value handed to the manager is the host's CONFIG DEFAULTS —
     * so an author who opened the dialog then would edit a set the site never
     * chose, and saving it would overwrite the site's real breakpoints with
     * defaults they never saw.
     */
    siteStyleRead = { data: undefined, isPending: true, error: null };

    openEditor();

    expect(seen.breakpoints).toBeDefined();
    expect(seen.breakpoints?.status).toBe("loading");
  });

  it("is NOT ready after a FAILED read, which is not a passing state", () => {
    /*
     * The half a `pending` check alone gets wrong: on failure `pending` goes
     * false while the value falls back to defaults, so gating on pending alone
     * would arm the manager over a tier nobody has read.
     */
    siteStyleRead = {
      data: undefined,
      isPending: false,
      error: new Error("nope"),
    };

    openEditor();

    // Named as the FAILURE it is, not as loading: told "still loading" after a
    // permission denial, an author waits for a request that already finished.
    expect(seen.breakpoints?.status).toBe("unavailable");
  });

  it("IS ready once the read has answered, which is the control", () => {
    /*
     * Without this, a manager that was never ready would satisfy both cases
     * above and the feature would be permanently unreachable rather than
     * gated — which is exactly what shipped once before on this surface, when
     * an `!== undefined` test against an `Error | null` was true on success too.
     */
    openEditor();

    expect(seen.breakpoints?.status).toBe("ready");
  });

  it("refuses an empty set while the host config states breakpoints", async () => {
    /*
     * `resolveSiteStyle` decides "was anything stored" with `hasBreakpoints`,
     * which is `viewport.length > 0 || container.length > 0`. So writing an
     * empty set succeeds, reads back as NOTHING STORED, and the config defaults
     * return — the author removes every row, is told it saved, and watches them
     * reappear.
     *
     * Refused with a reason rather than reported as saved. Representing
     * "explicitly none" would take a stored-format change, which is not a
     * decision this callback makes silently.
     */
    clientConfig = {
      siteStyle: {
        breakpoints: {
          viewport: [{ id: "tablet", label: "Tablet", maxWidth: 991 }],
          container: [],
        },
      },
    };

    openEditor();

    const onSave = seen.breakpoints?.onSave as (
      next: unknown
    ) => Promise<string | undefined>;
    expect(onSave).toBeDefined();

    const refusal = await onSave({ viewport: [], container: [] });

    expect(refusal).toBeDefined();
    expect(refusal).toContain("configuration");
  });

  it("does not count a config base row as a configured breakpoint", async () => {
    /*
     * A config carrying only the built-in `{ id: "base" }` row states no
     * authored breakpoint. Counted, it refuses the one save that returns such a
     * site to its base-only state — and tells the author to remove a config row
     * the manager deliberately hides as built in, so the instruction cannot be
     * followed from any screen they can reach.
     */
    clientConfig = {
      siteStyle: {
        breakpoints: {
          viewport: [{ id: "base", label: "Base" }],
          container: [],
        },
      },
    };

    openEditor();

    const onSave = seen.breakpoints?.onSave as (
      next: unknown
    ) => Promise<string | undefined>;
    expect(onSave).toBeDefined();

    await expect(
      onSave({ viewport: [], container: [] })
    ).resolves.toBeUndefined();
  });

  it("saves a NON-empty set, which is the control", async () => {
    // Without this, a callback that refused everything would satisfy the case
    // above and no breakpoint could ever be written.
    clientConfig = {
      siteStyle: {
        breakpoints: {
          viewport: [{ id: "tablet", label: "Tablet", maxWidth: 991 }],
          container: [],
        },
      },
    };

    openEditor();

    const onSave = seen.breakpoints?.onSave as (
      next: unknown,
      from: unknown
    ) => Promise<string | undefined>;
    const from = {
      viewport: [{ id: "tablet", label: "Tablet", maxWidth: 991 }],
      container: [],
    };

    routeWrites.length = 0;
    await expect(
      onSave(
        {
          viewport: [{ id: "mobile", label: "Mobile", maxWidth: 575 }],
          container: [],
        },
        from
      )
    ).resolves.toBeUndefined();
    // Through Settings' route, the one write the site style lets change them.
    expect(routeWrites).toEqual([
      {
        plugin: "@nextlyhq/plugin-page-builder",
        path: "/site/breakpoints",
        body: {
          breakpoints: {
            viewport: [{ id: "mobile", label: "Mobile", maxWidth: 575 }],
            container: [],
          },
          // The list it was made from, so nobody else's change is undone.
          base: from,
        },
        // Sent to outlive the page, as every site style write is.
        keepalive: true,
      },
    ]);
  });

  it("is given the SAME breakpoints the canvas renders against", () => {
    /*
     * One derivation, not two. The manager edits the set the cascade was
     * compiled with, so a second call to `siteBreakpoints` beside the canvas's
     * would let the dialog show and save a set the page was never drawn with.
     */
    openEditor();

    expect(seen.breakpoints?.value).toBe(
      (seen.canvas?.render as { styleContext?: { breakpoints?: unknown } })
        ?.styleContext?.breakpoints
    );
  });
});

describe("what the inspector is told about provenance", () => {
  it("withholds the trace while the stored style is still arriving", () => {
    /*
     * The same reason the canvas is held back, one surface over. While the read
     * is pending `useSiteStyle` answers with the host's config defaults, so a
     * cascade compiled from it is not the page's: a class the site adds is
     * missing and one it overrides is wrong. The dots would say where a value
     * came from, confidently and incorrectly, and then change under the author.
     */
    siteStyleRead = { data: undefined, isPending: true, error: null };

    openEditor();

    expect(seen.inspector).toBeDefined();
    expect(seen.inspector?.cascade).toBeUndefined();
  });

  it("withholds it after a FAILED read, which is not a passing state", () => {
    /*
     * The half that a `pending` check alone gets wrong. On failure `pending`
     * goes false while the value falls back to the defaults, so the inspector
     * would become permanently certain about a tier nobody has read.
     */
    siteStyleRead = {
      data: undefined,
      isPending: false,
      error: new Error("nope"),
    };

    openEditor();

    expect(seen.inspector).toBeDefined();
    expect(seen.inspector?.cascade).toBeUndefined();
  });

  it("passes a trace once the read has ANSWERED", () => {
    /*
     * The control, and it is the most load-bearing assertion in this file.
     *
     * Without it the two withholding tests above are satisfied by a gate that
     * withholds ALWAYS — which is exactly what shipped: `useSiteStyle` types
     * `error` as `Error | null` and normalises success to `null`, so a
     * `!== undefined` test was true on every render and no provenance dot ever
     * appeared anywhere.
     *
     * I wrote this control, watched it fail, and removed it on the reasoning
     * that the harness could not produce a trace — the registry is real and
     * empty, so nothing compiles. That reasoning was available, plausible, and
     * not the cause. A red test explained away is the same error as a green one
     * taken at face value, and this is the shape it takes.
     */
    openEditor();

    expect(seen.inspector).toBeDefined();
    expect(seen.inspector?.cascade).toBeDefined();
  });

  it("compiles the trace against the SAME definitions the canvas draws with", () => {
    /*
     * One map, two readers. A trace compiled without it leaves every instance
     * unresolved, so the composed nodes on screen — and their declarations —
     * are missing from the cascade the provenance dots read. Observed through
     * the CASCADE rather than a call: a component with a coloured node, on a
     * page holding one instance of it, yields a colour entry only when the
     * definitions reached the compile.
     */
    const definition = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "d1",
          type: "core/text",
          version: 1,
          props: { text: "Composed" },
          styles: { base: { base: { color: "crimson" } } },
        },
      ],
    };
    componentRead = {
      data: {
        items: [{ id: "header", title: "Header", document: definition }],
        meta: { count: 1, truncated: false },
      },
      pending: false,
      error: null,
      refetch: () => {},
    };
    editorDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "i1",
          type: "nextly/component-instance",
          version: 1,
          props: { componentId: "header" },
        },
      ],
    };

    openEditor();

    const cascade = seen.inspector?.cascade as
      | { entries: { property: string; value?: unknown }[] }
      | undefined;
    expect(cascade).toBeDefined();
    expect(
      (cascade?.entries ?? []).some(entry => entry.property === "color")
    ).toBe(true);
  });

  it("compiles the trace under the SAME caps the canvas draws under", () => {
    /*
     * The trace takes the caps beside the definitions, and defaulted them to
     * the engine's when the editor handed over only the map. Under a site cap
     * the canvas leaves an instance unresolved for budget, the trace composed
     * it anyway and reported declarations for nodes the canvas drew as a
     * placeholder. Observed through the cascade: a two-node definition on a
     * page whose cap has room for one yields NO colour entry once the caps
     * reach the compile — and does yield one under the engine's defaults,
     * which is the control the case would pass on vacuously without.
     */
    const definition = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "d1",
          type: "core/text",
          version: 1,
          props: { text: "Composed" },
          styles: { base: { base: { color: "crimson" } } },
        },
        { id: "d2", type: "core/text", version: 1, props: { text: "More" } },
      ],
    };
    componentRead = {
      data: {
        items: [{ id: "header", title: "Header", document: definition }],
        meta: { count: 1, truncated: false },
      },
      pending: false,
      error: null,
      refetch: () => {},
    };
    editorDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "i1",
          type: "nextly/component-instance",
          version: 1,
          props: { componentId: "header" },
        },
      ],
    };
    // The composed node's own colour: the site's looks set colours too.
    const hasColour = () =>
      (
        (
          seen.inspector?.cascade as
            | { entries: { property: string; value: string }[] }
            | undefined
        )?.entries ?? []
      ).some(entry => entry.property === "color" && entry.value === "crimson");

    clientConfig = { limits: { maxNodes: 1 } };
    openEditor();
    expect(seen.inspector?.cascade).toBeDefined();
    expect(hasColour()).toBe(false);
    cleanup();

    clientConfig = undefined;
    openEditor();
    expect(hasColour()).toBe(true);
  });

  it("counts the page's own blocks for Shared styles, not a linked component's", () => {
    /*
     * "3 blocks on this page" counts the page as stored. A class applied
     * inside a linked component's definition is that component's own use,
     * which the site's index counts as a component, so counting it here too
     * would count one block twice.
     */
    const definition = {
      formatVersion: 1,
      kind: "component",
      nodes: [
        {
          id: "d1",
          type: "core/text",
          version: 1,
          props: { text: "Composed" },
          classes: ["hero"],
        },
      ],
    };
    componentRead = {
      data: {
        items: [{ id: "header", title: "Header", document: definition }],
        meta: { count: 1, truncated: false },
      },
      pending: false,
      error: null,
      refetch: () => {},
    };
    editorDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "n1",
          type: "core/text",
          version: 1,
          props: {},
          classes: ["own"],
        },
        {
          id: "i1",
          type: "nextly/component-instance",
          version: 1,
          props: { componentId: "header" },
        },
      ],
    };
    shownPanel = "styles";

    openEditor();

    const blocks = (
      seen.classes as
        | { pageBlocks?: { counts: Map<string, number>; complete: boolean } }
        | undefined
    )?.pageBlocks;
    expect(blocks?.complete).toBe(true);
    expect([...(blocks?.counts ?? new Map()).entries()]).toEqual([["own", 1]]);
  });
});

describe("what the Shared styles tab says a style declares", () => {
  const TRACKER = "https://tracker.example/p.png";

  /** One class in the site config, holding `values` at the base breakpoint. */
  function siteWithClass(
    base: Record<string, unknown>,
    extra: Record<string, Record<string, unknown>> = {},
    breakpoints?: unknown
  ): Record<string, unknown> {
    return {
      classes: [
        {
          id: "c-hero",
          slug: "hero",
          orderIndex: 0,
          styles: { base: { [BASE_BREAKPOINT]: base, ...extra } },
        },
      ],
      ...(breakpoints === undefined ? {} : { breakpoints }),
    };
  }

  /**
   * Open the editor on the Shared styles tab, then draw the real tab with the
   * props the editor gave it, open the style's details and return what they
   * say it declares.
   */
  async function summaryAsDrawn(): Promise<string> {
    shownPanel = "styles";
    openEditor();
    const props = seen.classes as
      | React.ComponentProps<typeof RealSharedStylesPanel>
      | undefined;
    expect(props).toBeDefined();
    cleanup();
    if (props === undefined) return "";
    // Drawn without the routes: what a style declares is read from the
    // library alone.
    render(<RealSharedStylesPanel {...props} access={undefined} />);
    // The details open from the row's ⋯ menu; a click on the row itself
    // opens the style editor.
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More actions for hero" }),
      { button: 0, pointerType: "mouse" }
    );
    const menu = await screen.findByRole("menu");
    fireEvent.click(
      within(menu).getByRole("menuitem", { name: /^Where it’s used/ })
    );
    const details = await screen.findByRole("dialog", { name: "hero" });
    return (
      details.querySelector(".nx-shared-styles__declares")?.parentElement
        ?.textContent ?? ""
    );
  }

  it("does not list a declaration the site's host policy drops", async () => {
    /*
     * The page compile refuses a URL naming a host the site does not load
     * from, so the class writes no `background-image` on the page. A summary
     * compiled without the policy listed it anyway.
     */
    const site = siteWithClass({
      color: "#112233",
      background: { url: TRACKER },
    });

    clientConfig = {
      remotePatterns: [{ hostname: "cdn.example" }],
      siteStyle: site,
    };
    const refused = await summaryAsDrawn();
    // Must-be-found: the summary was drawn, so its silence below means
    // something.
    expect(refused).toContain("color");
    expect(refused).not.toContain("background-image");
    cleanup();

    // Controls: a site allowing the host, and a site stating no policy at all,
    // both keep it. So the case above turns on the policy's verdict, not on the
    // fixture or on a policy merely being present.
    clientConfig = {
      remotePatterns: [{ hostname: "tracker.example" }],
      siteStyle: site,
    };
    expect(await summaryAsDrawn()).toContain("background-image");
    cleanup();

    clientConfig = { siteStyle: site };
    expect(await summaryAsDrawn()).toContain("background-image");
  });

  it("counts styles held under a breakpoint the site defines", async () => {
    /*
     * With no breakpoints to compile against, only the base context is
     * emitted, so a class's styles under a site-defined tier went uncounted
     * and the "more elsewhere" caveat was never shown.
     */
    const extra = { kiosk: { color: "#445566" } };
    clientConfig = {
      siteStyle: siteWithClass({ color: "#112233" }, extra, {
        viewport: [{ id: "kiosk", label: "Kiosk", maxWidth: 1200 }],
        container: [],
      }),
    };
    expect(await summaryAsDrawn()).toContain(
      "and 1 more on other devices and states"
    );
    cleanup();

    // Control: the same class on a site that does not define that tier writes
    // no rule for it, so nothing is counted — the output from before.
    clientConfig = { siteStyle: siteWithClass({ color: "#112233" }, extra) };
    const undefinedTier = await summaryAsDrawn();
    expect(undefinedTier).toContain("color");
    expect(undefinedTier).not.toContain("more on other devices");
  });
});

describe("the page data limit the canvas draws under", () => {
  /**
   * The reads the canvas's draw is granted, from the context it hands the
   * renderer, which every list, image and link on the canvas claims from.
   */
  function canvasReadsGranted(): number {
    const render = seen.canvas?.render as
      | { context?: { queries?: { take(): boolean } } }
      | undefined;
    const queries = render?.context?.queries;
    if (queries === undefined) throw new Error("the canvas has no budget");
    let taken = 0;
    while (queries.take() && taken < 5000) taken += 1;
    return taken;
  }

  it("is the site's own limit, from the client config the meter reads", () => {
    clientConfig = { maxQueries: 20 };
    openEditor();
    expect(canvasReadsGranted()).toBe(20);
    cleanup();

    clientConfig = { maxQueries: 1500 };
    openEditor();
    expect(canvasReadsGranted()).toBe(1500);
  });

  it("has no limit for a site that sets none, sent as null", () => {
    clientConfig = { maxQueries: null };
    openEditor();
    expect(canvasReadsGranted()).toBe(5000);
  });

  it("is the default 500 where the site sets no limit", () => {
    openEditor();
    expect(canvasReadsGranted()).toBe(500);
  });

  it("is the limit the canvas's bindings are read under too", async () => {
    clientConfig = { maxQueries: 20 };
    documentIdentity = { kind: "collection", slug: "posts", documentId: "p1" };
    signedIn = "u-limit";
    editorDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "h",
          type: "core/heading",
          version: 1,
          props: { text: "Fallback", level: "h1" },
          bindings: { text: { $bind: "title" } },
        },
      ],
    };
    routeWrites.length = 0;
    openEditor();
    await waitFor(() =>
      expect(
        routeWrites.find(
          write => (write as { path?: string }).path === "/canvas-bindings"
        )
      ).toMatchObject({ body: { allowance: 20 } })
    );
  });
});
