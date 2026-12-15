// @vitest-environment jsdom

/**
 * What the open editor tells the entry form it sits over.
 *
 * The editor keeps its document to itself until the author leaves, so the form
 * learns about the work in it through three side channels instead: a report
 * that unsaved work exists (which the navigation guard and the save shortcut
 * read), a recovery point holding the WHOLE document with the live layout in
 * it, and a request that the admin hide its own chrome while the editor has the
 * window. Leaving then hands the edited document back as the field's value.
 *
 * Every other suite here stubs those three channels to do nothing, so none of
 * them would notice a channel going quiet or being fed the wrong value. This
 * file records what each channel is told, at rest, at opening and after an
 * edit.
 *
 * The editor's own state is replaced with a small stateful stand-in, because
 * the subject is what this host does when the document CHANGES. Producing a
 * change through the real canvas would need the whole surface, and the change
 * would still be observed here.
 *
 * @module admin/BlocksField.hostCommit.test
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import * as React from "react";
import { flushSync } from "react-dom";
import {
  useForm,
  useWatch,
  type Control,
  type FieldValues,
} from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closedDocumentSession } from "../__tests__/closed-document-session";

/** Each unsaved-work report, as the key it was made under and its value. */
const reports: { key: string; hasWork: boolean }[] = [];

/** Each recovery point the editor handed the form, in render order. */
const snapshots: unknown[] = [];

/** How many times a recovery point was asked to be written. */
let scheduled = 0;

/** Each request to hide the admin's chrome. */
const chromeRequests: { layers: readonly string[]; canExit: boolean }[] = [];

/** The value the field has written back to the form. */
let saved: unknown;

/**
 * The document an open inline passage would produce once written, or `null`
 * when no passage is open. Each commit hands out a NEW copy, as a real write
 * does, so two commits are two values the form can be seen to take.
 */
let passage: BlockDocument | null = null;

/** Replaces the open editor's document, as one undoable edit would. */
let edit: ((next: BlockDocument) => void) | undefined;

/**
 * The document a panel field's draft makes once written, or `null` while no
 * field holds one: the field writes it when it is left, or when a store
 * finishes it first.
 */
let fieldDraft: BlockDocument | null = null;
const draftListeners = new Set<() => void>();
function subscribeDraft(listener: () => void): () => void {
  draftListeners.add(listener);
  return () => draftListeners.delete(listener);
}
/** A panel field holds `next` as its draft, typed and not yet written. */
function holdDraft(next: BlockDocument): void {
  act(() => {
    fieldDraft = next;
    for (const listener of draftListeners) listener();
  });
}

/** Takes the open editor's last edit back, one step down its history. */
let undoEdit: (() => void) | undefined;

/**
 * What runs before a store, as the editor that hosts the field calls it, and
 * when the document was last stored, as the host reports it. A store is the
 * one followed by the other.
 */
let beforeStore: (() => void) | undefined;
/**
 * Every mounted caller's handler, as the admin keeps them: each runs before a
 * store, not only the one that registered last.
 */
const storeHandlers = new Set<() => void>();
let storedAt: Date | null = null;
const storeListeners = new Set<() => void>();
let documentActions: { storedAt: Date | null } | null = null;
/** The host announcing a store that succeeded: a new `storedAt`. */
function announceStore(): void {
  act(() => {
    storedAt = new Date();
    documentActions = { storedAt };
    for (const listener of storeListeners) listener();
  });
}
function store(): void {
  act(() => beforeStore?.());
  announceStore();
}

/**
 * What the form held for the field each time the view was asked to leave, read
 * at that moment rather than after the render that follows it.
 */
const heldAtExit: unknown[] = [];

/** The page's Details as the admin offers it, where a case shows it. */
const details: { current: { shown: boolean; show: () => void } | null } = {
  current: null,
};

// The editor asks the session's grants for shared styles; this file is not
// about them, so the author holds the right to change the site's design.
vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (permission: string) => permission === "update-site-style",
}));

