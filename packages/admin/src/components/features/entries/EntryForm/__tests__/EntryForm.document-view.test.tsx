/**
 * The entry editor hosting a plugin's document view.
 *
 * What these pin is that the view replaces the form BODY and nothing the
 * editor keeps around it: the save shortcut still saves, the claim still
 * speaks, the recovery offer is still made — and a `<form>` the view renders
 * is the view's own, never a way to save the document.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
// RTL's own `render`: the shared one fixes its wrapper, and these need a
// shortcut owner that listens.
import { fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  Activity,
  useEffect,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { useFormContext, useFormState } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";
import { RoutedPathnameContext } from "@admin/context/RoutedPathnameContext";
import type { RestoreOutcome } from "@admin/hooks/useAutosaveRecovery";
import type { RefusedForm } from "@admin/hooks/useSharedFieldsRecovery";
import {
  clearRegistry,
  registerComponent,
  type DocumentViewProps,
} from "@admin/lib/plugins/component-registry";
import {
  clearDocumentViews,
  registerDocumentViews,
} from "@admin/lib/plugins/document-view-registry";

const { useDocumentLock, update, recovery, updateOptions } = vi.hoisted(() => ({
  useDocumentLock: vi.fn(),
  update: vi.fn(),
  // What the editor hands its update mutation, a refused publish's way out
  // among it.
  updateOptions: {
    current: undefined as { refusedForm?: RefusedForm } | undefined,
  },
  recovery: {
    current: {
      offer: null as {
        savedAt: Date;
        snapshot: unknown;
        olderVersion?: boolean;
      } | null,
      isResolved: true,
      dismiss: () => {},
      discard: () => {},
      restore: () => {},
      restoreChecked: (_apply?: () => void): Promise<RestoreOutcome> =>
        Promise.resolve("changed"),
      take: () => {},
    },
  },
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
// The save is observed where it leaves the editor: the update mutation.
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: (options: { refusedForm?: RefusedForm }) => {
    updateOptions.current = options;
    return { mutateAsync: update, isPending: false };
  },
}));
vi.mock("@admin/hooks/useAutosaveRecovery", () => ({
  useAutosaveRecovery: () => recovery.current,
}));
vi.mock("@admin/hooks/useDocumentAutosave", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useDocumentAutosave")
  >()),
  useDocumentAutosave: () => ({ status: "idle", lastSavedAt: null }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: false,
    locales: [],
    defaultLocale: "en",
    fallback: true,
    getLocale: () => undefined,
  }),
}));

import {
  useHostedDocumentActions,
  useHostedRecoveryPoint,
} from "../DocumentActionsContext";
import { useDocumentRestore } from "../DocumentRestoreContext";
import { DocumentSaveAndPublish } from "../DocumentSavePublish";
import {
  DocumentPrimaryAction,
  DocumentSaveIndicator,
} from "../DocumentSurfaceControls";
import { EntryForm } from "../EntryForm";
import { useDocumentStatus } from "../EntryFormContext";
import {
  useBeforeDocumentAction,
  useTrackedWrite,
} from "../useDocumentActionHooks";

const VIEW = "@acme/pb/admin#Builder";
const collection = {
  name: "pages",
  label: "Pages",
  fields: [{ name: "title", type: "text", label: "Title" }],
} as never;
const entry = { id: "e1", title: "Hello" } as never;
/**
 * The same document with a lifecycle that keeps a published entry's change
 * pending: where a refused publish happens, and its recovery's Save stays
 * unpublished.
 */
const withDrafts = {
  collection: {
    ...(collection as object),
    status: true,
    draftsEnabled: true,
  } as never,
  entry: { id: "e1", title: "Hello", status: "published" } as never,
};
const bob = { ownerId: "u2", ownerLabel: "Bob", expiresInSeconds: 90 };

const received = vi.fn();
const mounted = vi.fn();
/** What happened to the view and the recovery, in order. */
const lifecycle: string[] = [];

/**
 * A view with the shapes a real one has: a field written through the
 * document form, a form of its own, and a way out.
 */
function BuilderView(props: DocumentViewProps): ReactElement {
  received(props);
  useEffect(() => {
    mounted();
    lifecycle.push("mount");
    return () => {
      lifecycle.push("unmount");
    };
  }, []);
  const { register } = useFormContext();
  return (
    <div data-testid="builder-view">
      <input aria-label="Page heading" {...register("title")} />
      <form
        aria-label="Find a block"
        onSubmit={event => event.preventDefault()}
      >
        <input aria-label="Block name" />
        <button type="submit">Find</button>
      </form>
      <button type="button" onClick={props.exit}>
        Done
      </button>
    </div>
  );
}

/**
 * The shared providers, with a shortcut owner that listens: the default test
 * wrapper attaches none, and the save shortcut is one of the things on trial.
 */
function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

const onExit = vi.fn();

/** A page collection with one field a blocks view could edit. */
const onePageField = {
  name: "pages",
  fields: [{ name: "layout", type: "blocks" }],
} as never;

const onCancel = vi.fn();

/** Translation mode as the page passes it once the URL asks for it. */
const translatingFromFrench = {
  from: "fr",
  sourceDocument: { title: "Bonjour" },
};

function renderView(extra: Partial<ComponentProps<typeof EntryForm>> = {}) {
  return render(
    <EntryForm
      collection={collection}
      entry={entry}
      mode="edit"
      onCancel={onCancel}
      documentView={{ component: VIEW, onExit }}
      {...extra}
    />,
    { wrapper: Providers }
  );
}

function press(target: HTMLElement | Document, key: string): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
  );
}

function pressSave(target: HTMLElement): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  registerComponent(VIEW, BuilderView);
  useDocumentLock.mockReturnValue({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  });
  update.mockResolvedValue({ item: { id: "e1", title: "Saved" } });
  recovery.current = { ...recovery.current, offer: null };
});

afterEach(() => {
  cleanup();
  clearRegistry();
});

