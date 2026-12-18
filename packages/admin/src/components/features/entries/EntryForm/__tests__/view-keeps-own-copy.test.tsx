/**
 * A document view that keeps its own copy of what it edits, as the page
 * builder does, and a newer version of the document reaching the form.
 *
 * Such a view reads its field once, as it opens, and hands its copy back
 * before every save. Where the form took a colleague's version while the view
 * went on showing the older content, the hand-back put that older content
 * under the colleague's version, and the server accepted the save: their work
 * was gone, with nothing asked.
 *
 * The rule: a save never names a newer version than the content the view
 * shows. A newer version the view can show is drawn afresh; one it cannot,
 * since the view holds unsaved work, leaves the save naming the version that
 * work began from, for the server to refuse and the author to answer.
 *
 * The whole form, for a collection entry and a Single, over a small server
 * that judges a save by the version it names, as the real one does.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement, type ReactNode } from "react";
import { useController, type Control } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
} from "@admin/__tests__/utils";
import {
  clearRegistry,
  registerComponent,
} from "@admin/lib/plugins/component-registry";

const { useDocumentLock, update, discard, saveAutosave } = vi.hoisted(() => ({
  useDocumentLock: vi.fn(),
  update: vi.fn(),
  discard: vi.fn(),
  saveAutosave: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
}));
vi.mock("@admin/hooks/queries/useDiscardWorkingDraft", () => ({
  useDiscardWorkingDraft: () => ({ mutateAsync: discard, isPending: false }),
}));
vi.mock("@admin/services/versionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return { ...actual, versionApi: { ...actual.versionApi, saveAutosave } };
});

import { SingleForm } from "../../../singles/SingleForm";
import { DocumentSaveAndPublish } from "../DocumentSavePublish";
import { EntryForm } from "../EntryForm";
import { useReportUnsavedWork } from "../UnsavedWorkContext";
import { useCommitOnUnmount } from "./fixtures/own-copy-view";
import {
  useBeforeDocumentAction,
  useDocumentActions,
} from "../useDocumentActionHooks";

type Doc = Record<string, unknown>;

const VIEW = "@acme/pb/admin#Builder";
const schema = {
  name: "pages",
  slug: "pages",
  label: "Pages",
  status: true,
  draftsEnabled: true,
  versions: {
    enabled: true,
    drafts: { enabled: true, autosave: { enabled: true } },
  },
  fields: [
    { name: "layout", type: "text", label: "Layout" },
    { name: "summary", type: "text", label: "Summary" },
  ],
};

/** The document as stored, and whether a write moves its time. */
const server = { doc: {} as Doc, timeMoves: true };

function stored(data: Doc): Doc {
  const rev = Number(server.doc._rev) + 1;
  server.doc = {
    ...server.doc,
    ...data,
    _rev: String(rev),
    ...(server.timeMoves
      ? { updatedAt: `2026-12-01T09:0${String(rev)}:00.000Z` }
      : {}),
  };
  return server.doc;
}

/** A save as the server judges it: refused unless it names the version stored. */
async function judged({ _rev, _overwrite, ...data }: Doc) {
  if (_rev !== server.doc._rev && _overwrite !== true) {
    throw Object.assign(new Error("This document changed."), {
      status: 409,
      code: "STALE_VERSION",
      data: {
        currentVersion: server.doc._rev,
        changedBy: { kind: "person", name: "Ana Ruiz" },
      },
    });
  }
  return { message: "Saved", item: stored(data) };
}

/**
 * A view that keeps its own copy: read once as it opens, handed to the form
 * before every save whether or not it changed, and, unsaved, as it closes.
 */
function OwnCopyView({ control }: { control: Control }): ReactElement {
  const { field } = useController({ name: "layout", control });
  const [layout, setLayout] = useState(String(field.value ?? ""));
  const [saved, setSaved] = useState(layout);
  const unsaved = layout !== saved;
  useReportUnsavedWork("layout", unsaved);
  useBeforeDocumentAction(() => field.onChange(layout));
  useCommitOnUnmount(unsaved, () => field.onChange(layout));
  const actions = useDocumentActions();
  const storedAt = actions?.storedAt ?? null;
  const [seen, setSeen] = useState(storedAt);
  if (seen !== storedAt) {
    setSeen(storedAt);
    setSaved(layout);
  }
  return (
    <>
      <input
        aria-label="Canvas"
        value={layout}
        onChange={event => setLayout(event.target.value)}
      />
      <button type="button" onClick={() => void actions?.run("discard-draft")}>
        Discard draft
      </button>
      <DocumentSaveAndPublish />
    </>
  );
}

/** The document is read again, for whatever reason the page has. */
let readAgain: () => void = () => {};
/** The author leaves the view for the form. */
let leaveView: () => void = () => {};

function Page({ kind }: { kind: "entry" | "single" }): ReactElement {
  const [read, setRead] = useState({ document: server.doc, at: 1 });
  const [open, setOpen] = useState(true);
  readAgain = () =>
    setRead(last => ({ document: { ...server.doc }, at: last.at + 1 }));
  leaveView = () => setOpen(false);
  const shared = {
    ...(open ? { documentView: { component: VIEW, onExit: vi.fn() } } : {}),
    latest: {
      readAt: read.at,
      failed: false,
      reload: () => {
        readAgain();
        return Promise.resolve();
      },
    },
  };
  return kind === "entry" ? (
    <EntryForm
      {...shared}
      collection={schema as never}
      entry={read.document as never}
      mode="edit"
    />
  ) : (
    <SingleForm
      {...shared}
      schema={schema as never}
      document={read.document as never}
      onSubmit={async data => (await update(data)).item as never}
    />
  );
}

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  registerComponent(VIEW, OwnCopyView as never);
  useDocumentLock.mockReturnValue({
    state: { status: "held-by-me", someoneWaiting: false },
    gains: 0,
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
    change: null,
    settleChange: vi.fn(),
  });
  update.mockImplementation(judged);
  saveAutosave.mockResolvedValue({
    message: "",
    item: { updatedAt: "2026-12-01T09:59:00.000Z", locale: null },
  });
});
afterEach(() => {
  cleanup();
  clearRegistry();
});

