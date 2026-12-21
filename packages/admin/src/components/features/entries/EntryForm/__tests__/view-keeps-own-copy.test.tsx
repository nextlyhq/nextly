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
 * The rule: the version a save names belongs to the view's own copy. It is
 * set as the view reads the document, and moved by a save the server
 * accepted, by a fresh view, or by a read that changed nothing the save will
 * send. Any other read leaves the save naming the version the view's content
 * began from, for the server to refuse and the author to answer.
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
// The person may publish: without it no Publish is drawn to press.
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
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

import { useDocumentCheckpoint } from "@admin/hooks/useDocumentCheckpoint";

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
  workflow: null,
  versions: {
    enabled: true,
    drafts: { enabled: true, autosave: { enabled: true } },
  },
  fields: [
    { name: "layout", type: "textarea", label: "Layout" },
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
  const summary = useController({ name: "summary", control }).field;
  const point = useDocumentCheckpoint({ snapshot: { layout }, debounceMs: 0 });
  return (
    <>
      <input
        aria-label="Summary"
        value={String(summary.value ?? "")}
        onChange={summary.onChange}
      />
      <button type="button" onClick={() => point.schedule()}>
        Record
      </button>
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
/** The form is handed another document, or the same one in another language. */
let showInstead: (document: Doc, locale?: string) => void = () => {};
/** The author leaves the view for the form. */
let leaveView: () => void = () => {};

function Page({ kind }: { kind: "entry" | "single" }): ReactElement {
  const [read, setRead] = useState({ document: server.doc, at: 1 });
  const [open, setOpen] = useState(true);
  readAgain = () =>
    setRead(last => ({ document: { ...server.doc }, at: last.at + 1 }));
  leaveView = () => setOpen(false);
  const [locale, setLocale] = useState<string>();
  showInstead = (document, language) => {
    server.doc = document;
    setLocale(language);
    setRead(last => ({ document, at: last.at + 1 }));
  };
  const shared = {
    ...(locale === undefined ? {} : { locale }),
    ...(open
      ? {
          documentView: {
            component: VIEW,
            onExit: vi.fn(),
            fieldType: "textarea",
          },
        }
      : {}),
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

/** The editor's claim on the document, as the lock reports it. */
const claim = (status: string) => ({
  state: { status, someoneWaiting: false },
  gains: 0,
  takeOver: vi.fn(),
  requestAccess: vi.fn(),
  change: null,
  settleChange: vi.fn(),
});

beforeEach(() => {
  vi.clearAllMocks();
  registerComponent(VIEW, OwnCopyView as never);
  useDocumentLock.mockReturnValue(claim("held-by-me"));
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
/**
 * Waits until a control that just moved or changed its words stands still:
 * until then it refuses a pointer press.
 */
const standsStill = (action: "save" | "publish") =>
  waitFor(
    () => expect(button(action)?.hasAttribute("data-settling")).not.toBe(true),
    { timeout: 2_000 }
  );
async function press(action: "save" | "publish"): Promise<void> {
  await standsStill(action);
  const drawn = button(action);
  if (drawn === null) throw new Error(`${action} is not drawn`);
  await userEvent.click(drawn);
}
const canvas = () => screen.getByLabelText<HTMLInputElement>("Canvas");
const edit = () => userEvent.type(canvas(), " + mine");
const editSummary = () =>
  userEvent.type(screen.getByLabelText("Summary"), " + mine");
/** Lets a Publish that just changed its words stand still long enough to press. */
const settled = () => act(() => new Promise(done => setTimeout(done, 700)));
/** What the last save came to: stored, or refused with the conflict shown. */
async function settledSave(): Promise<"stored" | "refused"> {
  const last = update.mock.results.at(-1)?.value as Promise<unknown>;
  const outcome = await last.then(
    () => "stored" as const,
    () => "refused" as const
  );
  if (outcome === "refused") await screen.findByRole("alertdialog");
  return outcome;
}
/** Somebody else's write, by a colleague, an API key, an agent or a release. */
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
        await standsStill(action);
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

    it.each([
      ["keyboard", "as Save's answer arrives", false],
      ["keyboard", "once the page was read again after it", true],
      ["mouse", "as Save's answer arrives", false],
      ["mouse", "once the page was read again after it", true],
    ])(
      "publishes everything on the canvas, pressed by %s %s",
      async (by, _when, readFirst) => {
        await open(
          kind,
          { status: "published", _isWorkingDraft: true },
          timeMoves
        );
        // A live page keeps its edits as a pending change until Publish.
        const live: unknown[] = [];
        let answer: () => void = () => {};
        update.mockImplementation(async (data: Doc) => {
          const publishes = data.status === "published";
          if (!publishes) {
            await new Promise<void>(done => {
              answer = done;
            });
          }
          const result = await judged({ ...data, status: "published" });
          if (publishes) live.push(result.item.layout);
          return result;
        });
        await settled();
        await edit();
        await press("save");
        await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        // Typed while the save is on its way: in the canvas alone.
        await userEvent.type(canvas(), "!");
        await act(async () => answer());
        if (readFirst) act(() => readAgain());

        // Publish said the same throughout, so it never has to settle.
        expect(button("publish")?.hasAttribute("data-settling")).toBe(false);
        await waitFor(async () => {
          if (by === "mouse") await userEvent.click(button("publish")!);
          else {
            button("publish")?.focus();
            await userEvent.keyboard("{Enter}");
          }
          expect(live).toHaveLength(1);
        });
        expect(live).toEqual(["Opened + mine!"]);
        expect(server.doc.layout).toBe("Opened + mine!");
      }
    );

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
      // The form's own shortcut, which saves where the view's bar is gone.
      await userEvent.keyboard("{Control>}s{/Control}");

      await screen.findByRole("alertdialog");
      expect(server.doc.layout).toBe("Ana's");
    });

    it("never saves an unedited view over a version read again", async () => {
      // It hands its copy back before every save, edited or not: here a save
      // of another field would carry the old layout.
      await open(kind, DRAFT, timeMoves);
      anaSaves();
      act(() => readAgain());
      await editSummary();
      await press("save");

      await screen.findByRole("alertdialog");
      expect(server.doc.layout).toBe("Ana's");
    });

    it("leaves a way on after that refusal", async () => {
      await open(kind, DRAFT, timeMoves);
      await edit();
      anaSaves();
      act(() => readAgain());
      await press("save");
      await userEvent.click(
        await screen.findByRole("button", { name: "Load current version" })
      );
      await waitFor(() => expect(canvas().value).toBe("Ana's"));
      await edit();
      await press("save");

      await waitFor(() => expect(server.doc.layout).toBe("Ana's + mine"));
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    it("saves twice and then publishes, with a recovery point between, and no conflict with yourself", async () => {
      await open(kind, DRAFT, timeMoves);
      await edit();
      await press("save");
      await waitFor(() => expect(server.doc.layout).toBe("Opened + mine"));
      act(() => readAgain());
      await edit();
      await userEvent.click(screen.getByRole("button", { name: "Record" }));
      await waitFor(() => expect(saveAutosave).toHaveBeenCalled());
      expect(saveAutosave.mock.lastCall?.[1]).toMatchObject({ _rev: "4" });
      await press("save");
      await waitFor(() =>
        expect(server.doc.layout).toBe("Opened + mine + mine")
      );
      // Sometimes the second save's own copy is not read back before this.
      await settled();
      await press("publish");

      await waitFor(() => expect(server.doc.status).toBe("published"));
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    it("saves over the author's own write from elsewhere on the page, which left the layout alone", async () => {
      // Publishing chosen parts, a review step: the document's version moves
      // and the view's content does not.
      await open(kind, DRAFT, timeMoves);
      await edit();
      await press("save");
      await waitFor(() => expect(server.doc.layout).toBe("Opened + mine"));
      stored({ reviewed: true });
      act(() => readAgain());
      await edit();
      await press("save");

      const outcome = await settledSave();
      // Where a read cannot move the form (the same time on both copies), the
      // save is refused instead, which costs a question and no work.
      expect(outcome === "stored" || !timeMoves).toBe(true);
    });

    it("keeps a colleague's change to another field, saving an edited layout over it", async () => {
      await open(kind, DRAFT, timeMoves);
      await edit();
      stored({ summary: "Ana's summary" });
      act(() => readAgain());
      await press("save");
      await settledSave();

      expect(server.doc.summary).toBe("Ana's summary");
    });

    it("never saves the layout a colleague replaced while another field is unsaved", async () => {
      await open(kind, DRAFT, timeMoves);
      await editSummary();
      anaSaves();
      act(() => readAgain());
      // Where the read starts the form again, the edit to the other field goes
      // with it and nothing is left to save; where it does not, the save is
      // refused. Neither sends the older layout.
      if (button("save")?.getAttribute("aria-disabled") !== "true") {
        await press("save");
        expect(await settledSave()).toBe("refused");
      }

      expect(server.doc.layout).toBe("Ana's");
    });

    it("compares no content once the claim was lost: only a fresh view starts over", async () => {
      await open(kind, DRAFT, timeMoves);
      await edit();
      useDocumentLock.mockReturnValue(claim("unavailable"));
      act(() => readAgain());
      useDocumentLock.mockReturnValue(claim("held-by-me"));
      stored({ summary: "Ana's summary" });
      act(() => readAgain());
      await press("save");

      await screen.findByRole("alertdialog");
      expect(server.doc.summary).toBe("Ana's summary");
    });

    it("refuses where the layout can no longer be read", async () => {
      await open(kind, DRAFT, timeMoves);
      await edit();
      const { layout: _hidden, ...readable } = stored({ summary: "Ana's" });
      server.doc = readable;
      act(() => readAgain());
      await press("save");

      await screen.findByRole("alertdialog");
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

describe.each(["entry", "single"] as const)(
  "another document or language in the same form, with the view open, on a %s",
  kind => {
    const first = {
      id: "p1",
      layout: "Opened",
      summary: "kept",
      status: "draft",
      updatedAt: "2026-12-01T09:00:00.000Z",
      _rev: "3",
    };
    /** Edits and saves twice, with nobody else writing. */
    async function savesTwice(began: string): Promise<void> {
      await waitFor(() => expect(canvas().value).toBe(began));
      await edit();
      await press("save");
      await waitFor(() => expect(server.doc.layout).toBe(`${began} + mine`));
      act(() => readAgain());
      await edit();
      await press("save");
      await waitFor(() =>
        expect(server.doc.layout).toBe(`${began} + mine + mine`)
      );
      expect(screen.queryByRole("alertdialog")).toBeNull();
    }

    it.each([
      ["another layout", "Geöffnet"],
      ["the same layout", "Opened"],
    ])(
      "saves in the language moved to, with %s, and in the first on returning",
      async (_name, layout) => {
        await open(kind, first, true);
        act(() => showInstead({ ...first, layout, _rev: "7" }, "de"));
        await savesTwice(layout);

        act(() => showInstead({ ...first, _rev: "8" }, "en"));
        await savesTwice("Opened");
      }
    );

    it("never hands the language left to the one moved to", async () => {
      await open(kind, first, true);
      await edit();
      act(() => showInstead({ ...first, layout: "Geöffnet", _rev: "7" }, "de"));
      await waitFor(() => expect(canvas().value).toBe("Geöffnet"));
      await editSummary();
      await press("save");
      await settledSave();

      expect(server.doc.layout).toBe("Geöffnet");
    });

    it("saves in another document moved to, and in the first on returning", async () => {
      await open(kind, first, true);
      act(() =>
        showInstead({ ...first, id: "p2", layout: "Second", _rev: "1" })
      );
      await savesTwice("Second");

      act(() => showInstead(first));
      await savesTwice("Opened");
    });
  }
);