describe("EntryForm with a document view", () => {
  it("draws the view in place of the form body, outside the entry form element", () => {
    renderView();

    expect(screen.getByTestId("builder-view")).toBeInTheDocument();
    // No entry form at all: no header title input, no fields, no rail, and no
    // `<form>` element whose submit is the save.
    expect(document.querySelector("form#entry-form")).toBeNull();
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(received).toHaveBeenLastCalledWith(
      expect.objectContaining({
        collectionSlug: "pages",
        entryId: "e1",
        readOnly: false,
      })
    );
  });

  it("does not save the document when the view's own form submits", async () => {
    const user = userEvent.setup();
    renderView();

    // Dirty, so a save that the submit DID reach would have something to send.
    await user.type(screen.getByLabelText("Page heading"), " world");
    await user.click(screen.getByRole("button", { name: "Find" }));
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(update).not.toHaveBeenCalled();

    // The positive control: the same spy sees a save the editor does make, so
    // the silence above is the submit not reaching it.
    pressSave(screen.getByLabelText("Page heading"));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  });

  it("saves on Mod+S what the view wrote through the document form", async () => {
    const user = userEvent.setup();
    renderView();

    await user.type(screen.getByLabelText("Page heading"), " world");
    pressSave(document.body);

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Hello world" })
    );
  });

  it("names a colleague's claim above the view and hands the view readOnly", () => {
    useDocumentLock.mockReturnValue({
      state: { status: "held-by-other", holder: bob, requestSent: false },
      takeOver: vi.fn(),
      requestAccess: vi.fn(),
    });
    renderView();

    const banner = screen.getByTestId("document-lock-banner");
    expect(banner).toHaveTextContent("Bob");
    // Above, in document order: read before the view whose edits it qualifies.
    expect(
      banner.compareDocumentPosition(screen.getByTestId("builder-view")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(received).toHaveBeenLastCalledWith(
      expect.objectContaining({ readOnly: true })
    );
  });

  it("holds the view read-only, and marks it busy, while a recovery takes the live values", async () => {
    renderView(withDrafts);
    const busyAround = () =>
      screen.getByTestId("builder-view").closest("[aria-busy='true']");
    expect(busyAround()).toBeNull();

    // Made before the recovery starts, which runs its work a task later.
    let done: () => void = () => {};
    const held = new Promise<void>(resolve => {
      done = resolve;
    });
    let running: Promise<unknown> | undefined;
    act(() => {
      running = updateOptions.current?.refusedForm?.recover(() => held);
    });
    expect(busyAround()).not.toBeNull();
    expect(received).toHaveBeenLastCalledWith(
      expect.objectContaining({ readOnly: true })
    );

    await act(async () => {
      done();
      await running;
    });
    expect(busyAround()).toBeNull();
    expect(received).toHaveBeenLastCalledWith(
      expect.objectContaining({ readOnly: false })
    );
  });

  it.each([
    ["the recovery's Save", true, 0],
    ["the view's own Save", true, 0],
    // The control: with no move, the same Save writes.
    ["the view's own Save", false, 1],
  ] as const)(
    "writes nothing into the language %s started in once the editor moved while it waited on the view (moved: %s)",
    async (which, moves, writes) => {
      let commit: () => void = () => {};
      const saved: unknown[] = [];
      /** A view whose open edit commits when the test says. */
      function SlowView(): ReactElement {
        const { run } = useHostedDocumentActions();
        const { register } = useFormContext();
        useBeforeDocumentAction(
          () =>
            new Promise<void>(resolve => {
              commit = resolve;
            })
        );
        return (
          <div>
            <input aria-label="Title in the view" {...register("title")} />
            <button
              type="button"
              onClick={() => {
                void run("save").then(outcome => saved.push(outcome));
              }}
            >
              Save from the view
            </button>
          </div>
        );
      }
      registerComponent(VIEW, SlowView);
      const element = (locale?: string) => (
        <EntryForm
          mode="edit"
          onCancel={onCancel}
          documentView={{ component: VIEW, onExit }}
          {...withDrafts}
          {...(locale === undefined ? {} : { locale })}
        />
      );
      const { rerender } = render(element(), { wrapper: Providers });
      // An edit, so a published entry has a Save to offer.
      fireEvent.change(
        screen.getByRole("textbox", { name: "Title in the view" }),
        {
          target: { value: "Edited in the view" },
        }
      );
      const take = vi.fn(async () => undefined);

      let running: Promise<unknown> | undefined;
      act(() => {
        running =
          which === "the recovery's Save"
            ? updateOptions.current?.refusedForm
                ?.recover(take)
                .catch((error: unknown) => error)
            : undefined;
      });
      if (which === "the view's own Save") {
        fireEvent.click(
          screen.getByRole("button", { name: "Save from the view" })
        );
      }
      // A switch to a language already cached, while the view's edit is still
      // committing: the form starts afresh from that language's values.
      if (moves) rerender(element("de"));
      await act(async () => {
        commit();
        await running;
        await new Promise(resolve => setTimeout(resolve, 10));
      });

      // Nothing is written into the language the store started in.
      expect(update).toHaveBeenCalledTimes(writes);
      if (moves) expect(take).not.toHaveBeenCalled();
    }
  );

  it("waits for a view's before-action handler, and its Save stores what the view commits", async () => {
    /** A view holding work outside the form, committed when asked. */
    function HoldingView(): ReactElement {
      const { setValue } = useFormContext();
      useBeforeDocumentAction(async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        setValue("title", "Committed by the view", { shouldDirty: true });
      });
      return <div data-testid="holding-view" />;
    }
    registerComponent(VIEW, HoldingView);
    renderView(withDrafts);
    const take = vi.fn(async () => undefined);

    await act(async () => {
      await updateOptions.current?.refusedForm?.recover(take);
    });

    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[0]).toMatchObject({
      title: "Committed by the view",
    });
    expect(take).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["succeeds", true],
    ["fails", false],
  ] as const)(
    "waits for a write the view tracks, and stores and takes only when it %s",
    async (_outcome, ok) => {
      let settle: () => void = () => {};
      /** A view whose dependent write is still in flight. */
      function TrackingView(): ReactElement {
        const track = useTrackedWrite();
        useEffect(() => {
          track(
            "Site colours",
            new Promise((resolve, reject) => {
              settle = () =>
                ok ? resolve(undefined) : reject(new Error("offline"));
            })
          );
        }, [track]);
        return <div data-testid="tracking-view" />;
      }
      registerComponent(VIEW, TrackingView);
      renderView(withDrafts);
      const take = vi.fn(async () => undefined);

      let running: Promise<unknown> | undefined;
      act(() => {
        running = updateOptions.current?.refusedForm
          ?.recover(take)
          .catch(() => undefined);
      });
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
      });
      // Nothing stored while the write it depends on is in flight.
      expect(update).not.toHaveBeenCalled();

      await act(async () => {
        settle();
        await running;
      });

      expect(update).toHaveBeenCalledTimes(ok ? 1 : 0);
      expect(take).toHaveBeenCalledTimes(ok ? 1 : 0);
    }
  );

  it("offers recovered work above the view", () => {
    recovery.current = {
      ...recovery.current,
      offer: { savedAt: new Date(), snapshot: { title: "Recovered" } },
    };
    renderView();

    expect(
      screen.getByText(/you have unsaved changes from/i)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();
  });

  it("changes nothing in the view until the offer is confirmed", async () => {
    // The recovery asks about a current offer again before restoring it, and
    // may refuse it; the view goes and comes back only once it is confirmed.
    lifecycle.length = 0;
    let confirm: () => void = () => undefined;
    const restore = vi.fn((apply?: () => void) => {
      confirm = () => act(() => (apply ?? (() => undefined))());
    });
    recovery.current = {
      ...recovery.current,
      offer: { savedAt: new Date(), snapshot: { title: "Recovered" } },
      restore,
      take: vi.fn(() => {
        lifecycle.push("restore");
      }),
    };
    renderView();

    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(restore).toHaveBeenCalledTimes(1);
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(lifecycle).toEqual(["mount"]);

    confirm();
    await waitFor(() => expect(mounted).toHaveBeenCalledTimes(2));
    expect(lifecycle).toEqual(["mount", "unmount", "restore", "mount"]);
  });

  it("draws the view afresh when recovered work is restored", async () => {
    // A restore replaces the form's values from outside the view, and a view
    // may keep a working copy read once at mount, as the Page Builder does. So
    // the restore must reach the recovery AND give the view a new mount.
    //
    // In that order: the outgoing view unmounts BEFORE the values are
    // replaced. A view that hands its unsaved work to the form as it goes (the
    // Page Builder does, for a takeover) would otherwise write its pre-restore
    // copy over the restored values, and the new mount would read those.
    lifecycle.length = 0;
    // The recovery's take writes the values; its restore runs the view's
    // steps in place of the take once the offer is confirmed.
    const take = vi.fn(() => {
      lifecycle.push("restore");
    });
    const restore = vi.fn((apply?: () => void) => (apply ?? take)());
    recovery.current = {
      ...recovery.current,
      offer: { savedAt: new Date(), snapshot: { title: "Recovered" } },
      restore,
      take,
    };
    renderView();
    expect(mounted).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Restore" }));

    expect(restore).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mounted).toHaveBeenCalledTimes(2));
    expect(lifecycle).toEqual(["mount", "unmount", "restore", "mount"]);
  });

  it("leaves through the page's exit with unsaved work, without the leave warning", async () => {
    // The page's exit navigates to the edit address, which renders the same
    // page and so keeps this form mounted: the work is not lost, and the
    // guard's "will be lost" dialog would be untrue. The guard knows the view
    // is this document's from the registry, as the router does.
    registerDocumentViews([
      { slug: "pages", path: "builder", component: VIEW },
    ]);
    onExit.mockImplementation(() => {
      window.history.pushState(null, "", "/admin/collections/pages/e1");
    });
    window.history.pushState(null, "", "/admin/collections/pages/e1/builder");
    const user = userEvent.setup();
    try {
      renderView();

      await user.type(screen.getByLabelText("Page heading"), " world");
      await user.click(screen.getByRole("button", { name: "Done" }));

      expect(onExit).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe("/admin/collections/pages/e1");
      expect(screen.queryByText("Unsaved Changes")).toBeNull();

      // The work is still unsaved, so the very next leave is asked about: the
      // exit switched nothing off on its way out.
      act(() => {
        window.history.pushState(null, "", "/admin/collections/pages");
      });
      expect(await screen.findByText("Unsaved Changes")).toBeInTheDocument();
      expect(window.location.pathname).toBe("/admin/collections/pages/e1");
    } finally {
      clearDocumentViews();
    }
  });

  it("leaves Escape to the view rather than cancelling to the list", () => {
    renderView();

    press(document.body, "Escape");

    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels on Escape in the ordinary editor", () => {
    // The control for the case above: the same keystroke reaches the cancel
    // binding when no view is routed.
    renderView({ documentView: undefined });

    press(document.body, "Escape");

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("draws the view alone when the address asks for translation mode", () => {
    renderView({ translation: translatingFromFrench });

    expect(screen.getByTestId("builder-view")).toBeInTheDocument();
    expect(
      screen.queryByRole("separator", { name: "Source and translation" })
    ).toBeNull();
    expect(screen.queryByText("Bonjour")).toBeNull();
  });

  it("splits the ordinary editor in translation mode", () => {
    // The control: the same translation state does reach the split when no
    // view is routed, so its absence above is the view mode withholding it.
    renderView({ documentView: undefined, translation: translatingFromFrench });

    expect(
      screen.getByRole("separator", { name: "Source and translation" })
    ).toBeInTheDocument();
  });

  it("says the screen is unavailable, rather than drawing nothing, when its component is missing", () => {
    // Declared, routed and loaded, but not in this admin's component map: the
    // first draw of a plugin added without regenerating the map. The control
    // is the first case in this suite, where the registered view draws.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      renderView({
        documentView: { component: "@acme/missing/admin#View", onExit },
      });

      expect(screen.getByRole("alert").textContent).toContain(
        "This screen isn't available. Ask your developer."
      );
      expect(screen.queryByTestId("builder-view")).toBeNull();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("@acme/missing/admin#View")
      );
    } finally {
      error.mockRestore();
    }
  });

  it("tells the view the document's status, as the embedded editor and a Single do", () => {
    const STATUS_VIEW = "@acme/pb/admin#Status";
    function StatusView(): ReactElement {
      const status = useDocumentStatus();
      return (
        <p data-testid="status">
          {status === null
            ? "unknown"
            : `${status.status}${status.hasWorkingDraft ? " with a draft" : ""}`}
        </p>
      );
    }
    registerComponent(STATUS_VIEW, StatusView);
    renderView({
      entry: { id: "e1", title: "Hello", status: "published" } as never,
      documentView: { component: STATUS_VIEW, onExit },
    });
    expect(screen.getByTestId("status")).toHaveTextContent("published");
  });

  it("makes the offer in the save chip of a view that draws one, and draws no banner", async () => {
    // One save state: with edits made since, the chip says "Unsaved changes"
    // and makes the offer, so a banner above the editor would say it a
    // second time.
    const CHIP_VIEW = "@acme/pb/admin#Chip";
    function ChipView(): ReactElement {
      useEffect(() => {
        mounted();
      }, []);
      const { register } = useFormContext();
      return (
        <>
          <input aria-label="Page heading" {...register("title")} />
          <DocumentSaveIndicator />
        </>
      );
    }
    registerComponent(CHIP_VIEW, ChipView);
    const take = vi.fn();
    const restore = vi.fn((apply?: () => void) => (apply ?? take)());
    recovery.current = {
      ...recovery.current,
      offer: { savedAt: new Date(), snapshot: { title: "Recovered" } },
      restore,
      take,
    };
    renderView({ documentView: { component: CHIP_VIEW, onExit } });
    await userEvent.type(screen.getByLabelText("Page heading"), "!");

    expect(screen.queryByRole("status", { name: /recovery/i })).toBeNull();
    expect(screen.queryByText(/you have unsaved changes from/i)).toBeNull();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Unsaved changes: restore options" })
    );
    expect(
      await screen.findByText(/you have unsaved changes from/i)
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));

    // The same restore the banner runs: the view goes, the values change,
    // and a fresh view reads them.
    expect(restore).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mounted).toHaveBeenCalledTimes(2));
  });

  it("keeps the offer when the chip says Not now, and offers nothing more this session", async () => {
    const CHIP_VIEW = "@acme/pb/admin#ChipDismiss";
    registerComponent(CHIP_VIEW, function ChipDismissView() {
      const { register } = useFormContext();
      return (
        <>
          <input aria-label="Page heading" {...register("title")} />
          <DocumentSaveIndicator />
        </>
      );
    });
    const dismiss = vi.fn();
    const restore = vi.fn();
    recovery.current = {
      ...recovery.current,
      offer: { savedAt: new Date(), snapshot: { title: "Recovered" } },
      dismiss,
      restore,
    };
    renderView({ documentView: { component: CHIP_VIEW, onExit } });
    await userEvent.type(screen.getByLabelText("Page heading"), "!");

    await userEvent.click(
      screen.getByRole("button", { name: "Unsaved changes: restore options" })
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Not now" })
    );
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
  });

  describe("changes from the last visit, in a view whose chip makes the offer", () => {
    /*
     * A published page with a pending recovery point and nothing else
     * changed: the case that read "Unsaved changes" beside a Save that did
     * nothing. Drafts are on, so Save is ordinarily held while nothing has
     * changed; here the changes on offer are something to save.
     */
    const LAST_VISIT_VIEW = "@acme/pb/admin#LastVisit";
    const SNAPSHOT = { title: "Recovered" };
    /** The form, so the recovery's take can do what the real one does. */
    const formOf: { reset?: (values: unknown, options: object) => void } = {};

    function LastVisitView(): ReactElement {
      const { register, reset } = useFormContext();
      formOf.reset = reset as never;
      return (
        <>
          <input aria-label="Page heading" {...register("title")} />
          <DocumentSaveIndicator />
          <DocumentPrimaryAction />
        </>
      );
    }

    /** What the recovery offers once a refused restore drew it again. */
    type Redrawn = (typeof recovery.current)["offer"];

    /**
     * A recovery point on offer whose checked restore answers `outcome`.
     * Refused, it draws the offer again from the server's answer as the real
     * one does: `redrawn` where given (`null` for a point that is gone).
     */
    function offerFromLastVisit(outcome: RestoreOutcome, redrawn?: Redrawn) {
      const answer = { outcome };
      const dismiss = vi.fn();
      const discard = vi.fn();
      // As the recovery's own take does: the offered snapshot into the form,
      // kept dirty against the stored defaults.
      const take = vi.fn(() => {
        formOf.reset?.(recovery.current.offer?.snapshot ?? SNAPSHOT, {
          keepDefaultValues: true,
        });
      });
      const restoreChecked = vi.fn(async (apply?: () => void) => {
        if (answer.outcome === "restored") (apply ?? take)();
        else if (redrawn !== undefined) {
          recovery.current = { ...recovery.current, offer: redrawn };
        }
        return answer.outcome;
      });
      recovery.current = {
        ...recovery.current,
        offer: { savedAt: new Date(), snapshot: SNAPSHOT },
        dismiss,
        discard,
        restore: vi.fn(),
        restoreChecked,
        take,
      };
      return { answer, dismiss, discard, restoreChecked, take };
    }

    function open() {
      registerComponent(LAST_VISIT_VIEW, LastVisitView);
      return renderView({
        ...withDrafts,
        documentView: { component: LAST_VISIT_VIEW, onExit },
      });
    }

    /** The bar's Save, not the chip's (whose popover is closed). */
    const barSave = (): HTMLButtonElement =>
      screen.getByRole("button", { name: "Save" });
    /** The Save the page shows, in a view's bar or the entry's own. */
    const barSaveAnywhere = (): HTMLElement =>
      screen.getAllByRole("button", { name: "Save" })[0] as HTMLElement;

    it("says so in the chip, with Save enabled, and draws no banner", async () => {
      offerFromLastVisit("restored");
      open();

      // The bar's one short status, beside an enabled Save, and the offer's
      // words in its popover.
      const chip = screen.getByRole("button", {
        name: "Unsaved changes: Save or Discard",
      });
      expect(barSave().disabled).toBe(false);
      expect(screen.queryByText(/you have unsaved changes from/i)).toBeNull();
      await userEvent.click(chip);
      expect(
        await screen.findByText(
          "Changes from your last visit aren't saved yet."
        )
      ).toBeInTheDocument();
    });

    it("keeps them on Save: restores them, then saves what was restored", async () => {
      const { restoreChecked } = offerFromLastVisit("restored");
      open();

      await userEvent.click(barSave());

      expect(restoreChecked).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update.mock.calls[0]?.[0]).toMatchObject({ title: "Recovered" });
    });

    it("keeps them from the chip's own Save too", async () => {
      offerFromLastVisit("restored");
      open();

      await userEvent.click(
        screen.getByRole("button", {
          name: "Unsaved changes: Save or Discard",
        })
      );
      const popover = await screen.findByRole("dialog");
      await userEvent.click(
        within(popover).getByRole("button", { name: "Save" })
      );

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update.mock.calls[0]?.[0]).toMatchObject({ title: "Recovered" });
    });

    /** The page builder's own bar: Save, which makes the offer, and Publish. */
    const LAST_VISIT_BAR_VIEW = "@acme/pb/admin#LastVisitBar";
    function LastVisitBarView(): ReactElement {
      const { register, reset } = useFormContext();
      formOf.reset = reset as never;
      return (
        <>
          <input aria-label="Page heading" {...register("title")} />
          <DocumentSaveAndPublish />
        </>
      );
    }
    /**
     * The editor with the bar, and `redraw`, which draws the editor again as
     * the real recovery's answer does: the mocked one changes no state.
     */
    function openWithBar() {
      registerComponent(LAST_VISIT_BAR_VIEW, LastVisitBarView);
      const props = {
        ...withDrafts,
        documentView: { component: LAST_VISIT_BAR_VIEW, onExit },
      };
      const view = renderView(props);
      return {
        redraw: () =>
          view.rerender(
            <EntryForm {...props} mode="edit" onCancel={onCancel} />
          ),
      };
    }
    const NEWER = { title: "Recovered, newer" };
    /** The offer's popover, open as it is drawn. */
    const offerPopover = () => screen.findByRole("dialog");

    it("keeps the newest copy on offer when theirs changed after the offer, says why, and Save keeps it", async () => {
      // The point was rewritten since it was offered: newer work.
      const { answer, dismiss, discard } = offerFromLastVisit("changed", {
        savedAt: new Date(),
        snapshot: NEWER,
        olderVersion: false,
      });
      // Offered from an answer read minutes ago.
      recovery.current = {
        ...recovery.current,
        offer: {
          savedAt: new Date(Date.now() - 8 * 60_000),
          snapshot: SNAPSHOT,
        },
      };
      const { redraw } = openWithBar();
      const offered = await offerPopover();
      expect(within(offered).getByText("8 minutes ago")).toBeInTheDocument();

      await userEvent.click(
        within(offered).getByRole("button", { name: "Save" })
      );
      redraw();

      // Drawn again, open, with the newest copy and why nothing was saved.
      const popover = await offerPopover();
      expect(within(popover).getByText("just now")).toBeInTheDocument();
      // Said to a screen reader too, as the popover says it.
      expect(
        screen.getByTestId("document-save-publish-status").textContent
      ).toBe(
        "Nothing was saved: these changes were updated after they were offered. This is the newest copy."
      );
      expect(
        within(popover).getByText(
          "Nothing was saved: these changes were updated after they were offered. This is the newest copy."
        )
      ).toBeInTheDocument();
      expect(update).not.toHaveBeenCalled();
      // Never put off, nor emptied: the newest copy is still the author's.
      expect(dismiss).not.toHaveBeenCalled();
      expect(discard).not.toHaveBeenCalled();
      expect(screen.queryByText("Not saved")).toBeNull();

      // Save again keeps the newest copy.
      answer.outcome = "restored";
      await userEvent.click(
        within(popover).getByRole("button", { name: "Save" })
      );
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update.mock.calls[0]?.[0]).toMatchObject(NEWER);
    });

    it("warns, when the page was saved after their changes, that keeping them replaces that", async () => {
      // Someone saved the page since: the same point, now an older version.
      const { dismiss } = offerFromLastVisit("changed", {
        savedAt: new Date(),
        snapshot: SNAPSHOT,
        olderVersion: true,
      });
      const { redraw } = openWithBar();

      await userEvent.click(
        within(await offerPopover()).getByRole("button", { name: "Save" })
      );
      redraw();

      const popover = await offerPopover();
      expect(
        within(popover).getByText(
          "Nothing was saved: this page was saved again after these changes were made."
        )
      ).toBeInTheDocument();
      expect(
        within(popover).getByText(
          "These changes were made to an older version. Restoring them replaces changes made since."
        )
      ).toBeInTheDocument();
      expect(dismiss).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it("keeps the newest copy on offer in the save chip too, never putting it off", async () => {
      const { dismiss } = offerFromLastVisit("changed", {
        savedAt: new Date(),
        snapshot: NEWER,
        olderVersion: false,
      });
      open();

      await userEvent.click(barSave());

      expect(
        await screen.findByText(
          "Nothing was saved: these changes were updated after they were offered. This is the newest copy."
        )
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Unsaved changes: Save or Discard" })
      ).toBeInTheDocument();
      expect(dismiss).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it("saves nothing and says why when their changes are no longer stored", async () => {
      // Saved or discarded in another tab: nothing is left to offer.
      const { dismiss } = offerFromLastVisit("gone", null);
      open();

      await userEvent.click(barSave());

      expect(
        await screen.findByText(
          "Nothing was saved: your earlier changes are no longer waiting here. They were saved, discarded or replaced in another tab or window."
        )
      ).toBeInTheDocument();
      expect(screen.getByText("Not saved")).toBeInTheDocument();
      expect(dismiss).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      // Nothing to try again: nothing is on offer.
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });

    it("saves nothing when they couldn't be checked, keeps the offer, and Retry tries again", async () => {
      const { answer, dismiss, restoreChecked } =
        offerFromLastVisit("unchecked");
      open();

      await userEvent.click(barSave());

      expect(
        await screen.findByText(
          "Couldn't check your earlier changes, so nothing was saved. Try again."
        )
      ).toBeInTheDocument();
      expect(dismiss).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();

      // The read answers this time: Retry keeps them.
      answer.outcome = "restored";
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(restoreChecked).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update.mock.calls[0]?.[0]).toMatchObject({ title: "Recovered" });
    });

    it("drops them on Discard for good, saving nothing", async () => {
      const { dismiss, discard, restoreChecked } =
        offerFromLastVisit("restored");
      // The real recovery stops offering on discard.
      discard.mockImplementation(() => {
        recovery.current = { ...recovery.current, offer: null };
      });
      open();

      await userEvent.click(
        screen.getByRole("button", {
          name: "Unsaved changes: Save or Discard",
        })
      );
      const popover = await screen.findByRole("dialog");
      await userEvent.click(
        within(popover).getByRole("button", { name: "Discard" })
      );

      // The lasting Discard, not the session-only Not now.
      expect(discard).toHaveBeenCalledTimes(1);
      expect(dismiss).not.toHaveBeenCalled();
      expect(restoreChecked).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it("saves what a view holding its own copy holds, once the restore has reached it", async () => {
      /*
       * The page builder keeps the page in its own state, takes a restore as
       * an edit there, and hands its copy to the form just before each save.
       * A save run as soon as the restore is confirmed would hand over the
       * copy from before it, and store the page without the changes it was
       * pressed to keep.
       */
      const HELD_VIEW = "@acme/pb/admin#HeldCopy";
      const layoutPage = {
        collection: {
          name: "pages",
          status: true,
          draftsEnabled: true,
          fields: [{ name: "layout", type: "blocks" }],
        } as never,
        entry: {
          id: "e1",
          status: "published",
          layout: { nodes: ["stored"] },
        } as never,
      };
      const recovered = { nodes: ["recovered"] };
      function HeldCopyView(): ReactElement {
        const { getValues, setValue } = useFormContext();
        const [copy, setCopy] = useState<unknown>(() => getValues("layout"));
        useDocumentRestore(value => {
          setCopy(value);
          return true;
        });
        useBeforeDocumentAction(() => {
          setValue("layout", copy, { shouldDirty: true });
        });
        return (
          <>
            <DocumentSaveIndicator />
            <DocumentPrimaryAction />
          </>
        );
      }
      registerComponent(HELD_VIEW, HeldCopyView);
      // As the real one does, the point is read again before it is applied,
      // so the restore lands on a later task than the press.
      const restoreChecked = vi.fn(async (apply?: () => void) => {
        await new Promise(resolve => setTimeout(resolve, 0));
        apply?.();
        return "restored" as const;
      });
      recovery.current = {
        ...recovery.current,
        offer: { savedAt: new Date(), snapshot: { layout: recovered } },
        dismiss: vi.fn(),
        restore: vi.fn(),
        restoreChecked,
        take: vi.fn(),
      };
      renderView({
        ...layoutPage,
        documentView: { component: HELD_VIEW, onExit, fieldType: "blocks" },
      });

      // Pressed outside `act`, as in a browser: the restore's updates then
      // render on a later task, not between the awaits that follow it, so a
      // save that does not wait for that render would run against the
      // view's copy from before the restore.
      const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
      const wasActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
      environment.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        barSave().click();
        // Long enough for the restore, its renders and the save to settle.
        await new Promise(resolve => setTimeout(resolve, 100));
      } finally {
        environment.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment;
      }

      expect(update).toHaveBeenCalledTimes(1);
      expect(update.mock.calls[0]?.[0]).toMatchObject({ layout: recovered });
    });

    /** A checked restore that answers only when `answer` is called. */
    function offerAnsweredLater() {
      const offered = offerFromLastVisit("restored");
      let answer: () => void = () => undefined;
      const answered = new Promise<void>(resolve => {
        answer = resolve;
      });
      offered.restoreChecked.mockImplementation(async (apply?: () => void) => {
        await answered;
        (apply ?? offered.take)();
        return "restored";
      });
      return { ...offered, answer: () => act(async () => answer()) };
    }

    it("keeps them on Mod+S too, as the bar's Save does", async () => {
      const { restoreChecked } = offerFromLastVisit("restored");
      open();

      pressSave(document.body);

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(restoreChecked).toHaveBeenCalledTimes(1);
      expect(update.mock.calls[0]?.[0]).toMatchObject({ title: "Recovered" });
    });

    it("restores nothing over an edit made while they were checked, and saves that edit", async () => {
      const { answer, take } = offerAnsweredLater();
      open();

      await userEvent.click(barSave());
      await userEvent.type(screen.getByLabelText("Page heading"), " world");
      await answer();

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update.mock.calls[0]?.[0]).toMatchObject({
        title: "Hello world",
      });
      expect(take).not.toHaveBeenCalled();
    });

    it("stops saving, saving nothing, when the view goes while they are checked", async () => {
      const { answer, take } = offerAnsweredLater();
      const view = open();

      await userEvent.click(barSave());
      // The author leaves the builder for the entry's own page meanwhile.
      view.rerender(
        <EntryForm {...withDrafts} mode="edit" onCancel={onCancel} />
      );
      await answer();

      // Not stuck on a save that can never land: the page's Save is held
      // for what it always was, not for "Saving…".
      await waitFor(() =>
        expect(barSaveAnywhere().getAttribute("title")).toBe(
          "Nothing has changed yet."
        )
      );
      expect(take).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it("stops saying why nothing was saved once a later store lands", async () => {
      // A draft page, whose Save is offered with nothing changed: the
      // refusal is about the earlier changes, and a store that lands
      // afterwards answers it.
      // Gone, so the editor draws again without the offer.
      offerFromLastVisit("gone", null);
      registerComponent(LAST_VISIT_VIEW, LastVisitView);
      const props = {
        collection: withDrafts.collection,
        entry: { id: "e1", title: "Hello", status: "draft" } as never,
        documentView: { component: LAST_VISIT_VIEW, onExit },
      };
      const view = renderView(props);
      const message =
        "Nothing was saved: your earlier changes are no longer waiting here. They were saved, discarded or replaced in another tab or window.";

      pressSave(document.body);
      expect(await screen.findByText(message)).toBeInTheDocument();
      view.rerender(<EntryForm {...props} mode="edit" onCancel={onCancel} />);
      expect(screen.getByText(message)).toBeInTheDocument();

      await userEvent.click(
        screen.getByRole("button", { name: /^Save( draft)?$/ })
      );
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByText(message)).toBeNull());
    });

    it("holds Save in a view that leaves the offer to the banner", async () => {
      // No save chip, so the offer is the banner's, and Save waits for an
      // edit as the entry page's does.
      const BANNER_VIEW = "@acme/pb/admin#BannerOnly";
      registerComponent(BANNER_VIEW, () => <DocumentPrimaryAction />);
      const { restoreChecked } = offerFromLastVisit("restored");
      renderView({
        ...withDrafts,
        documentView: { component: BANNER_VIEW, onExit },
      });

      expect(
        screen.getByText(/you have unsaved changes from/i)
      ).toBeInTheDocument();
      expect(barSave().disabled).toBe(true);
      expect(barSave().getAttribute("title")).toBe("Nothing has changed yet.");
      pressSave(document.body);
      await act(async () => {
        await Promise.resolve();
      });
      expect(restoreChecked).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it("saves an edit made since, never putting the page back to them", async () => {
      const { restoreChecked } = offerFromLastVisit("restored");
      open();

      await userEvent.type(screen.getByLabelText("Page heading"), " world");
      await userEvent.click(barSave());

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update.mock.calls[0]?.[0]).toMatchObject({
        title: "Hello world",
      });
      expect(restoreChecked).not.toHaveBeenCalled();
    });
  });

  describe("the entry page, whose banner makes the offer", () => {
    it("keeps its banner, its chip's words and a Save held until an edit", () => {
      // The page without a view: nothing here hands the offer to Save, so
      // the entry page behaves as it did before Save could keep an offer.
      const restoreChecked = vi.fn(
        async (): Promise<RestoreOutcome> => "restored"
      );
      recovery.current = {
        ...recovery.current,
        offer: { savedAt: new Date(), snapshot: { title: "Recovered" } },
        restoreChecked,
      };
      render(<EntryForm {...withDrafts} mode="edit" onCancel={onCancel} />, {
        wrapper: Providers,
      });

      expect(
        screen.getByText(/you have unsaved changes from/i)
      ).toBeInTheDocument();
      expect(screen.getAllByText("Unsaved changes").length).toBeGreaterThan(0);
      expect(
        screen.queryByRole("button", {
          name: "Unsaved changes: Save or Discard",
        })
      ).toBeNull();
      const save = screen.getByRole("button", { name: "Save" });
      expect((save as HTMLButtonElement).disabled).toBe(true);
      expect(save.getAttribute("title")).toBe("Nothing has changed yet.");
      expect(restoreChecked).not.toHaveBeenCalled();
    });
  });

  describe("a view that restores its own field", () => {
    const titledLayout = {
      name: "pages",
      fields: [
        { name: "title", type: "text", label: "Title" },
        { name: "layout", type: "blocks" },
      ],
    } as never;
    const stored = { id: "e1", title: "Hello", layout: { nodes: ["stored"] } };
    const RESTORING_VIEW = "@acme/pb/admin#Restoring";
    const applied = vi.fn<(value: unknown) => boolean>();
    const snapshot = { title: "Recovered", layout: { nodes: ["recovered"] } };
    /** The form, so the recovery's restore can do what the real one does. */
    const formOf: { reset?: (values: unknown, options: object) => void } = {};

    function RestoringView(): ReactElement {
      useEffect(() => {
        mounted();
      }, []);
      useDocumentRestore(value => applied(value));
      const { watch, reset } = useFormContext();
      formOf.reset = reset as never;
      return (
        <>
          <p>title: {String(watch("title"))}</p>
          <p>layout: {JSON.stringify(watch("layout"))}</p>
        </>
      );
    }

    function offerRecovery() {
      // As the recovery's own take does: the snapshot into the form, kept
      // dirty against the stored defaults. Its restore, the offer confirmed,
      // runs the caller's steps in place of the take.
      const take = vi.fn(() => {
        formOf.reset?.(snapshot, { keepDefaultValues: true });
      });
      const restore = vi.fn((apply?: () => void) => (apply ?? take)());
      recovery.current = {
        ...recovery.current,
        offer: { savedAt: new Date(), snapshot },
        dismiss: vi.fn(),
        restore,
        take,
      };
      return { restore, take };
    }

    function open() {
      registerComponent(RESTORING_VIEW, RestoringView);
      return renderView({
        collection: titledLayout,
        entry: stored as never,
        documentView: {
          component: RESTORING_VIEW,
          onExit,
          fieldType: "blocks",
        },
      });
    }

    it("hands the view its field's recovered value and resets the others, with no fresh draw", async () => {
      // The view applies its own field as an edit it can undo; drawing it
      // afresh would start its history again.
      applied.mockReturnValue(true);
      const { restore } = offerRecovery();
      open();
      expect(mounted).toHaveBeenCalledTimes(1);

      await userEvent.click(screen.getByRole("button", { name: "Restore" }));

      expect(applied).toHaveBeenCalledWith({ nodes: ["recovered"] });
      // The recovery's own restore, so the offer is accepted one way.
      expect(restore).toHaveBeenCalledTimes(1);
      expect(screen.getByText("title: Recovered")).toBeInTheDocument();
      // The view's field keeps what the view holds: its own edit writes it.
      expect(
        screen.getByText(`layout: ${JSON.stringify({ nodes: ["stored"] })}`)
      ).toBeInTheDocument();
      expect(mounted).toHaveBeenCalledTimes(1);
    });

    it("restores the old way when the view declines", async () => {
      applied.mockReturnValue(false);
      const { restore } = offerRecovery();
      open();

      await userEvent.click(screen.getByRole("button", { name: "Restore" }));

      expect(applied).toHaveBeenCalledTimes(1);
      expect(restore).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(mounted).toHaveBeenCalledTimes(2));
    });
  });

  it("hands the view the document's recovery point, so its save state reads it as the header's does", () => {
    // Edits held only in a recovery point are not stored, and a view that
    // draws the save state without the header must know they are there.
    const RECOVERY_VIEW = "@acme/pb/admin#Recovery";
    const offeredAt = new Date("2026-11-02T18:00:00Z");
    function RecoveryView(): ReactElement {
      const point = useHostedRecoveryPoint();
      return <p>{point.pendingOfferAt?.toISOString() ?? "none"}</p>;
    }
    registerComponent(RECOVERY_VIEW, RecoveryView);
    recovery.current = {
      ...recovery.current,
      offer: { savedAt: offeredAt, snapshot: { title: "Recovered" } },
    };
    renderView({ documentView: { component: RECOVERY_VIEW, onExit } });

    expect(screen.getByText(offeredAt.toISOString())).toBeInTheDocument();
  });

  it("lets the view run the document's save, with no header drawn, and hear how it went", async () => {
    const ACTIONS_VIEW = "@acme/pb/admin#Actions";
    const heard = vi.fn();
    function ActionsView(): ReactElement {
      const { run } = useHostedDocumentActions();
      return (
        <button
          type="button"
          onClick={() => {
            void run("save").then(heard);
          }}
        >
          Save from the view
        </button>
      );
    }
    registerComponent(ACTIONS_VIEW, ActionsView);
    update.mockResolvedValue({ item: { id: "e1", title: "Hello" } });
    renderView({ documentView: { component: ACTIONS_VIEW, onExit } });

    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Save from the view" })
    );

    await waitFor(() =>
      expect(heard).toHaveBeenCalledWith({
        ok: true,
        item: { id: "e1", title: "Hello" },
      })
    );
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("hands the view the stored value as the field's saved copy after the view runs a save", async () => {
    // The page builder holds edits inside locked areas against the field's
    // saved copy, read as the form's default value. A save the server
    // rewrites must move that copy to what was STORED, not what was sent, or
    // the editor judges the next edit against a page that no longer exists.
    const STORED_VIEW = "@acme/pb/admin#Stored";
    function StoredView(): ReactElement {
      const { run } = useHostedDocumentActions();
      const { control, register } = useFormContext();
      const { defaultValues } = useFormState({ control, name: "title" });
      return (
        <>
          <input aria-label="Page heading" {...register("title")} />
          <output aria-label="Saved copy">
            {String(defaultValues?.title)}
          </output>
          <button type="button" onClick={() => void run("save")}>
            Save from the view
          </button>
        </>
      );
    }
    registerComponent(STORED_VIEW, StoredView);
    update.mockResolvedValue({
      item: { id: "e1", title: "Hello world, as stored" },
    });
    const user = userEvent.setup();
    renderView({ documentView: { component: STORED_VIEW, onExit } });
    expect(screen.getByLabelText("Saved copy").textContent).toBe("Hello");

    await user.type(screen.getByLabelText("Page heading"), " world");
    await user.click(
      screen.getByRole("button", { name: "Save from the view" })
    );

    await waitFor(() =>
      expect(screen.getByLabelText("Saved copy").textContent).toBe(
        "Hello world, as stored"
      )
    );
  });

  it("keeps the ordinary editor when no view is routed", () => {
    // The control for the first case: the same render without a view does
    // produce the entry form element and its fields.
    render(<EntryForm collection={collection} entry={entry} mode="edit" />, {
      wrapper: Providers,
    });

    expect(document.querySelector("form#entry-form")).not.toBeNull();
    expect(screen.queryByTestId("builder-view")).toBeNull();
    expect(screen.queryByTestId("document-view-frame")).toBeNull();
  });
});