const button = (action: "save" | "publish") =>
  document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
const press = (action: "save" | "publish") =>
  userEvent.click(button(action) as HTMLButtonElement);
const canvas = () => screen.getByLabelText<HTMLInputElement>("Canvas");
const edit = () => userEvent.type(canvas(), " + mine");
const anaSaves = () => stored({ layout: "Ana's" });

async function open(
  kind: "entry" | "single",
  standing: Doc,
  timeMoves: boolean
): Promise<void> {
  server.timeMoves = timeMoves;
  server.doc = {
    id: "p1",
    layout: "Opened",
    summary: "kept",
    updatedAt: "2026-12-01T09:00:00.000Z",
    _rev: "3",
    ...standing,
  };
  render(<Page kind={kind} />, { wrapper: Providers });
  await screen.findByLabelText("Canvas");
}

const CASES = (["entry", "single"] as const).flatMap(kind =>
  [true, false].map(timeMoves => ({ kind, timeMoves }))
);

describe.each(CASES)(
  "a view with its own copy, on a $kind, time moves $timeMoves",
  ({ kind, timeMoves }) => {
    const DRAFT = { status: "draft" };

    /** The author edits, a colleague saves, and the author's save is refused. */
    async function refused(): Promise<void> {
      await open(kind, DRAFT, timeMoves);
      await edit();
      anaSaves();
      await press("save");
      await screen.findByRole("alertdialog");
      act(() => readAgain());
    }

    it("shows the colleague's version once the author loads it, and keeps the author's own", async () => {
      await refused();
      await userEvent.click(
        screen.getByRole("button", { name: "Load current version" })
      );

      await waitFor(() => expect(canvas().value).toBe("Ana's"));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(saveAutosave.mock.calls[0]?.[1]).toMatchObject({
        layout: "Opened + mine",
        _rev: "3",
      });
    });

    it.each(["save", "publish"] as const)(
      "never replaces it by the next %s",
      async action => {
        await refused();
        await userEvent.click(
          screen.getByRole("button", { name: "Load current version" })
        );
        await waitFor(() =>
          expect(screen.queryByRole("alertdialog")).toBeNull()
        );
        if (button(action)?.getAttribute("aria-disabled") !== "true") {
          await press(action);
        }

        expect(server.doc.layout).toBe("Ana's");
      }
    );

    it("saves an edit made over the version loaded", async () => {
      await refused();
      await userEvent.click(
        screen.getByRole("button", { name: "Load current version" })
      );
      await waitFor(() => expect(canvas().value).toBe("Ana's"));
      await edit();
      await press("save");

      await waitFor(() => expect(server.doc.layout).toBe("Ana's + mine"));
    });

    it("keeps the author's copy on screen when it could not be kept", async () => {
      await refused();
      saveAutosave.mockRejectedValue(new Error("down"));
      await userEvent.click(
        screen.getByRole("button", { name: "Load current version" })
      );

      await screen.findByText(/could not be kept, so nothing was replaced/);
      expect(canvas().value).toBe("Opened + mine");
      expect(server.doc.layout).toBe("Ana's");
    });

    it.each(["save", "publish"] as const)(
      "refuses a %s from an edited view once the page was read again",
      async action => {
        await open(kind, DRAFT, timeMoves);
        await edit();
        anaSaves();
        act(() => readAgain());
        await press(action);

        await screen.findByRole("alertdialog");
        expect(server.doc.layout).toBe("Ana's");
        expect(canvas().value).toBe("Opened + mine");
      }
    );

    it("refuses it too once the author left the view for the form", async () => {
      await open(kind, DRAFT, timeMoves);
      await edit();
      anaSaves();
      act(() => readAgain());
      act(() => leaveView());
      await userEvent.click(
        await screen.findByRole("button", { name: /^Save( draft)?$/i })
      );

      await screen.findByRole("alertdialog");
      expect(server.doc.layout).toBe("Ana's");
    });

    it("shows a version read again over a view with nothing unsaved", async () => {
      await open(kind, DRAFT, timeMoves);
      anaSaves();
      act(() => readAgain());
      await waitFor(() => expect(canvas().value).toBe("Ana's"));

      await edit();
      await press("save");
      await waitFor(() => expect(server.doc.layout).toBe("Ana's + mine"));
    });

    it("keeps the view as it is for the author's own save coming back", async () => {
      await open(kind, DRAFT, timeMoves);
      const shown = canvas();
      await edit();
      await press("save");
      await waitFor(() => expect(server.doc.layout).toBe("Opened + mine"));
      act(() => readAgain());

      // The same element: not drawn again, so its undo history stays.
      expect(canvas()).toBe(shown);
      await edit();
      await press("save");
      await waitFor(() =>
        expect(server.doc.layout).toBe("Opened + mine + mine")
      );
    });

    it("keeps the view where the newer version changed something else", async () => {
      await open(kind, DRAFT, timeMoves);
      const shown = canvas();
      stored({ summary: "Ana's summary" });
      act(() => readAgain());

      expect(canvas()).toBe(shown);
    });
  }
);
