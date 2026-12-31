// @vitest-environment jsdom

/**
 * Whether the save-as-pattern verb actually reaches the form.
 *
 * `SavePatternDialog.test` exercises the form and `save-pattern-client.test`
 * the write, and every one of their assertions passes with the two never
 * connected — a verb wired to nothing, or a dialog nothing mounts. An author
 * would press Save as pattern and see the editor do nothing at all.
 *
 * This is the assertion that fails when either half is missing: the verb is
 * supplied to the chain that publishes it, and running it puts the form on
 * screen.
 *
 * The builder shell is replaced with recorders rather than rendered, as the
 * sibling files do and for their reason: what is under test is which props this
 * component passes, and the real shell needs a canvas, a registry and a
 * measured DOM to draw one button.
 *
 * @module admin/BlocksField.savePattern.test
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { useForm, type FieldValues } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closedDocumentSession } from "../__tests__/closed-document-session";

/** The verb the editor published, as the chain was handed it. */
let offeredVerb: (() => void) | undefined;

/** What the route reports failed AFTER the row committed, for the test in hand. */
let saveWarnings: unknown[] = [];

/** What the canonical warning presenter was handed. */
const reported: {
  message: string;
  warnings: readonly { severity: string }[];
}[] = [];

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
    /*
      Stands in for the shell, but keeps the ONE thing below it depends on: the
      real shell provides the shortcut context, and the verbs provider reads it.
      A plain div here fails with "useShortcuts must be called inside a
      ShortcutProvider" — a failure about the harness rather than the subject.
    */
    BuilderShell: ({
      children,
    }: {
      children?: React.ReactNode;
    }): React.JSX.Element => (
      <ShortcutProvider>
        <div>{children}</div>
      </ShortcutProvider>
    ),
    /*
      The REAL provider, wrapped to record what it was handed. Replacing it
      outright would remove the context the palette and the context menu read,
      so the case would fail for a reason that is not the verb — and, worse, a
      recorder that never published the verb could not tell a verb that reaches
      the chain from one that merely reaches this mock.
    */
    BlockKeyboardActions: (props: {
      children?: React.ReactNode;
      onSaveAsPattern?: () => void;
    }): React.JSX.Element => {
      offeredVerb = props.onSaveAsPattern;
      const Real = real.BlockKeyboardActions as React.ComponentType<
        typeof props
      >;
      return <Real {...props} />;
    },
    BlockToolbar: nothing,
    BreakpointManager: nothing,
    BreakpointSwitcher: nothing,
    InspectorPanel: nothing,
    InsertPanel: nothing,
    LayersPanel: nothing,
    TokensStudio: nothing,
    BlockContextMenu: passthrough,
  };
});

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
  // No second view of the page: the editor draws no Details.
  useDocumentDetails: () => null,
  // No history offered here: the editor draws no History.
  useDocumentViewHistory: () => null,
  DocumentHistoryPanel: () => null,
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
  usePluginClientConfig: () => ({}),
  // No document around the field: the state every case here was written
  // against, and the one that offers every component.
  useDocumentIdentity: () => null,
  // The template's live address, read by the publish question: none here.
  useDocumentValues: () => null,
  useDocumentFieldsOfType: () => null,
  usePublishPartsSection: () => undefined,
  navigateTo: vi.fn(),
  // Nor a language the field could know: the component read asks for the
  // app default.
  useDocumentLocale: () => null,
  usePluginRoute: () => ({
    data: undefined,
    pending: false,
    error: null,
    refetch: () => {},
  }),
  // The write the form makes. Never called by these cases — they stop at the
  // form appearing — but the module the form imports resolves it at load, so a
  // mock that omitted it would fail the import rather than the assertion.
  usePluginRouteMutation: () => ({
    write: async () => ({
      message: "Saved section created.",
      item: { id: "p1" },
      ...(saveWarnings.length === 0 ? {} : { warnings: saveWarnings }),
    }),
    pending: false,
    error: null,
  }),
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  useDocumentCheckpoint: () => ({ schedule: () => {} }),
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
  // No preview here: the top bar's Preview draws nothing.
  useDocumentPreview: () => null,
  // No one signed in: the editor keeps no preferences.
  useCurrentUserId: () => null,
  useDocumentStatus: () => null,
  // The editor registers its restore; nothing here offers one.
  useDocumentRestore: () => undefined,
  validationIssues: () => [],
  /*
   * The admin's canonical mutation-warning toast, which the form reports a
   * committed-but-partly-failed save through. Recorded rather than stubbed to
   * nothing: what it is CALLED with is the assertion — the array carries
   * failures and advisories, and one message for both would report a
   * successful notice as a failure.
   */
  toastMutationResult: (
    message: string,
    warnings: readonly { severity: string }[] | undefined
  ) => {
    reported.push({ message, warnings: warnings ?? [] });
  },
  useUpdateSingleDocument: () => ({
    mutateAsync: async () => ({ success: true }),
    isPending: false,
  }),
}));