vi.mock("@nextlyhq/builder/shell", async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  const nothing = (): null => null;
  const passthrough = ({
    children,
  }: {
    children?: React.ReactNode;
  }): React.JSX.Element => <>{children}</>;
  return {
    ...real,
    // The exit, behind a button a test can press. Asserting on the handler
    // prop instead would pass on a shell that never rendered a way out.
    BuilderShell: ({
      onExit,
      children,
    }: {
      onExit?: () => void;
      children?: React.ReactNode;
    }): React.JSX.Element => (
      <div>
        <button type="button" onClick={onExit}>
          Leave editor
        </button>
        {children}
      </div>
    ),
    BreakpointManager: nothing,
    BreakpointSwitcher: nothing,
    InspectorPanel: nothing,
    Canvas: nothing,
    BlockKeyboardActions: passthrough,
    BlockContextMenu: passthrough,
    BlockToolbar: nothing,
    EditorCommandPalette: nothing,
    DropIndicator: nothing,
    InsertPanel: nothing,
    RepairNotice: nothing,
    LayersPanel: nothing,
    TokensPanel: nothing,
    OnboardingChecklist: nothing,
    SelectionBreadcrumb: nothing,
    SpacingOverlay: nothing,
    useBuilderChecklist: () => ({
      visible: false,
      steps: [],
      dismiss: () => {},
    }),
    useCanvasDrag: () => ({
      handlers: {},
      target: null,
      draggingId: null,
      draggingBlockName: null,
    }),
    /*
     * Stateful, so an edit is a NEW document object and a deeper history —
     * the two facts the host reads. A fixed document would leave every channel
     * reporting its opening state whatever the host did with a change.
     */
    useEditorState: ({
      initialDocument,
    }: {
      initialDocument: BlockDocument;
    }) => {
      const [document, setDocument] = React.useState(initialDocument);
      const [undoDepth, setUndoDepth] = React.useState(0);
      edit = next => {
        setDocument(next);
        setUndoDepth(depth => depth + 1);
      };
      undoEdit = () => {
        setUndoDepth(depth => depth - 1);
      };
      return {
        document,
        selectedId: null,
        selection: { ids: [], primary: null },
        apply: () => null,
        applyAll: () => null,
        select: () => {},
        undo: () => {},
        redo: () => {},
        canUndo: undoDepth > 0,
        canRedo: false,
        undoDepth,
      };
    },
    /*
     * The builder's field edit, as the host reads it: a draft held while
     * `fieldDraft` is set, and finishing it writes it as the field's blur
     * does, drawn by the time the call returns.
     */
    useFieldDraftHeld: () =>
      React.useSyncExternalStore(subscribeDraft, () => fieldDraft !== null),
    finishFieldEdit: () => {
      const draft = fieldDraft;
      if (draft === null) return;
      flushSync(() => {
        fieldDraft = null;
        for (const listener of draftListeners) listener();
        edit?.(draft);
      });
    },
    useInlineEditing: () => ({
      editing: passage === null ? null : { id: "h1" },
      editingRich: null,
      begin: () => false,
      commit: () =>
        passage === null
          ? { status: "unchanged" }
          : { status: "written", document: { ...passage } },
      cancel: () => {},
      onDoubleClick: () => {},
    }),
  };
});

/** What the editor's publish question was last asked to judge. */
let offered: { documents: () => readonly unknown[] } | undefined;

/** A second blocks field on the form, which the editor does not draw. */
const SIDEBAR = { formatVersion: 1, kind: "page", nodes: [] };

// The question before a publish registers a before-action of its own, which
// this harness would take for the host commit's; it has its own tests. What
// it is asked about is kept, and the form's blocks fields are this one and
// a sidebar, as the admin reads them from the form.
vi.mock("./publish-offer", () => ({
  usePublishOffer: (input: { documents: () => readonly unknown[] }) => {
    offered = input;
    return null;
  },
  useBlocksDocuments:
    () =>
    (except?: string): unknown[] =>
      [
        { path: "body", value: "the form's stale copy of the body" },
        { path: "sidebar", value: SIDEBAR },
      ]
        .filter(field => field.path !== except)
        .map(field => field.value),
  useFormPublishOffer: () => null,
  usePublishQuestion: () => ({ offer: () => Promise.resolve(), dialog: null }),
  // Page checks asks which parts aren't published; answered as unknown, so
  // it lists none and these tests stay on what they test.
  askReadiness: async () => null,
}));
vi.mock("./removal-hold-client", () => ({
  useRemovalHold: () => null,
  useRemovalQuestion: () => ({ hold: () => Promise.resolve(), dialog: null }),
}));

