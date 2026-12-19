/**
 * Unsaved edits, and a newer version of the document somebody else made that
 * a read brings before anything told of it.
 *
 * The page reads its document again on its own: the window gets the focus
 * back, another part of the page changed. Such a read used to start the form
 * again from what it brought, so a title being typed was replaced by an API
 * key's with nothing said. Now the edits stay, with the version they began
 * from, the editor is told, and the next save is refused and asked about.
 *
 * The whole form, for a collection entry and a Single, over a small server
 * that judges a save by the version it names. Each runs twice: a write moves
 * the document's time, or leaves it, as a pending change over a published
 * document and a write in the same second do.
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
  within,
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
vi.mock("@admin/services/versionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return {
    ...actual,
    versionApi: {
      ...actual.versionApi,
      saveAutosave,
      discardWorkingDraft: discard,
    },
  };
});

import type { DocumentLockChangeNotice } from "@admin/hooks/queries/useDocumentLock";
import { useDocumentCheckpoint } from "@admin/hooks/useDocumentCheckpoint";

import { SingleForm } from "../../../singles/SingleForm";
import type { ContributedAction } from "../DocumentActionBar";
import {
  EditsLeftBehindNote,
  useEditsLeftBehindHandle,
} from "../edits-left-behind";
import { EntryForm } from "../EntryForm";
import { judged, server, stored } from "./fixtures/judging-server";
import { useReportUnsavedWork } from "../UnsavedWorkContext";
import { useDocumentActions } from "../useDocumentActionHooks";

type Doc = Record<string, unknown>;
type Kind = "entry" | "single";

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
    { name: "heading", type: "text", label: "Heading" },
    { name: "summary", type: "text", label: "Summary" },
    // What the view is drawn for.
    { name: "layout", type: "textarea", label: "Layout" },
  ],
};

/**
 * A view that draws the title beside a canvas of its own, whose edits it
 * reports as unsaved work the form lacks, as an open page builder does.
 */
function BuilderView({ control }: { control: Control }): ReactElement {
  const heading = useController({ name: "heading", control }).field;
  const summary = useController({ name: "summary", control }).field;
  const [canvas, setCanvas] = useState("");
  useReportUnsavedWork("canvas", canvas !== "");
  const actions = useDocumentActions();
  const [refusal, setRefusal] = useState("");
  const run = async (action: string) => {
    const outcome = await actions?.run(action);
    setRefusal(outcome?.ok === false ? outcome.message : "");
  };
  const point = useDocumentCheckpoint({ snapshot: {}, debounceMs: 0 });
  return (
    <>
      <input
        aria-label="Heading"
        value={String(heading.value ?? "")}
        onChange={heading.onChange}
      />
      <output aria-label="Summary">{String(summary.value ?? "")}</output>
      <input
        aria-label="Canvas"
        value={canvas}
        onChange={event => setCanvas(event.target.value)}
      />
      <button type="button" onClick={() => point.schedule()}>
        Record
      </button>
      <output aria-label="Refusal">{refusal}</output>
      {["save", "publish", "discard-draft", "schedule-publish"].map(action => (
        <button key={action} type="button" onClick={() => void run(action)}>
          {`Run ${action}`}
        </button>
      ))}
    </>
  );
}

/** What "Schedule…" is told when it is chosen. */
const onSchedule = vi.fn();
const SCHEDULE: ContributedAction = {
  action: {
    id: "schedule-publish",
    label: "Schedule…",
    placement: "publish-menu",
  },
  binding: { onSelect: onSchedule },
};

/** The document is read again, for whatever reason the page has. */
let readAgain: () => void = () => {};
/** The read answers that the document is gone, and the page leaves the editor. */
let goAway: () => void = () => {};

