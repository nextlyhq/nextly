/**
 * Saving a change to a live document and then publishing it, through the whole form with its real
 * recorder and its real Publish, for a collection entry and for a Single: what is on screen after
 * the save and the read that follows, whether anything is recorded by itself, and what "Publish
 * changes" sends.
 *
 * The server here stores what it is sent. It answers a save it holds with the pending change, or
 * with the live row, whose text is missing: not what was saved, so the form must not start from it.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
} from "@admin/__tests__/utils";

const { useDocumentLock, update, saveAutosave } = vi.hoisted(() => ({
  useDocumentLock: vi.fn(),
  update: vi.fn(),
  saveAutosave: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
}));
vi.mock("@admin/hooks/useCan", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCan")>()),
  useCan: () => true,
}));
vi.mock("@admin/services/versionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return {
    ...actual,
    versionApi: {
      ...actual.versionApi,
      saveAutosave,
      getAutosave: () => Promise.resolve(null),
    },
  };
});

import { SingleForm } from "../../../singles/SingleForm";
import { EntryForm } from "../EntryForm";

type Doc = Record<string, unknown>;

/** Short, so a recording made by itself is made within the test. */
const INTERVAL_MS = 20;
const schema = {
  name: "pages",
  slug: "pages",
  label: "Pages",
  status: true,
  draftsEnabled: true,
  workflow: null,
  versions: {
    enabled: true,
    drafts: {
      enabled: true,
      autosave: { enabled: true, intervalMs: INTERVAL_MS },
    },
  },
  ownIdentityFields: ["title"],
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "intro", type: "text", label: "Intro" },
    { name: "author", type: "text", label: "Author" },
    {
      name: "items",
      type: "repeater",
      label: "Items",
      fields: [{ name: "note", type: "text", label: "Note" }],
    },
  ],
};
const LIVE: Doc = {
  title: "Live title",
  intro: "Live intro",
  author: "Bea",
  items: [{ id: "r1", note: "Live note" }],
};
const CHANGED: Doc = { ...LIVE, author: "Ada" };

const server = { live: {} as Doc, doc: {} as Doc, count: 1, whole: true };

function write({ _rev, _overwrite, status, ...data }: Doc): Doc {
  server.count += 1;
  const _of = { id: "p1", updatedAt: "2026-12-01T09:00:00.000Z" };
  const _version = { _rev: String(server.count) };
  if (status === "published") {
    server.live = { ...data };
    server.doc = { ..._of, ...data, ..._version, status };
    return server.doc;
  }
  server.doc = {
    ..._of,
    ...data,
    ..._version,
    status: "published",
    _isWorkingDraft: true,
  };
  return server.whole
    ? server.doc
    : {
        ..._of,
        ..._version,
        status: "published",
        author: server.live.author,
        items: [{ id: "r1" }],
      };
}

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

let readAgain: () => void = () => undefined;
const sent: Doc[] = [];

/** The page: hands the form the document, and its next read when asked. */
function Page({ kind }: { kind: string }): ReactElement {
  const [doc, setDoc] = useState(server.doc);
  readAgain = () => setDoc(server.doc);
  return kind === "Single" ? (
    <SingleForm
      schema={schema as never}
      document={doc as never}
      onSubmit={data => {
        sent.push(data as Doc);
        return Promise.resolve(write(data as Doc) as never);
      }}
    />
  ) : (
    <EntryForm collection={schema as never} entry={doc as never} mode="edit" />
  );
}

const box = (name: RegExp) => screen.getByRole("textbox", { name });
const onScreen = () => ({
  intro: (box(/^intro/i) as HTMLInputElement).value,
  author: (box(/^author/i) as HTMLInputElement).value,
  note: (box(/note/i) as HTMLInputElement).value,
});

/** Presses "Publish changes" once it stands still. */
async function pressPublish(
  user: ReturnType<typeof userEvent.setup>
): Promise<void> {
  const publish = () =>
    document.querySelector<HTMLButtonElement>('[data-action="publish"]');
  await waitFor(() => expect(publish()).toHaveTextContent(/publish/i));
  await waitFor(() =>
    expect(document.querySelector("[data-settling]")).toBeNull()
  );
  // By keyboard: a pointer press on a control that has just moved is held back.
  act(() => publish()!.focus());
  await user.keyboard("{Enter}");
}

beforeEach(() => {
  sent.length = 0;
  Object.assign(server, { live: { ...LIVE }, count: 1 });
  server.doc = {
    id: "p1",
    ...LIVE,
    status: "published",
    _rev: "1",
    updatedAt: "2026-12-01T09:00:00.000Z",
  };
  useDocumentLock.mockReturnValue({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  });
  saveAutosave.mockReset().mockResolvedValue({});
  update.mockReset().mockImplementation((data: Doc) => {
    sent.push(data);
    return Promise.resolve({ message: "Saved", item: write(data) });
  });
});
afterEach(cleanup);