const { PageBuilderView } = await import("./editor/PageBuilderView");

/**
 * The blocks field's declaration, as the admin hands it to the view. Typed at
 * the boundary because `FieldConfig` is the closed union of the built-in
 * shapes, and a contributed type such as `blocks` has no arm in it.
 */
const BODY_FIELD = { name: "body", type: "blocks" } as never;

/** The builder's document view, open on the form's `body` field. */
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

function openEditor(): void {
  render(<Host />);
}

beforeEach(() => {
  offeredVerb = undefined;
  saveWarnings = [];
  reported.length = 0;
});

afterEach(cleanup);

describe("reaching the save-as-pattern form", () => {
  it("publishes the verb to the chain every surface reads", () => {
    // Supplied rather than omitted. The chain requires it, so an editor that
    // passed nothing would not compile — but one that passed a function doing
    // nothing would, and that is what this separates.
    openEditor();

    expect(typeof offeredVerb).toBe("function");
  });

  it("shows no form until the verb is run", () => {
    // The control. Without it, a dialog rendered unconditionally would satisfy
    // the case below while putting a modal in front of every author who opened
    // the editor.
    openEditor();

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("puts the form on screen when the verb runs", () => {
    openEditor();

    React.act(() => {
      offeredVerb?.();
    });

    expect(
      screen.getByRole("heading", { name: /save as section/i })
    ).toBeTruthy();
  });

  it("takes the form away again when it is dismissed", () => {
    // The form is mounted only while it is up, which is what keeps the library
    // read — the one that supplies its category suggestions — from running on
    // every editor mount.
    openEditor();
    React.act(() => {
      offeredVerb?.();
    });

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(
      screen.queryByRole("heading", { name: /save as section/i })
    ).toBeNull();
  });
});

describe("a save that committed and then partly failed", () => {
  /** Fill the form the way an author would and submit it. */
  async function saveAs(name: string): Promise<void> {
    React.act(() => {
      offeredVerb?.();
    });
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: name },
    });
    fireEvent.click(screen.getByRole("radio", { name: "A full-width band" }));
    fireEvent.click(screen.getByRole("button", { name: /save section/i }));
    await vi.waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: /save as section/i })
      ).toBeNull()
    );
  }

  it("hands every warning to the canonical presenter, keeping its severity", async () => {
    /*
     * A post-commit hook cannot un-write the row, so failing the form would
     * tell the author their pattern is not there when it is. What happened is
     * reported beside the success instead.
     *
     * Through the admin's own presenter, and asserted as what it was HANDED: a
     * failure and an advisory are different outcomes, and one sentence for both
     * reports a successful notice as something that went wrong.
     */
    saveWarnings = [
      {
        severity: "failure",
        phase: "afterChange",
        collection: "patterns",
        code: "INTERNAL_ERROR",
        message: "The index was not updated.",
      },
      {
        severity: "notice",
        phase: "afterChange",
        collection: "patterns",
        code: "INFO",
        message: "A draft release is pending.",
      },
    ];
    openEditor();

    await saveAs("Hero");

    expect(reported).toHaveLength(1);
    expect(reported[0]?.warnings).toEqual(saveWarnings);
  });

  it("still reports a clean save, so the presenter decides how to say it", async () => {
    // The control, and the division of labour: this form always reports, and
    // what "no warnings" reads like is the presenter's business rather than a
    // second decision here.
    openEditor();

    await saveAs("Hero");

    expect(reported).toEqual([
      {
        message: "Saved a copy as “Hero”. Adding it to a page adds a copy.",
        warnings: [],
      },
    ]);
  });
});