/** Asking the stored style again, as the editor does after a save. */
const refetchStoredStyle = async () => ({ isError: false });
// The stored site style arrives through the editor's one read, the plugin's
// route; that read's request is asserted in `site-style-read.test`.
vi.mock("./site-style-read", () => ({
  useStoredSiteStyle: () => ({
    data: undefined,
    isPending: false,
    error: null,
    refetch: refetchStoredStyle,
  }),
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async () => ({
  // The page's Details, where a case shows it; none otherwise.
  useDocumentDetails: () => details.current,
  // The site's environment in the editor's bar: the admin's own, tested
  // beside it, and nothing here.
  EnvironmentBarMark: () => null,
  // The empty page's starter pages read, offering none: no case here starts
  // a page from one.
  readPluginRoute: async () => ({ items: [] }),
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
  // The media library, drawn as nothing: these cases never open it.
  MediaPickerDialog: () => null,
  // The media library's upload, which an Image's empty state offers: these
  // cases upload nothing.
  useUploadMedia: () => ({ mutateAsync: () => new Promise<never>(() => {}) }),
  loadInlineRichTextEditor: () => new Promise<never>(() => {}),
  // No preview here: the surrounding editor offers none.
  useDocumentPreview: () => null,
  // No one signed in: the editor keeps no preferences.
  useCurrentUserId: () => null,
  usePluginClientConfig: () => undefined,
  useDocumentIdentity: () => null,
  navigateTo: vi.fn(),
  // The field's address as the admin gives it outside repeaters: its form
  // path. No case here draws a field inside a repeater's row.
  useFieldAddress: (_control: unknown, path: string) => ({ address: path }),
  useDocumentLocale: () => null,
  // Every plugin read answers with nothing: a site with no stored style, no
  // components and no patterns, which none of these cases is about.
  usePluginRoute: () => ({
    data: undefined,
    pending: false,
    error: null,
    refetch: () => {},
  }),
  usePluginRouteMutation: () => ({
    write: async () => ({ message: "", item: {} }),
    pending: false,
    error: null,
  }),
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  validationIssues: () => [],
  useDocumentCheckpoint: ({ snapshot }: { snapshot: unknown }) => {
    snapshots.push(snapshot);
    return {
      schedule: () => {
        scheduled += 1;
      },
    };
  },
  useEntryFieldsPanel: () => null,
  useReportUnsavedWork: (key: string, hasWork: boolean) => {
    reports.push({ key, hasWork });
  },
  useSuppressAdminChrome: (request: {
    layers: readonly string[];
    canExit: boolean;
  }) => {
    chromeRequests.push(request);
  },
  // The form's storing gate, which site style writes are tracked with.
  useTrackedWrite: () => () => {},
  // The session a header edited in place opens; none is opened here.
  useDocumentSession: () => closedDocumentSession(),
  useBeforeDocumentAction: (handler: () => void) => {
    const latest = React.useRef(handler);
    React.useEffect(() => {
      latest.current = handler;
    });
    React.useEffect(() => {
      const run = (): void => latest.current();
      storeHandlers.add(run);
      return () => {
        storeHandlers.delete(run);
      };
    }, []);
    beforeStore = () => {
      for (const run of storeHandlers) run();
    };
  },
  // The header's controls the bar places; drawn by the admin, not here.
  DocumentLanguages: () => null,
  DocumentSaveAndPublish: () => null,
  useDocumentLifeStage: () => null,
  useDocumentActions: () =>
    React.useSyncExternalStore(
      listener => {
        storeListeners.add(listener);
        return () => storeListeners.delete(listener);
      },
      () => documentActions
    ),
  useDocumentStatus: () => null,
  // The editor registers its restore; nothing here offers one.
  useDocumentRestore: () => undefined,
  useUpdateSingleDocument: () => ({
    mutateAsync: async () => ({ success: true }),
    isPending: false,
  }),
}));

// Imported after the mocks, which is what makes them take effect.
const { BlocksField } = await import("./BlocksField");
const { PageBuilderView } = await import("./editor/PageBuilderView");

/**
 * The blocks field's declaration, as the admin hands it to the view. Typed at
 * the boundary because `FieldConfig` is the closed union of the built-in
 * shapes, and a contributed type such as `blocks` has no arm in it.
 */
const BODY_FIELD = { name: "body", type: "blocks" } as never;

/** A document distinct from the opening one, so a stale hand-back shows. */
const EDITED: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [{ id: "h1", type: "core/heading", props: { text: "Edited" } }],
} as BlockDocument;

/** The page once an open passage is written into it. */
const PASSAGE: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    { id: "h1", type: "core/heading", props: { text: "Typed in place" } },
  ],
} as BlockDocument;

