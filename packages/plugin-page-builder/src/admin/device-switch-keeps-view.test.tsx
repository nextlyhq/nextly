// @vitest-environment jsdom

/**
 * A change of device, through the page builder's real editor: the block
 * stays selected, the right panel is not drawn afresh (its tab is its own
 * state, so a new mount would lose it), and the page is not changed by it,
 * so there is nothing to save and nothing to undo.
 *
 * Built on `selection-top-bar.test`'s stand-ins: the editor and its state are
 * the plugin's real ones, and only the admin's hooks and the panels around
 * the canvas are stood in for. The shell is stood in by one that holds and
 * reports the device it is asked for, as the real one does.
 *
 * @module admin/device-switch-keeps-view.test
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { useForm, type FieldValues } from "react-hook-form";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { clearBlocks, registerBlocks } from "@nextlyhq/blocks-engine";
import { closedDocumentSession } from "../__tests__/closed-document-session";

const DOCUMENT = {
  formatVersion: 1,
  kind: "page",
  nodes: ["alpha", "beta", "gamma"].map(id => ({
    id,
    type: "acme/leaf",
    version: 1,
    props: { text: `${id}'s words` },
  })),
};

interface SeenEditor {
  document: unknown;
  selectedId: string | null;
  canUndo: boolean;
}

const seen: {
  canvas: Record<string, unknown> | undefined;
  inspector: SeenEditor | undefined;
  switcher:
    | {
        onSelect: (breakpoint: string | null) => void;
        selected: string | null;
      }
    | undefined;
  frameWidth: number | undefined;
} = {
  canvas: undefined,
  inspector: undefined,
  switcher: undefined,
  frameWidth: undefined,
};

/** The inspector's mounts, and whether the editor reports work not saved. */
const counted = vi.hoisted(() => ({ inspectorMounts: 0, unsaved: false }));

vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (permission: string) => permission === "update-site-style",
}));

vi.mock("@nextlyhq/builder/shell", async importOriginal => {
  const real = await importOriginal<typeof import("@nextlyhq/builder/shell")>();
  const nothing = (): null => null;
  const passthrough = ({
    children,
  }: {
    children?: React.ReactNode;
  }): React.JSX.Element => <>{children}</>;
  // The real canvas, with the props it was last handed kept, so a case can
  // select through the canvas's own `onSelect` as a click does.
  const Canvas = (
    props: React.ComponentProps<typeof real.Canvas>
  ): React.JSX.Element => {
    seen.canvas = props as unknown as Record<string, unknown>;
    return <real.Canvas {...props} />;
  };
  return {
    ...real,
    /*
     * The shell's own part of a device choice, as the real shell does it
     * (its own tests pin that): hold the device asked for and report it
     * back. The zoom is the real shell's business and is tested there.
     */
    BuilderShell: ({
      topBar,
      topBarCenter,
      topBarEnd,
      inspector,
      children,
      editingBreakpointRequest,
      onEditingBreakpointChange,
    }: Record<
      "topBar" | "topBarCenter" | "topBarEnd" | "inspector" | "children",
      React.ReactNode
    > & {
      editingBreakpointRequest?: { breakpoint: string | null; count: number };
      onEditingBreakpointChange?: (breakpoint: string | null) => void;
    }): React.JSX.Element => {
      const asked = editingBreakpointRequest?.breakpoint;
      const count = editingBreakpointRequest?.count;
      // Once per request, as the real shell applies each count once.
      const handled = React.useRef<number | undefined>(undefined);
      React.useEffect(() => {
        if (count === undefined || handled.current === count) return;
        handled.current = count;
        onEditingBreakpointChange?.(asked ?? null);
      }, [count, asked, onEditingBreakpointChange]);
      return (
        <div>
          <header>
            {topBar}
            {topBarCenter}
            {topBarEnd}
          </header>
          {inspector}
          {children}
        </div>
      );
    },
    BreakpointManager: nothing,
    // The device buttons: the choice the author makes, kept for a case.
    BreakpointSwitcher: (props: {
      onSelect: (breakpoint: string | null) => void;
      selected: string | null;
    }) => {
      seen.switcher = props;
      return null;
    },
    // The inspector's card: the block it was handed, and how often it was
    // mounted, since its tab is its own state and a new mount starts over.
    InspectorPanel: ({ editor }: { editor: SeenEditor }) => {
      seen.inspector = editor;
      React.useEffect(() => {
        counted.inspectorMounts += 1;
      }, []);
      return <p data-testid="inspector-card">{editor.selectedId}</p>;
    },
    Canvas,
    // Passed through, with the width it lays the page out at kept: the
    // canvas renders inside its frame, which jsdom never loads a page into.
    CanvasFrame: ({
      children,
      width,
    }: {
      children?: React.ReactNode;
      width: number;
    }): React.JSX.Element => {
      seen.frameWidth = width;
      return <>{children}</>;
    },
    BlockKeyboardActions: passthrough,
    BlockContextMenu: passthrough,
    BlockToolbar: nothing,
    EditorCommandPalette: nothing,
    DropIndicator: nothing,
    InsertPanel: nothing,
    RepairNotice: nothing,
    LayersPanel: nothing,
    OnboardingChecklist: nothing,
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
    useInlineText: () => ({ onDoubleClick: () => {} }),
  };
});