describe("a field-type view on a document with two fields of its type", () => {
  const twoBlocks = {
    name: "pages",
    label: "Pages",
    fields: [
      { name: "title", type: "text", label: "Title" },
      { name: "hero", type: "blocks", label: "Hero" },
      { name: "body", type: "blocks", label: "Body" },
    ],
  } as never;

  function openAt(search: string) {
    window.history.pushState(
      null,
      "",
      `/admin/collections/pages/e1/builder${search}`
    );
    return renderView({
      collection: twoBlocks,
      documentView: { component: VIEW, onExit, fieldType: "blocks" },
    });
  }

  afterEach(() => {
    window.history.pushState(null, "", "/");
  });

  it.each(["hero", "body"])("edits %s when the address names it", name => {
    openAt(`?field=${name}`);
    expect(screen.getByTestId("builder-view")).toBeInTheDocument();
    expect(received).toHaveBeenLastCalledWith(
      expect.objectContaining({
        field: expect.objectContaining({ name: name, type: "blocks" }),
      })
    );
  });

  it.each([
    ["names no field", ""],
    ["names a field that is not one of them", "?field=title"],
    ["names a field the document does not have", "?field=nope"],
  ])(
    "asks which field when the address %s, drawing no view",
    (_case, search) => {
      openAt(search);
      expect(
        screen.getByRole("heading", {
          name: "Which field do you want to edit?",
        })
      ).toBeInTheDocument();
      expect(screen.queryByTestId("builder-view")).toBeNull();
      expect(screen.getByRole("button", { name: "Hero" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Body" })).toBeInTheDocument();
    }
  );

  it("opens the chosen field and records it in the address", () => {
    openAt("");
    fireEvent.click(screen.getByRole("button", { name: "Body" }));
    // The admin's router announces every history move with this event; the
    // test has no router, so it announces the one the click made.
    act(() => {
      window.dispatchEvent(new Event("locationchange"));
    });
    expect(new URLSearchParams(window.location.search).get("field")).toBe(
      "body"
    );
    expect(received).toHaveBeenLastCalledWith(
      expect.objectContaining({
        field: expect.objectContaining({ name: "body", type: "blocks" }),
      })
    );
  });

  it.each([
    ["names a field the document does not have", "?field=stale"],
    ["names no field", ""],
  ])(
    "corrects the address in place when it %s, on a document with one",
    (_case, search) => {
      window.history.pushState(
        null,
        "",
        `/admin/collections/pages/e1/builder${search}`
      );
      const depth = window.history.length;
      renderView({
        collection: {
          name: "pages",
          fields: [{ name: "layout", type: "blocks" }],
        } as never,
        documentView: { component: VIEW, onExit, fieldType: "blocks" },
      });
      // The editor opens the only field, and the address now names it, so a
      // reload or a shared link reaches exactly what is on screen.
      expect(received).toHaveBeenLastCalledWith(
        expect.objectContaining({
          field: expect.objectContaining({ name: "layout" }),
        })
      );
      expect(new URLSearchParams(window.location.search).get("field")).toBe(
        "layout"
      );
      // Replaced, not pushed: Back does not return to the stale address.
      expect(window.history.length).toBe(depth);
    }
  );

  it("leaves an address that is no longer the view's alone when the view is shown again", () => {
    // Next keeps a visited page mounted but hidden under Cache Components
    // (React's Activity), and shows it again on Back with the effects it had,
    // before the admin's router has drawn the page Back went to. The view's
    // correction then sees the document's own address, with no field named,
    // while the router still holds the view it drew.
    window.history.pushState(
      null,
      "",
      "/admin/collections/pages/e1/builder?field=layout"
    );
    const view = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <RoutedPathnameContext.Provider value="/admin/collections/pages/e1/builder">
          <EntryForm
            collection={onePageField}
            entry={entry}
            mode="edit"
            onCancel={onCancel}
            documentView={{ component: VIEW, onExit, fieldType: "blocks" }}
          />
        </RoutedPathnameContext.Provider>
      </Activity>
    );
    const { rerender } = render(view("visible"), { wrapper: Providers });
    rerender(view("hidden"));
    // Back, to the document's form.
    window.history.pushState(null, "", "/admin/collections/pages/e1");
    act(() => {
      window.dispatchEvent(new Event("locationchange"));
    });
    rerender(view("visible"));
    expect(window.location.pathname).toBe("/admin/collections/pages/e1");
    expect(window.location.search).toBe("");
  });

  it("corrects the address of the view the router moves to, the same view body kept", () => {
    // One view of the document giving way to another, as a plugin's
    // `navigateTo` does: the page, and this body with it, stays mounted.
    window.history.pushState(
      null,
      "",
      "/admin/collections/pages/e1/builder?field=layout"
    );
    const view = (routed: string) => (
      <RoutedPathnameContext.Provider value={routed}>
        <EntryForm
          collection={onePageField}
          entry={entry}
          mode="edit"
          onCancel={onCancel}
          documentView={{ component: VIEW, onExit, fieldType: "blocks" }}
        />
      </RoutedPathnameContext.Provider>
    );
    const { rerender } = render(view("/admin/collections/pages/e1/builder"), {
      wrapper: Providers,
    });
    // The other view, its address naming no field.
    window.history.pushState(null, "", "/admin/collections/pages/e1/outline");
    act(() => {
      window.dispatchEvent(new Event("locationchange"));
    });
    rerender(view("/admin/collections/pages/e1/outline"));
    expect(window.location.pathname).toBe(
      "/admin/collections/pages/e1/outline"
    );
    expect(new URLSearchParams(window.location.search).get("field")).toBe(
      "layout"
    );
  });

  it("opens the only field of its type without asking", () => {
    window.history.pushState(null, "", "/admin/collections/pages/e1/builder");
    renderView({
      collection: {
        name: "pages",
        fields: [{ name: "layout", type: "blocks" }],
      } as never,
      documentView: { component: VIEW, onExit, fieldType: "blocks" },
    });
    expect(received).toHaveBeenLastCalledWith(
      expect.objectContaining({
        field: expect.objectContaining({ name: "layout", type: "blocks" }),
        fieldPath: "layout",
      })
    );
  });

  it("hands a field inside a named group its path from the document's root", () => {
    window.history.pushState(
      null,
      "",
      "/admin/collections/pages/e1/builder?field=hero.body"
    );
    renderView({
      collection: {
        name: "pages",
        fields: [
          { name: "title", type: "text" },
          {
            name: "hero",
            type: "group",
            fields: [{ name: "body", type: "blocks" }],
          },
        ],
      } as never,
      documentView: { component: VIEW, onExit, fieldType: "blocks" },
    });
    // The declaration keeps its own name; the path is how the form reaches it.
    expect(received).toHaveBeenLastCalledWith(
      expect.objectContaining({
        field: expect.objectContaining({ name: "body", type: "blocks" }),
        fieldPath: "hero.body",
      })
    );
  });
});

describe("a field the form would not let the author edit", () => {
  function openWith(fields: unknown[], title = "Hello") {
    window.history.pushState(
      null,
      "",
      "/admin/collections/pages/e1/builder?field=layout"
    );
    return renderView({
      collection: { name: "pages", fields } as never,
      entry: { id: "e1", title } as never,
      documentView: { component: VIEW, onExit, fieldType: "blocks" },
    });
  }

  function refusedSaying(reason: RegExp): void {
    expect(
      screen.getByRole("heading", { name: "This field can't be edited" })
    ).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
    // Refused, not handed over: the view is never drawn, so it cannot edit
    // the field however it treats what it is given.
    expect(screen.queryByTestId("builder-view")).toBeNull();
  }

  afterEach(() => {
    window.history.pushState(null, "", "/");
  });

  it("refuses a read-only field, and offers the way back", () => {
    openWith([
      { name: "title", type: "text" },
      { name: "layout", type: "blocks", admin: { readOnly: true } },
    ]);
    refusedSaying(/read-only/);
    fireEvent.click(
      screen.getByRole("button", { name: "Back to the document" })
    );
    expect(onExit).toHaveBeenCalled();
  });

  it("refuses a disabled field", () => {
    openWith([
      { name: "title", type: "text" },
      { name: "layout", type: "blocks", admin: { disabled: true } },
    ]);
    refusedSaying(/turned off for editing/);
  });

  it("follows a condition while the view is up, as the form does", () => {
    // Typed into the mounted document, not set up in two separate mounts: a
    // gate that read the condition once would pass two mounts and fail here.
    openWith(
      [
        { name: "title", type: "text" },
        {
          name: "layout",
          type: "blocks",
          admin: { condition: { field: "title", equals: "Show" } },
        },
      ],
      "Show"
    );
    expect(screen.getByTestId("builder-view")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Page heading"), {
      target: { value: "Hide" },
    });

    refusedSaying(/isn't shown for this document/);
  });

  it("asks the condition of the field the address names now, not the one it named first", () => {
    // Two fields hidden by different values. Moving between them keeps the
    // view's host mounted, so each must be answered from its own condition.
    window.history.pushState(
      null,
      "",
      "/admin/collections/pages/e1/builder?field=first"
    );
    renderView({
      collection: {
        name: "pages",
        fields: [
          { name: "title", type: "text" },
          { name: "subtitle", type: "text" },
          {
            name: "first",
            type: "blocks",
            admin: { condition: { field: "title", equals: "Show" } },
          },
          {
            name: "second",
            type: "blocks",
            admin: { condition: { field: "subtitle", equals: "Show" } },
          },
        ],
      } as never,
      entry: { id: "e1", title: "Show", subtitle: "Hide" } as never,
      documentView: { component: VIEW, onExit, fieldType: "blocks" },
    });
    expect(screen.getByTestId("builder-view")).toBeInTheDocument();

    const moveTo = (name: string) => {
      window.history.pushState(
        null,
        "",
        `/admin/collections/pages/e1/builder?field=${name}`
      );
      act(() => {
        window.dispatchEvent(new Event("locationchange"));
      });
    };
    moveTo("second");
    refusedSaying(/isn't shown for this document/);

    moveTo("first");
    expect(screen.getByTestId("builder-view")).toBeInTheDocument();
  });

  it("offers only the fields the author may edit, and opens the only one", () => {
    window.history.pushState(null, "", "/admin/collections/pages/e1/builder");
    renderView({
      collection: {
        name: "pages",
        fields: [
          { name: "title", type: "text" },
          { name: "hero", type: "blocks", admin: { hidden: true } },
          { name: "body", type: "blocks" },
        ],
      } as never,
      documentView: { component: VIEW, onExit, fieldType: "blocks" },
    });
    // One field of two may be edited, so there is nothing to ask.
    expect(received).toHaveBeenLastCalledWith(
      expect.objectContaining({
        field: expect.objectContaining({ name: "body" }),
      })
    );
  });

  it("leaves a field the author may not edit out of the question", () => {
    window.history.pushState(null, "", "/admin/collections/pages/e1/builder");
    renderView({
      collection: {
        name: "pages",
        fields: [
          { name: "title", type: "text" },
          {
            name: "hero",
            label: "Hero",
            type: "blocks",
            admin: { readOnly: true },
          },
          { name: "body", label: "Body", type: "blocks" },
          { name: "aside", label: "Aside", type: "blocks" },
        ],
      } as never,
      documentView: { component: VIEW, onExit, fieldType: "blocks" },
    });
    expect(screen.getByRole("button", { name: "Body" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aside" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hero" })).toBeNull();
  });

  it("refuses a gated field the address names, rather than opening another", () => {
    // The author followed an address to this field; meeting a different one
    // in its place would hide why theirs did not open.
    window.history.pushState(
      null,
      "",
      "/admin/collections/pages/e1/builder?field=hero"
    );
    renderView({
      collection: {
        name: "pages",
        fields: [
          { name: "title", type: "text" },
          { name: "hero", type: "blocks", admin: { readOnly: true } },
          { name: "body", type: "blocks" },
        ],
      } as never,
      documentView: { component: VIEW, onExit, fieldType: "blocks" },
    });
    refusedSaying(/read-only/);
  });

  it("refuses a field the form never draws", () => {
    openWith([
      { name: "title", type: "text" },
      { name: "layout", type: "blocks", admin: { hidden: true } },
    ]);
    refusedSaying(/isn't shown for this document/);
  });

  it("refuses a field inside a read-only unnamed group, as the form draws it", () => {
    openWith([
      { name: "title", type: "text" },
      {
        type: "group",
        admin: { readOnly: true },
        fields: [{ name: "layout", type: "blocks" }],
      },
    ]);
    refusedSaying(/read-only/);
  });
});

describe("a document view that copies the form as it mounts, when the entry is gained", () => {
  const COPYING = "@acme/copy/admin#Copying";

  /** A view that keeps its own copy of the form, read once as it mounts. */
  function CopyingView(): ReactElement {
    const { getValues } = useFormContext();
    const [copy] = useState(() => String(getValues("title")));
    return <p data-testid="copied">{copy}</p>;
  }

  it("mounts again on the loaded copy, not the one from before", async () => {
    // Unlocked over its own copy of what was read while the colleague held
    // the entry, the view's next write would put that copy back.
    registerComponent(COPYING, CopyingView);
    const reload = vi.fn(() => Promise.resolve());
    const view = (title: string, readAt: number) => (
      <EntryForm
        collection={collection}
        entry={
          { id: "e1", title, updatedAt: "2026-01-01T00:00:00.000Z" } as never
        }
        mode="edit"
        onCancel={onCancel}
        documentView={{ component: COPYING, onExit }}
        latest={{ readAt, failed: false, reload }}
      />
    );
    useDocumentLock.mockReturnValue({
      state: { status: "held-by-other", holder: bob, requestSent: false },
      gains: 0,
      takeOver: vi.fn(),
      requestAccess: vi.fn(),
    });
    const { rerender } = render(view("Hello", 1), { wrapper: Providers });
    expect(screen.getByTestId("copied")).toHaveTextContent("Hello");

    useDocumentLock.mockReturnValue({
      state: { status: "held-by-me", someoneWaiting: false },
      gains: 1,
      takeOver: vi.fn(),
      requestAccess: vi.fn(),
    });
    rerender(view("Hello", 1));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

    // Bob's save arrives with the same timestamp, as two saves inside one
    // second do on a column kept to the second.
    rerender(view("Bob's page", 2));
    await waitFor(() =>
      expect(screen.getByTestId("copied")).toHaveTextContent("Bob's page")
    );
  });
});