/** Watches what the field writes back, which is what a save persists. */
function Saved({
  control,
}: {
  control: Control<FieldValues>;
}): React.JSX.Element | null {
  saved = useWatch({ control, name: "body" });
  return null;
}

/** The entry's form, which every case here starts from. */
function useEntryForm() {
  return useForm<FieldValues>({
    defaultValues: { title: "About us", body: undefined },
  });
}

/** The edit form with the blocks field at rest in it. */
function FieldHost(): React.JSX.Element {
  const { control } = useEntryForm();
  return (
    <>
      <BlocksField name="body" control={control} />
      <Saved control={control} />
    </>
  );
}

/**
 * The builder's document view over the same form. Its `exit` records what the
 * form held when it was called, so a case can tell a hand-back that happened
 * before leaving from one that never happened.
 */
function ViewHost({
  initial,
}: {
  /** Work the form already holds for the field, unsaved, as the view opens. */
  initial?: BlockDocument;
} = {}): React.JSX.Element {
  const { control, getValues, setValue } = useEntryForm();
  // Set once, before the view's first read, as a form left dirty holds it.
  const [seeded] = React.useState(() => {
    if (initial !== undefined) setValue("body", initial, { shouldDirty: true });
    return true;
  });
  void seeded;
  return (
    <>
      <PageBuilderView
        control={control}
        field={BODY_FIELD}
        readOnly={false}
        exit={() => {
          heldAtExit.push(getValues("body"));
        }}
      />
      <Saved control={control} />
    </>
  );
}

/** Mount the builder's view, which opens the editor. */
function openEditor(): void {
  render(<ViewHost />);
}

function editDocument(): void {
  act(() => edit?.(EDITED));
}

beforeEach(() => {
  reports.length = 0;
  snapshots.length = 0;
  scheduled = 0;
  chromeRequests.length = 0;
  saved = undefined;
  edit = undefined;
  fieldDraft = null;
  draftListeners.clear();
  passage = null;
  heldAtExit.length = 0;
  details.current = null;
  undoEdit = undefined;
  beforeStore = undefined;
  storedAt = null;
  documentActions = null;
  storeListeners.clear();
});

afterEach(() => {
  cleanup();
});

describe("at rest", () => {
  it("tells the form nothing while the editor is closed", () => {
    render(<FieldHost />);

    // The field renders on every entry form holding a blocks field, open or
    // not; a channel driven from it would hide the admin's navigation and
    // claim unsaved work for every one of those forms.
    expect(reports).toEqual([]);
    expect(snapshots).toEqual([]);
    expect(chromeRequests).toEqual([]);
  });
});

