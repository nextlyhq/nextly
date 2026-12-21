/**
 * Restoring a version from History, then saving, with and without somebody
 * else saving in between: your own restore is yours, and their change after it
 * is never saved over unseen.
 *
 * The whole form, for a collection entry and for a Single: the real restore,
 * the real save and the real conflict dialog, over a small server that judges
 * a save by the version it names, as the real one does. The form decides
 * which copies are the author's own by the version the restore made, so every
 * case runs where a write moves the document's time and where it does not: a
 * document's `updatedAt` can be kept to the second, or be its published
 * copy's.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement, type ReactNode } from "react";
import { useFormContext } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
} from "@admin/__tests__/utils";
import type { DocumentViewHistoryProviderProps } from "@admin/components/features/versions/document-view-history";
import {
  clearRegistry,
  registerComponent,
} from "@admin/lib/plugins/component-registry";

const { useDocumentLock, update, restoreVersion, saveAutosave, history } =
  vi.hoisted(() => ({
    useDocumentLock: vi.fn(),
    update: vi.fn(),
    restoreVersion: vi.fn(),
    saveAutosave: vi.fn(),
    history: { current: null as unknown },
  }));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
}));
vi.mock("@admin/services/versionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return {
    ...actual,
    versionApi: {
      ...actual.versionApi,
      restore: restoreVersion,
      saveAutosave,
    },
  };
});
// The list and its question are tested on their own; here they say only how
// the view would run the restore they ask for.
vi.mock(
  "@admin/components/features/versions/document-view-history",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("@admin/components/features/versions/document-view-history")
    >()),
    DocumentViewHistoryProvider: (props: DocumentViewHistoryProviderProps) => {
      history.current = props;
      return props.children;
    },
  })
);

import { useDocumentCheckpoint } from "@admin/hooks/useDocumentCheckpoint";

import { SingleForm } from "../../../singles/SingleForm";
import { DocumentSaveAndPublish } from "../DocumentSavePublish";
import { EntryForm } from "../EntryForm";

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
    { name: "intro", type: "text", label: "Intro" },
    { name: "summary", type: "text", label: "Summary" },
  ],
};

/** The document as stored, and whether a write moves its time. */
const server = { doc: {} as Doc, timeMoves: true, translated: false, count: 3 };

const versionAt = (count: number) =>
  server.translated ? `${count}.en:${count}` : String(count);

/** Stores `data` as the document's pending change. */
function stored(data: Doc): Doc {
  server.count += 1;
  server.doc = {
    ...server.doc,
    ...data,
    ...(server.doc.status === "published" ? { _isWorkingDraft: true } : {}),
    _rev: versionAt(server.count),
    ...(server.timeMoves
      ? { updatedAt: `2026-12-01T09:${String(server.count)}0:00.000Z` }
      : {}),
  };
  return server.doc;
}