function Page({ kind }: { kind: Kind }): ReactElement {
  const [read, setRead] = useState({ document: server.doc, at: 1 });
  readAgain = () =>
    setRead(last => ({ document: { ...server.doc }, at: last.at + 1 }));
  const [gone, setGone] = useState(false);
  goAway = () => setGone(true);
  const leftBehind = useEditsLeftBehindHandle("pages/p1");
  if (gone) return <EditsLeftBehindNote handle={leftBehind} missing />;
  const shared = {
    editsLeftBehind: leftBehind,
    documentView: { component: VIEW, onExit: vi.fn(), fieldType: "textarea" },
    documentActions: [SCHEDULE],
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

let client = createTestQueryClient();

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={client}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

/** The editor's claim on the document, and what its beat last told. */
let claimed: { change: DocumentLockChangeNotice | null } = { change: null };
const claim = () => ({
  state: { status: "held-by-me", someoneWaiting: false },
  gains: 0,
  takeOver: vi.fn(),
  requestAccess: vi.fn(),
  change: claimed.change,
  settleChange: () => {
    claimed = { change: null };
  },
});
/** The lock's beat names who made the version stored now. */
const beat = (name: string) =>
  act(() => {
    claimed = {
      change: {
        change: {
          currentVersion: String(server.doc._rev),
          changedBy: { kind: "person", name },
          changedAt: "2026-12-01T09:30:00.000Z",
        },
        whileAway: false,
      },
    };
    readAgain();
  });

beforeEach(() => {
  vi.clearAllMocks();
  client = createTestQueryClient();
  registerComponent(VIEW, BuilderView as never);
  claimed = { change: null };
  useDocumentLock.mockImplementation(claim);
  update.mockImplementation(judged);
  saveAutosave.mockResolvedValue({
    updatedAt: "2026-12-01T09:59:00.000Z",
    locale: null,
  });
});
afterEach(() => {
  cleanup();
  clearRegistry();
});

const heading = () => screen.getByLabelText<HTMLInputElement>("Heading");
const summary = () => screen.getByLabelText("Summary").textContent;
const run = (action: string) =>
  userEvent.click(screen.getByRole("button", { name: `Run ${action}` }));
const strip = () =>
  screen.queryByTestId("document-lock-banner")?.textContent ?? "";
const choose = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));

const DRAFT = { status: "draft" };
/** A live document with a pending change over it. */
const PENDING = { status: "published", _isWorkingDraft: true };

async function open(
  kind: Kind,
  timeMoves: boolean,
  standing: Doc = DRAFT
): Promise<void> {
  server.timeMoves = timeMoves;
  server.doc = {
    id: "p1",
    heading: "Opened",
    summary: "Opened",
    updatedAt: "2026-12-01T09:00:00.000Z",
    _rev: "3",
    ...standing,
  };
  render(<Page kind={kind} />, { wrapper: Providers });
  await screen.findByLabelText("Heading");
}
/** A title typed and not saved, then somebody else's write, read back. */
async function typedOver(
  change: Doc = { heading: "The key's" }
): Promise<void> {
  await userEvent.type(heading(), " + mine");
  stored(change);
  act(() => readAgain());
}