describe("the unsaved-work report", () => {
  it("reports no work under the field's own key when the editor opens", () => {
    openEditor();

    expect(reports.length).toBeGreaterThan(0);
    expect(reports.every(report => report.key === "blocks:body")).toBe(true);
    expect(reports.at(-1)?.hasWork).toBe(false);
  });

  it("reports under a row's address, which stays the same when the row moves", () => {
    // Inside a repeater's row the form path follows the row to its new
    // position while the editor stays open; a key taken from the path would
    // leave the old one reported, with nothing left to retract it.
    function RowHost({ at }: { at: number }): React.JSX.Element {
      const { control } = useForm<FieldValues>({
        defaultValues: { sections: [{ id: "r0" }, { id: "r1" }] },
      });
      return (
        <PageBuilderView
          control={control}
          field={BODY_FIELD}
          readOnly={false}
          exit={() => undefined}
          fieldPath={`sections.${at}.body`}
          fieldAddress="sections.r1.body"
        />
      );
    }
    const view = render(<RowHost at={1} />);
    editDocument();
    view.rerender(<RowHost at={0} />);

    expect(reports.length).toBeGreaterThan(0);
    expect(new Set(reports.map(report => report.key))).toEqual(
      new Set(["blocks:sections.r1.body"])
    );
  });

  it("reports work once the document has been edited", () => {
    openEditor();
    editDocument();

    // The control for the case above: a report pinned to `false` passes it.
    expect(reports.at(-1)).toEqual({ key: "blocks:body", hasWork: true });
  });

  it("reports no work once the edited document is stored", () => {
    openEditor();
    editDocument();
    store();

    // Saved: the page says so, Save is not offered for it, leaving does not warn.
    expect(reports.at(-1)).toEqual({ key: "blocks:body", hasWork: false });
  });

  it("reports work again for an edit made after the store", () => {
    openEditor();
    editDocument();
    store();
    act(() => edit?.({ ...EDITED }));

    expect(reports.at(-1)?.hasWork).toBe(true);
  });

  it("reports work after an undo below what was stored and a new edit", () => {
    openEditor();
    editDocument();
    store();
    // Back below the stored page and on along another path: the history is as
    // deep as it was when stored, and the page is not the stored one.
    act(() => undoEdit?.());
    act(() => edit?.({ ...EDITED }));

    expect(reports.at(-1)?.hasWork).toBe(true);
  });

  it("still reports work an edit made during the store added", () => {
    openEditor();
    editDocument();
    // The store commits the edited page, and the author edits again before
    // it is answered: the second edit is not in what was stored.
    act(() => beforeStore?.());
    act(() => edit?.({ ...EDITED }));
    announceStore();

    expect(reports.at(-1)?.hasWork).toBe(true);
  });
});

describe("the recovery point", () => {
  it("asks for none for the document the editor opened with", () => {
    openEditor();

    // That document is what the server already holds; recording it would
    // offer the author their own unmodified page as unsaved changes.
    expect(scheduled).toBe(0);
  });

  it("asks for one after an edit, holding the whole document with the live layout", () => {
    openEditor();
    editDocument();

    expect(scheduled).toBeGreaterThan(0);
    // The WHOLE document, because restoring one replaces every value: a
    // snapshot of the layout alone would restore and blank the title.
    expect(snapshots.at(-1)).toEqual({ title: "About us", body: EDITED });
  });
});

describe("the admin's chrome", () => {
  it("is asked to step aside, with a way back, while the editor is open", () => {
    openEditor();

    expect(chromeRequests.at(-1)).toEqual({
      layers: [
        "primaryRail",
        "subSidebar",
        "documentSidebar",
        "header",
        "pageFrame",
      ],
      canExit: true,
    });
  });
});

describe("leaving", () => {
  it("hands the EDITED document back to the form, then leaves", () => {
    openEditor();
    editDocument();
    fireEvent.click(screen.getByRole("button", { name: "Leave editor" }));

    // The edited content, compared by value because the form stores a copy of
    // what it is handed. The opening document is an empty page, so a host
    // that handed that one back would still write a page-shaped value — and
    // fail here on the missing heading.
    expect(saved).toEqual(EDITED);
    // Left exactly once, with the edited document already in the form at that
    // moment: the hand-back is part of leaving, and the edit form the view
    // returns to draws the field from what the form holds.
    expect(heldAtExit).toEqual([EDITED]);
  });
});