/** A save as the server judges it: refused unless it names the version stored. */
async function judged({
  _rev,
  _overwrite,
  status: _status,
  ...data
}: Doc): Promise<{ message: string; item: Doc }> {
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

/** A view with a field of the document, its Save, and a recovery point of its own. */
function BuilderView(): ReactElement {
  const { register, watch } = useFormContext();
  const point = useDocumentCheckpoint({
    snapshot: { intro: watch("intro") as string },
    debounceMs: 0,
  });
  return (
    <>
      <input aria-label="Intro" {...register("intro")} />
      <button type="button" onClick={() => point.schedule()}>
        Record
      </button>
      <DocumentSaveAndPublish />
    </>
  );
}

/** The document is read again, for whatever reason the page has. */
let readAgain: () => void = () => {};
/** The page draws again, as a beat of the lock makes it, with nothing read. */
let redraw: () => void = () => {};

function Page({ kind }: { kind: "entry" | "single" }): ReactElement {
  const [read, setRead] = useState({ document: server.doc, at: 1 });
  const [, setDrawn] = useState(0);
  redraw = () => setDrawn(count => count + 1);
  readAgain = () =>
    setRead(last => ({ document: { ...server.doc }, at: last.at + 1 }));
  const shared = {
    documentView: { component: VIEW, onExit: vi.fn() },
    latest: {
      readAt: read.at,
      failed: false,
      reload: () => {
        readAgain();
        return Promise.resolve();
      },
    },
  };
  const held = { ...schema, localized: server.translated };
  return kind === "entry" ? (
    <EntryForm
      {...shared}
      collection={held as never}
      entry={read.document as never}
      mode="edit"
    />
  ) : (
    <SingleForm
      {...shared}
      schema={held as never}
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

const lock = (change: object | null) => ({
  state: { status: "held-by-me", someoneWaiting: false },
  gains: 0,
  takeOver: vi.fn(),
  requestAccess: vi.fn(),
  change,
  settleChange: vi.fn(),
});

beforeEach(() => {
  vi.clearAllMocks();
  registerComponent(VIEW, BuilderView);
  useDocumentLock.mockReturnValue(lock(null));
  update.mockImplementation(judged);
  restoreVersion.mockImplementation((_scope, _versionNo, version) =>
    judged({ intro: "Restored", summary: "kept", _rev: version }).then(
      ({ item }) => ({ message: "", restoredFrom: 1, _rev: item._rev })
    )
  );
  saveAutosave.mockResolvedValue({
    message: "",
    item: { updatedAt: "2026-12-01T09:59:00.000Z", locale: null },
  });
});
afterEach(() => {
  cleanup();
  clearRegistry();
});

const save = () =>
  document.querySelector<HTMLButtonElement>('[data-action="save"]');
const intro = () => screen.getByLabelText<HTMLInputElement>("Intro");
const dialog = () => screen.queryByRole("alertdialog");

async function open(
  kind: "entry" | "single",
  standing: Doc,
  over: Partial<typeof server>
): Promise<void> {
  Object.assign(server, { count: 3, translated: false, timeMoves: true }, over);
  server.doc = {
    id: "p1",
    intro: "Before",
    summary: "kept",
    updatedAt: "2026-12-01T09:00:00.000Z",
    _rev: versionAt(3),
    ...standing,
  };
  render(<Page kind={kind} />, { wrapper: Providers });
  await screen.findByLabelText("Intro");
}

/** Restores version 1 as the draft, through the view's own restore. */
async function restore(choice: "save" | null = null): Promise<void> {
  let restoring: Promise<unknown> = Promise.resolve();
  await act(async () => {
    restoring = (
      history.current as DocumentViewHistoryProviderProps
    ).restoreAsDraft({ versionNo: 1, locale: null, choice });
  });
  await waitFor(async () => expect(await restoring).toEqual({ ok: true }));
  act(() => readAgain());
  await waitFor(() => expect(intro().value).toBe("Restored"));
}

const edit = () => userEvent.type(intro(), ", edited");
const pressSave = () => userEvent.click(save() as HTMLButtonElement);
/** Ana edits what the author is editing, as two people in one page's layout do. */
const anaSaves = () => stored({ intro: "Ana's" });

const STANDINGS = [
  ["never published", { status: "draft" }],
  ["published", { status: "published" }],
  [
    "published with a pending change",
    { status: "published", _isWorkingDraft: true },
  ],
] as const;

const CASES = (["entry", "single"] as const).flatMap(kind =>
  STANDINGS.flatMap(([name, standing]) =>
    [true, false].flatMap(timeMoves =>
      [false, true].map(translated => ({
        kind,
        name,
        standing,
        timeMoves,
        translated,
      }))
    )
  )
);

describe.each(CASES)(
  "restoring, then saving: $kind, $name, time moves $timeMoves, translated $translated",
  ({ kind, standing, timeMoves, translated }) => {
    const start = () => open(kind, standing, { timeMoves, translated });

    it("saves your own work over your own restore, with no conflict", async () => {
      await start();
      await restore();
      await edit();
      await pressSave();

      await waitFor(() => expect(server.doc.intro).toBe("Restored, edited"));
      expect(dialog()).toBeNull();
    });

    it("refuses your save after a colleague's, keeping your edits", async () => {
      await start();
      await restore();
      await edit();
      anaSaves();
      await pressSave();

      await screen.findByRole("alertdialog");
      expect(server.doc.intro).toBe("Ana's");
      expect(intro().value).toBe("Restored, edited");
    });

    it("refuses it too once the lock told of their change and the page was read again", async () => {
      await start();
      await restore();
      await edit();
      anaSaves();
      useDocumentLock.mockReturnValue(
        lock({
          change: {
            currentVersion: server.doc._rev,
            changedBy: { kind: "person", name: "Ana Ruiz" },
          },
          whileAway: false,
        })
      );
      act(() => redraw());
      act(() => readAgain());
      expect(intro().value).toBe("Restored, edited");
      await pressSave();

      await screen.findByRole("alertdialog");
      expect(server.doc.intro).toBe("Ana's");
    });

    it("never saves over it unseen where the page was read again first", async () => {
      await start();
      await restore();
      await edit();
      anaSaves();
      act(() => readAgain());
      if (save()?.textContent !== "Saved") await pressSave();

      expect(server.doc.intro).toBe("Ana's");
    });

    it("tells two restores apart from what a colleague saves after them", async () => {
      await start();
      await restore();
      await restore();
      await edit();
      anaSaves();
      act(() => readAgain());
      if (save()?.textContent !== "Saved") await pressSave();

      expect(server.doc.intro).toBe("Ana's");
    });

    it("records the edits made after it as begun from the restore's version", async () => {
      await start();
      await restore();
      const restored = server.doc._rev;
      await edit();
      await userEvent.click(screen.getByRole("button", { name: "Record" }));

      await waitFor(() => expect(saveAutosave).toHaveBeenCalled());
      expect(saveAutosave.mock.lastCall?.[1]).toMatchObject({
        intro: "Restored, edited",
        _rev: restored,
      });
    });
  }
);

describe.each(["entry", "single"] as const)(
  "Save and restore within one second, on a %s",
  kind => {
    beforeEach(async () => {
      // The save moves the document's time and the restore right after it
      // does not, and the first copy read back is the restore's: it carries
      // the time the save stored, and is still not the save's.
      await open(kind, { status: "draft" }, {});
      await userEvent.type(intro(), ", mine");
      const restoring = restoreVersion.getMockImplementation();
      restoreVersion.mockImplementation((...args) => {
        server.timeMoves = false;
        return restoring?.(...args);
      });
      await restore("save");
      await edit();
    });

    it("saves your own work after it, with no conflict", async () => {
      await pressSave();

      await waitFor(() => expect(server.doc.intro).toBe("Restored, edited"));
      expect(dialog()).toBeNull();
    });

    it("refuses your save over a colleague's made in that second too", async () => {
      anaSaves();
      act(() => readAgain());
      await pressSave();

      await screen.findByRole("alertdialog");
      expect(server.doc.intro).toBe("Ana's");
      expect(intro().value).toBe("Restored, edited");
    });
  }
);

describe.each(["entry", "single"] as const)(
  "a restore whose answer was lost, on a %s",
  kind => {
    it("refuses the next save rather than guessing, and restores nothing on screen", async () => {
      // The server restored the version, and the network failed before it
      // could say which version that made.
      await open(kind, { status: "draft" }, { timeMoves: false });
      restoreVersion.mockImplementationOnce(async (_scope, _no, version) => {
        await judged({ intro: "Restored", _rev: version });
        throw new Error("Failed to fetch");
      });
      let outcome: unknown;
      await act(async () => {
        outcome = await (
          history.current as DocumentViewHistoryProviderProps
        ).restoreAsDraft({ versionNo: 1, locale: null, choice: null });
      });
      expect(outcome).toMatchObject({ ok: false });
      await waitFor(() => expect(intro().value).toBe("Before"));

      await userEvent.type(intro(), ", edited");
      // Read again at the same time as the copy on screen: still not taken in.
      act(() => readAgain());
      await pressSave();

      await screen.findByRole("alertdialog");
      expect(server.doc.intro).toBe("Restored");
      expect(intro().value).toBe("Before, edited");
    });

    it("judges a restore that answered with no version as anyone's", async () => {
      await open(kind, { status: "draft" }, { timeMoves: false });
      restoreVersion.mockImplementationOnce(async (_scope, _no, version) => {
        await judged({ intro: "Restored", _rev: version });
        return { message: "", restoredFrom: 1 };
      });
      await restore();
      await edit();
      anaSaves();
      act(() => readAgain());
      await pressSave();

      await screen.findByRole("alertdialog");
      expect(server.doc.intro).toBe("Ana's");
    });
  }
);