describe.each([
  ["entry", true],
  ["entry", false],
  ["single", true],
  ["single", false],
] as const)("unsaved edits on a %s, time moves %s", (kind, timeMoves) => {
  describe.each([
    ["a draft", DRAFT],
    ["a pending change", PENDING],
  ])("on %s", (_, standing) => {
    it("keeps a typed title when a read brings another one, and says so", async () => {
      await open(kind, timeMoves, standing);
      await typedOver({ heading: "The key's", summary: "The key's" });

      expect(heading().value).toBe("Opened + mine");
      // The copy stays whole: nothing of the newer one is mixed into it.
      expect(summary()).toBe("Opened");
      expect(strip()).toContain(
        "This document changed. Your unsaved edits are still here."
      );
      expect(
        screen.getByRole("button", { name: "Load current version" })
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Keep editing" })).toBeTruthy();
    });

    it.each(["save", "publish"])(
      "refuses the next %s, which names the version the edits began from",
      async action => {
        await open(kind, timeMoves, standing);
        await typedOver();
        await run(action);

        expect(await screen.findByRole("alertdialog")).toBeTruthy();
        expect(update.mock.lastCall?.[0]).toMatchObject({ _rev: "3" });
        expect(server.doc.heading).toBe("The key's");
        expect(heading().value).toBe("Opened + mine");
      }
    );
  });

  it("asks once, and names who made it once the lock knows", async () => {
    await open(kind, timeMoves);
    await typedOver();
    beat("Ana Ruiz");

    await waitFor(() =>
      expect(strip()).toMatch(/Ana Ruiz changed this document at/)
    );
    expect(strip()).toContain("Your unsaved edits are still here.");
    expect(screen.getAllByTestId("document-lock-banner")).toHaveLength(1);
  });

  it("says no more about a change the author kept editing over, until there is another", async () => {
    await open(kind, timeMoves);
    await typedOver();
    await choose("Keep editing");
    expect(strip()).toBe("");

    beat("Ana Ruiz");
    act(() => readAgain());
    expect(strip()).toBe("");
    expect(heading().value).toBe("Opened + mine");

    stored({ heading: "Bea's" });
    beat("Bea Lind");
    await waitFor(() =>
      expect(strip()).toMatch(/Bea Lind changed this document at/)
    );
    // Several saves later, the edits still began from the first version.
    await run("save");
    await screen.findByRole("alertdialog");
    expect(update.mock.lastCall?.[0]).toMatchObject({ _rev: "3" });
  });

  it("keeps the edits as a recovery point of the version they began from, then loads the current one", async () => {
    await open(kind, timeMoves);
    await typedOver();
    await choose("Load current version");

    await waitFor(() => expect(heading().value).toBe("The key's"));
    expect(saveAutosave.mock.lastCall?.[1]).toMatchObject({
      heading: "Opened + mine",
      _rev: "3",
    });
    expect(strip()).toBe("");
    await userEvent.type(heading(), "!");
    await run("save");
    await waitFor(() => expect(server.doc.heading).toBe("The key's!"));
  });

  it("records later points from the version the edits began from", async () => {
    await open(kind, timeMoves);
    await typedOver();
    await choose("Record");

    await waitFor(() => expect(saveAutosave).toHaveBeenCalled());
    expect(saveAutosave.mock.lastCall?.[1]).toMatchObject({ _rev: "3" });
  });

  it("holds it for work only a field holds", async () => {
    await open(kind, timeMoves);
    await userEvent.type(screen.getByLabelText("Canvas"), "moved");
    stored({ heading: "The key's" });
    act(() => readAgain());

    expect(heading().value).toBe("Opened");
    expect(strip()).toContain("This document changed.");
  });

  it("says when the change took a published document down", async () => {
    await open(kind, timeMoves, { status: "published" });
    await typedOver({ status: "draft" });

    expect(strip()).toContain(
      "This document changed. It is no longer published. Your unsaved edits are still here."
    );
    beat("Ana Ruiz");
    await waitFor(() =>
      expect(strip()).toMatch(
        /Ana Ruiz changed this document at .+\. It is no longer published\./
      )
    );
  });

  it("stops asking once the edits were saved over the change on purpose", async () => {
    await open(kind, timeMoves);
    await typedOver();
    await run("save");
    await screen.findByRole("alertdialog");
    await choose("Save anyway");
    await choose("Replace their changes");

    await waitFor(() => expect(server.doc.heading).toBe("Opened + mine"));
    await waitFor(() => expect(strip()).toBe(""));
    act(() => readAgain());
    await userEvent.type(heading(), "!");
    await run("save");
    await waitFor(() => expect(server.doc.heading).toBe("Opened + mine!"));
  });

  it("stops asking once the refused save's dialog loaded the current version", async () => {
    await open(kind, timeMoves);
    await typedOver();
    await run("save");
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Load current version" })
    );

    await waitFor(() => expect(heading().value).toBe("The key's"));
    await waitFor(() => expect(strip()).toBe(""));
  });

  it("holds Schedule while it asks, since a schedule names no version to refuse", async () => {
    await open(kind, timeMoves);
    await typedOver();
    await run("schedule-publish");
    expect(onSchedule).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Refusal").textContent).toBe(
      "This document changed. Load the current version or keep editing first."
    );

    await choose("Keep editing");
    await run("schedule-publish");
    expect(onSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ dirty: true })
    );
  });

  it("tells Schedule of work only a field holds, which it won't ship", async () => {
    await open(kind, timeMoves);
    await userEvent.type(screen.getByLabelText("Canvas"), "moved");
    await run("schedule-publish");
    expect(onSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ dirty: true })
    );
  });

  describe("when the document goes while there are unsaved edits", () => {
    const note = () => document.body.textContent ?? "";
    /** A recovery point of what is on screen, stored by the server. */
    const record = async () => {
      await choose("Record");
      await waitFor(() => expect(saveAutosave).toHaveBeenCalled());
      await act(async () => {
        await saveAutosave.mock.results.at(-1)?.value;
      });
    };

    it("says up to when they are kept, and where they are offered", async () => {
      await open(kind, timeMoves);
      await userEvent.type(heading(), " + mine");
      await record();
      act(() => goAway());

      expect(note()).toMatch(
        /Your unsaved edits up to .*2026.* are kept as a recovery point\. They're offered once you can open this document again, for example after it's restored from the trash\./
      );
    });

    it("says they weren't kept where nothing was recorded since the last save", async () => {
      await open(kind, timeMoves);
      await userEvent.type(heading(), " + mine");
      await record();
      await run("save");
      await waitFor(() => expect(server.doc.heading).toBe("Opened + mine"));
      await userEvent.type(heading(), "!");
      act(() => goAway());

      expect(note()).toContain("Your last unsaved edits weren't kept.");
    });

    it("says nothing of edits where there were none", async () => {
      await open(kind, timeMoves);
      act(() => goAway());
      expect(note()).toBe("");
    });
  });

  describe("takes the newer version at once", () => {
    /** Taken in, nothing said, and the next save made from it. */
    async function expectTaken(shown: string): Promise<void> {
      await waitFor(() => expect(heading().value).toBe(shown));
      expect(strip()).toBe("");
      await userEvent.type(heading(), "!");
      await run("save");
      await waitFor(() => expect(server.doc.heading).toBe(`${shown}!`));
    }

    it("with nothing unsaved", async () => {
      await open(kind, timeMoves);
      stored({ heading: "The key's" });
      act(() => readAgain());
      await expectTaken("The key's");
    });

    it("with an edit taken back", async () => {
      await open(kind, timeMoves);
      await userEvent.type(heading(), "x{Backspace}");
      stored({ heading: "The key's" });
      act(() => readAgain());
      await expectTaken("The key's");
    });

    it("where it holds the very title typed", async () => {
      await open(kind, timeMoves);
      await typedOver({ heading: "Opened + mine" });
      await expectTaken("Opened + mine");
    });
  });

  describe("when the author discards the pending change", () => {
    /** Discard it, with a title and a canvas unsaved, and see it through. */
    async function discarded(): Promise<void> {
      discard.mockImplementation(async () => ({
        message: "Discarded",
        item: stored({ heading: "Live", _isWorkingDraft: false }),
      }));
      await userEvent.type(heading(), " + mine");
      await userEvent.type(screen.getByLabelText("Canvas"), "moved");
      await run("discard-draft");
      const confirm = await screen.findByRole("alertdialog");
      await userEvent.click(
        [...confirm.querySelectorAll("button")].find(each =>
          /discard/i.test(each.textContent ?? "")
        ) as HTMLElement
      );
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    }

    it("loads its copy over whatever was unsaved, and tells of no change", async () => {
      await open(kind, timeMoves, PENDING);
      await discarded();
      act(() => readAgain());

      await waitFor(() => expect(heading().value).toBe("Live"));
      expect(strip()).toBe("");
    });

    it("does so where the copy reaches the form before the discard settles", async () => {
      await open(kind, timeMoves, PENDING);
      // The moment the answer enters the cache, which the page reads from.
      const seed = client.setQueriesData.bind(client);
      vi.spyOn(client, "setQueriesData").mockImplementation((...written) => {
        const result = seed(...written);
        act(() => readAgain());
        expect(heading().value).toBe("Live");
        expect(strip()).toBe("");
        return result;
      });
      await discarded();
      // The page reads it again after a discard, unchanged.
      act(() => readAgain());

      expect(client.setQueriesData).toHaveBeenCalled();
      expect(heading().value).toBe("Live");
      expect(strip()).toBe("");
    });

    it("keeps what was typed since when somebody else's version is read in place of its copy", async () => {
      await open(kind, timeMoves, PENDING);
      await discarded();
      await userEvent.type(heading(), " + since");
      const typed = heading().value;
      stored({ heading: "The key's" });
      act(() => readAgain());

      expect(heading().value).toBe(typed);
      expect(strip()).toContain("This document changed.");
    });
  });

  it("keeps what was typed while a save that made the first pending change ran", async () => {
    await open(kind, timeMoves, { status: "published" });
    let answer: () => void = () => {};
    update.mockImplementation(async (data: Doc) => {
      await new Promise<void>(done => {
        answer = done;
      });
      return judged({ ...data, status: "published", _isWorkingDraft: true });
    });
    await userEvent.type(heading(), " + mine");
    await run("save");
    await waitFor(() => expect(update).toHaveBeenCalled());
    await userEvent.type(heading(), " + since");
    await act(async () => answer());
    act(() => readAgain());

    expect(heading().value).toBe("Opened + mine + since");
    expect(strip()).toBe("");
  });
});