describe("a panel field holding a draft", () => {
  /** The page once the draft a panel field holds is written into it. */
  const DRAFTED: BlockDocument = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      { id: "h1", type: "core/heading", props: { text: "Typed in the panel" } },
    ],
  } as BlockDocument;

  it("reports work from the draft's first keystroke, before the field is left", () => {
    openEditor();
    holdDraft(DRAFTED);

    expect(reports.at(-1)).toEqual({ key: "blocks:body", hasWork: true });
  });

  it("stores the draft when the page is stored with focus still in the field", () => {
    openEditor();
    holdDraft(DRAFTED);
    // The handlers the editor registered through `useBeforeDocumentAction`,
    // run as the admin's Save runs them before every store: the Save
    // button's and the Save shortcut's alike, Command+S on a Mac among them
    // (`DocumentSaveShortcuts.mac.test` in the admin drives that binding and
    // the real hook). Here the hook is this file's stand-in, which keeps
    // what the editor registers: the admin exports no document actions host
    // a plugin test could mount the real hook inside.
    expect(storeHandlers.size).toBeGreaterThan(0);
    store();

    expect(saved).toEqual(DRAFTED);
    expect(reports.at(-1)).toEqual({ key: "blocks:body", hasWork: false });
  });

  it("hands the draft to the form when the author leaves from the field", () => {
    openEditor();
    holdDraft(DRAFTED);
    fireEvent.click(screen.getByRole("button", { name: "Leave editor" }));

    expect(saved).toEqual(DRAFTED);
    expect(heldAtExit).toEqual([DRAFTED]);
  });
});