/** Asking the stored style again, as the editor does after a save. */
const refetchStoredStyle = async () => ({ isError: false });
vi.mock("./site-style-read", () => ({
  useStoredSiteStyle: () => ({
    data: undefined,
    isPending: false,
    error: null,
    refetch: refetchStoredStyle,
  }),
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
  useDocumentOpensIn: () => null,
  PIN_TO_DASHBOARD_ACTION: "pin-to-dashboard",
  useMediaResolver: (
    read => () =>
      read
  )(() => Promise.resolve(null)),
  useMediaSearcher: (
    search => () =>
      search
  )(() => Promise.resolve([])),
  WEB_FONT_FORMATS: (await import("nextly/config")).WEB_FONT_FORMATS,
  usePluginRouteMutation: () => ({
    write: async () => undefined,
    pending: false,
    error: null,
  }),
  MediaPickerDialog: () => null,
  // The image states over the canvas take the media upload; nothing here
  // uploads.
  useUploadMedia: () => ({ mutateAsync: async () => undefined }),
  loadInlineRichTextEditor: () => new Promise<never>(() => {}),
  usePluginClientConfig: () => undefined,
  useDocumentIdentity: () => null,
  // The template's live address, read by the publish question: none here.
  useDocumentValues: () => null,
  useDocumentFieldsOfType: () => null,
  usePublishPartsSection: () => undefined,
  navigateTo: vi.fn(),
  useDocumentLocale: () => null,
  usePluginRoute: () => ({
    data: undefined,
    pending: false,
    error: null,
    refetch: () => {},
  }),
  readPluginRoute: async () => ({ reads: {} }),
  useDocumentCheckpoint: () => ({ schedule: () => {} }),
  useEntryFieldsPanel: () => null,
  // What the editor reports of its work not saved, which the stand-in Save
  // below shows as the admin's does.
  useReportUnsavedWork: (_key: string, hasWork: boolean) => {
    counted.unsaved = hasWork;
  },
  useSuppressAdminChrome: () => {},
  useTrackedWrite: () => () => {},
  useBeforeDocumentAction: () => {},
  useDocumentSession: () => closedDocumentSession(),
  DocumentLanguages: () => null,
  // Save, saying whether there is work to save.
  DocumentSaveAndPublish: () => {
    return (
      <p data-testid="save-state">
        {counted.unsaved ? "Unsaved changes" : "Saved"}
      </p>
    );
  },
  useDocumentLifeStage: () => null,
  useDocumentActions: () => null,
  useDocumentPreview: () => null,
  useCurrentUserId: () => "author-1",
  schemaVersion: () => 1,
  onSchemaChange: () => () => {},
  devicePreferenceStore: () => ({
    read: () => null,
    write: () => {},
    remove: () => {},
  }),
  useDocumentStatus: () => null,
  useDocumentRestore: () => undefined,
  useUpdateSingleDocument: () => ({
    mutateAsync: async () => ({ success: true }),
    isPending: false,
  }),
}));

const { PageBuilderView } = await import("./editor/PageBuilderView");

const BODY_FIELD = { name: "body", type: "blocks" } as never;

function Host(): React.JSX.Element {
  const { control } = useForm<FieldValues>({
    defaultValues: { title: "About us", body: DOCUMENT },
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

/** Selects `id` through the canvas's own `onSelect`, as a click on it does. */
function select(id: string): void {
  const onSelect = seen.canvas?.onSelect as
    | ((id: string, mode: string) => void)
    | undefined;
  if (onSelect === undefined) throw new Error("the canvas was not drawn");
  act(() => {
    onSelect(id, "replace");
  });
}

/** Chooses a device from the device buttons, as a press on one does. */
function chooseDevice(breakpoint: string | null): void {
  const switcher = seen.switcher;
  if (switcher === undefined) throw new Error("no device buttons drawn");
  act(() => {
    switcher.onSelect(breakpoint);
  });
}

beforeAll(() => {
  clearBlocks();
  registerBlocks(
    [
      {
        name: "acme/leaf",
        version: 1,
        description: "A block.",
        props: { text: { type: "text", label: "Text" } },
        example: { props: { text: "" } },
        render: () => <p>leaf</p>,
      },
    ] as never,
    { source: "device-switch-keeps-view-test" }
  );
});
afterAll(clearBlocks);

beforeEach(() => {
  seen.canvas = undefined;
  seen.inspector = undefined;
  seen.switcher = undefined;
  seen.frameWidth = undefined;
  counted.inspectorMounts = 0;
  counted.unsaved = false;
});
afterEach(cleanup);

describe("a change of device", () => {
  it("keeps the selected block and the right panel, and changes nothing on the page", async () => {
    await act(async () => {
      render(<Host />);
    });
    select("beta");
    const document = seen.inspector?.document;
    const mounts = counted.inspectorMounts;
    const desktop = seen.frameWidth;
    const base = seen.switcher?.selected ?? null;

    chooseDevice("tablet");

    // The control: the device did change, so the canvas was laid out again.
    expect(seen.switcher?.selected).toBe("tablet");
    expect(seen.frameWidth).not.toBe(desktop);
    expect(seen.canvas?.selectedId).toBe("beta");
    expect(screen.getByTestId("inspector-card").textContent).toBe("beta");
    expect(counted.inspectorMounts).toBe(mounts);
    // Not an edit: the same document, no step to undo, nothing to save.
    expect(seen.inspector?.document).toBe(document);
    expect(seen.inspector?.canUndo).toBe(false);
    expect(counted.unsaved).toBe(false);
    expect(screen.getByTestId("save-state").textContent).toBe("Saved");

    chooseDevice(base);

    expect(seen.switcher?.selected).toBe(base);
    expect(seen.frameWidth).toBe(desktop);
    expect(seen.canvas?.selectedId).toBe("beta");
    expect(counted.inspectorMounts).toBe(mounts);
    expect(seen.inspector?.canUndo).toBe(false);
    expect(counted.unsaved).toBe(false);
  });
});