describe.each(["Single", "entry"])("a live %s", kind => {
  it.each([
    { answer: "the document as saved", whole: true },
    { answer: "the live row without its text", whole: false },
  ])(
    "keeps every text from Save to Publish changes, the save answering $answer",
    async ({ whole }) => {
      server.whole = whole;
      const user = userEvent.setup();
      render(<Page kind={kind} />, { wrapper: Providers });
      await user.clear(box(/^author/i));
      await user.type(box(/^author/i), "Ada");
      await user.click(
        await screen.findByRole("button", { name: /^(save|save changes)$/i })
      );
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toMatchObject(CHANGED);
      saveAutosave.mockClear();
      act(() => readAgain());

      const texts = { intro: "Live intro", author: "Ada", note: "Live note" };
      await waitFor(() => expect(onScreen()).toEqual(texts));
      // Ten intervals: a recording the form asked for by itself is made by now.
      await act(() => new Promise(done => setTimeout(done, INTERVAL_MS * 10)));
      expect(onScreen()).toEqual(texts);
      expect(saveAutosave).not.toHaveBeenCalled();

      await pressPublish(user);
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toMatchObject({ ...CHANGED, status: "published" });
      expect(server.live).toMatchObject(CHANGED);
    }
  );
});

describe("a password typed into a live Single and saved", () => {
  const password = (name: string, label: string) => ({
    name,
    type: "password",
    label,
  });
  const WITH_PASSWORDS = [
    ...schema.fields,
    password("door", "Door code"),
    {
      name: "gate",
      type: "group",
      label: "Gate",
      fields: [
        { name: "place", type: "text", label: "Place" },
        password("gateCode", "Gate code"),
      ],
    },
  ];
  const typed = (label: RegExp) =>
    screen.getByLabelText<HTMLInputElement>(label, { selector: "input" });
  const codes = () =>
    [/^door code/i, /^gate code/i].map(label => typed(label).value);

  /** A document as a server gives it: a stored password is never given back. */
  const given = ({ door: _door, gate, ...document }: Doc): Doc => {
    const { gateCode: _gateCode, ...open } = (gate ?? {}) as Doc;
    return { ...document, gate: open };
  };

  it.each([
    { answer: "the pending change", whole: true },
    { answer: "the live row without its text", whole: false },
  ])(
    "is blank again after the save and is not sent by the publish, the save answering $answer",
    async ({ whole }) => {
      server.whole = whole;
      server.doc = { ...server.doc, gate: { place: "North" } };
      const user = userEvent.setup();
      const onSubmit = (data: unknown) => {
        sent.push(data as Doc);
        const answer = write(data as Doc);
        server.doc = given(server.doc);
        return Promise.resolve((whole ? server.doc : answer) as never);
      };
      const view = () => (
        <SingleForm
          schema={{ ...schema, fields: WITH_PASSWORDS } as never}
          document={server.doc as never}
          onSubmit={onSubmit}
        />
      );
      const { rerender } = render(view(), { wrapper: Providers });
      await user.clear(box(/^author/i));
      await user.type(box(/^author/i), "Ada");
      await user.type(typed(/^door code/i), "typed-door");
      await user.type(typed(/^gate code/i), "typed-gate");
      await user.click(
        await screen.findByRole("button", { name: /^(save|save changes)$/i })
      );
      await waitFor(() => expect(sent).toHaveLength(1));
      // Sent once, as typed, or the rest says nothing.
      expect(
        JSON.stringify(sent[0])
          .match(/typed-\w+/g)
          ?.sort()
      ).toEqual(["typed-door", "typed-gate"]);
      // At once, before the read that follows gives the form another start.
      await waitFor(() => expect(codes()).toEqual(["", ""]));
      await user.type(box(/^author/i), " L.");
      await user.click(
        await screen.findByRole("button", { name: /^(save|save changes)$/i })
      );
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toMatchObject({ author: "Ada L." });
      expect(JSON.stringify(sent[1])).not.toContain("typed-");
      act(() => rerender(view()));

      await waitFor(() => expect(codes()).toEqual(["", ""]));
      await act(() => new Promise(done => setTimeout(done, INTERVAL_MS * 10)));
      expect(codes()).toEqual(["", ""]);
      expect(onScreen()).toEqual({
        intro: "Live intro",
        author: "Ada L.",
        note: "Live note",
      });
      expect(typed(/^place/i).value).toBe("North");
      // Typing is recorded, and what is recorded is sent as it is: never with
      // a password once it was saved.
      const recorded = saveAutosave.mock.calls.filter(
        ([, snapshot]) => (snapshot as Doc)._rev !== "1"
      );
      expect(JSON.stringify(recorded)).not.toContain("typed-");

      await pressPublish(user);
      await waitFor(() => expect(sent).toHaveLength(3));
      expect(sent[2]).toMatchObject({
        ...CHANGED,
        author: "Ada L.",
        gate: { place: "North" },
        status: "published",
      });
      expect(JSON.stringify(sent[2])).not.toContain("typed-");
    }
  );
});