describe("a colleague taking the document over", () => {
  /** Every distinct value the field took, so a commit can be counted. */
  const values: unknown[] = [];

  function Commits({ control }: { control: Control<FieldValues> }): null {
    const value = useWatch({ control, name: "body" });
    React.useEffect(() => {
      if (value !== undefined) values.push(value);
    }, [value]);
    return null;
  }

  /** The view, with the lock's read-only state as the host would hand it. */
  function TakeoverHost({
    readOnly,
    showView = true,
  }: {
    readOnly: boolean;
    showView?: boolean;
  }): React.JSX.Element {
    const { control, getValues } = useEntryForm();
    return (
      <>
        {showView ? (
          <PageBuilderView
            control={control}
            field={BODY_FIELD}
            readOnly={readOnly}
            exit={() => {
              heldAtExit.push(getValues("body"));
            }}
          />
        ) : null}
        <Saved control={control} />
        <Commits control={control} />
      </>
    );
  }

  beforeEach(() => {
    values.length = 0;
  });

  it("keeps the author's edits in the form when the view goes read-only", async () => {
    const { rerender, container } = render(<TakeoverHost readOnly={false} />);
    editDocument();

    rerender(<TakeoverHost readOnly />);

    // The banner says the unsaved changes are still here: the editor that
    // held them is gone, so the form now does.
    expect(saved).toEqual(EDITED);
    // And the read-only page SHOWS them. The hand-over lands as the editor
    // unmounts, after the page that replaces it has read the field, so a page
    // drawn in the same commit showed the work from before it while the form
    // held the edit: the screen contradicting the banner above it.
    // Read by what the card says: the page from before the edit was empty,
    // which the card says in words of its own, and the edit holds a block, so
    // the card offers its preview instead.
    await waitFor(() =>
      expect(container.textContent).toMatch(/Sections \(\d+\)/)
    );
    expect(container.textContent).not.toContain("Nothing here yet");
    // Into this browser\'s form only. Nothing left the editor through its
    // exit, and nothing here saves.
    expect(heldAtExit).toEqual([]);
  });

  it("keeps an open passage in the form when the view goes read-only", () => {
    // The author is typing in place when the document is taken over. Their
    // words live in the passage until it is written, so the hand-over writes
    // it first: the banner promises the changes are still here.
    passage = PASSAGE;
    const { rerender } = render(<TakeoverHost readOnly={false} />);

    rerender(<TakeoverHost readOnly />);

    expect(saved).toEqual(PASSAGE);
  });

  it("commits nothing when nothing was edited", () => {
    const { rerender } = render(<TakeoverHost readOnly={false} />);
    rerender(<TakeoverHost readOnly />);
    expect(saved).toBeUndefined();
    expect(values).toEqual([]);
  });

  it("commits once, and not again when the editor comes back and goes", () => {
    const { rerender } = render(<TakeoverHost readOnly={false} />);
    editDocument();
    rerender(<TakeoverHost readOnly />);
    // Taken back: the editor reopens from the form, which holds the edit, and
    // has nothing of its own to commit when it goes again.
    rerender(<TakeoverHost readOnly={false} />);
    rerender(<TakeoverHost readOnly />);
    expect(values).toHaveLength(1);
    expect(saved).toEqual(EDITED);
  });

  it("commits once when the author leaves and the view then goes", () => {
    // The exit already handed the document over; the unmount that follows
    // it, when the admin returns to the form, has nothing left to hand.
    const { rerender } = render(<TakeoverHost readOnly={false} />);
    editDocument();
    fireEvent.click(screen.getByRole("button", { name: "Leave editor" }));
    rerender(<TakeoverHost readOnly={false} showView={false} />);
    expect(values).toHaveLength(1);
  });

  it("commits once when the author leaves with a passage open and the view then goes", () => {
    // Counted by value: each write of the passage is a new document, so a
    // second hand-over on the unmount would be a second value here.
    passage = PASSAGE;
    const { rerender } = render(<TakeoverHost readOnly={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Leave editor" }));
    rerender(<TakeoverHost readOnly={false} showView={false} />);
    expect(values).toHaveLength(1);
    expect(saved).toEqual(PASSAGE);
  });

  it("asks for no recovery write of its own when the page goes away", () => {
    const { rerender } = render(<TakeoverHost readOnly={false} />);
    editDocument();
    const before = scheduled;
    rerender(<TakeoverHost readOnly={false} showView={false} />);
    // Leaving discards what the author chose to discard: the commit lands in
    // a form that persists nothing, and asks the server for nothing.
    expect(scheduled).toBe(before);
    expect(heldAtExit).toEqual([]);
  });
});

describe("the question asked before a publish", () => {
  it("judges every blocks field the form stores, not only the one the editor draws", () => {
    openEditor();
    editDocument();
    act(() => beforeStore?.());

    // The edited document as stored, then the field the full-screen editor
    // leaves undrawn: a component only it places is still asked about.
    expect(offered?.documents()).toEqual([EDITED, SIDEBAR]);
  });
});

describe("the page's Details beside the editor", () => {
  it("hands the edited page to the form as Details shows, without leaving", () => {
    const { rerender } = render(<ViewHost />);
    editDocument();
    details.current = { shown: true, show: () => {} };
    rerender(<ViewHost />);

    expect(saved).toEqual(EDITED);
    expect(heldAtExit).toEqual([]);
  });

  it("puts back what the form held before the hand-over once the work handed over is undone", () => {
    const { rerender } = render(<ViewHost />);
    editDocument();
    details.current = { shown: true, show: () => {} };
    rerender(<ViewHost />);
    expect(saved).toEqual(EDITED);
    details.current = { shown: false, show: () => {} };
    rerender(<ViewHost />);

    // Undone on the canvas, back to the page as stored: the form no longer
    // holds the edit, so leaving keeps nothing the author took back.
    act(() => undoEdit?.());
    expect(saved).toBeUndefined();
  });

  it("keeps work the form held from before the editor opened, once a later edit handed over is undone", () => {
    // Blocks edited, the form opened, and the builder opened again without
    // saving: the form holds work the server has not stored.
    const EARLIER: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [{ id: "e1", type: "core/heading", props: { text: "Earlier" } }],
    } as BlockDocument;
    const { rerender } = render(<ViewHost initial={EARLIER} />);
    editDocument();
    details.current = { shown: true, show: () => {} };
    rerender(<ViewHost initial={EARLIER} />);
    expect(saved).toEqual(EDITED);

    act(() => undoEdit?.());
    expect(saved).toEqual(EARLIER);
  });

  it("leaves a stored hand-over in the form: a store is not an undo", () => {
    const { rerender } = render(<ViewHost />);
    editDocument();
    details.current = { shown: true, show: () => {} };
    rerender(<ViewHost />);
    store();
    expect(saved).toEqual(EDITED);
  });
});
