/**
 * A field the document's answer doesn't name keeps its stored value when another field is saved,
 * through the whole form with its real recorder, for a collection entry and for a Single.
 *
 * The server here stores what it is sent, field by field, and answers without some of the fields.
 * The plausible broken form sends the value it shows for such a field, which is only the value it
 * starts a field from; the other broken one leaves the field out also once somebody changed it.
 */
import { ShortcutProvider, TooltipProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { useFormContext } from "react-hook-form";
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

const { useDocumentLock, update, create, saveAutosave, getAutosave } =
  vi.hoisted(() => ({
    useDocumentLock: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
    saveAutosave: vi.fn(),
    getAutosave: vi.fn(),
  }));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
}));
vi.mock("@admin/hooks/queries/useCreateEntry", () => ({
  useCreateEntry: () => ({ mutateAsync: create, isPending: false }),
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
    versionApi: { ...actual.versionApi, saveAutosave, getAutosave },
  };
});

import { useDocumentCheckpoint } from "@admin/hooks/useDocumentCheckpoint";

import { SingleForm } from "../../../singles/SingleForm";
import { EntryForm } from "../EntryForm";

type Doc = Record<string, unknown>;

const INTERVAL_MS = 20;
const OWN_VALUE = "@acme/own/admin#Own";
const text = (name: string, label: string, more: Doc = {}) => ({
  name,
  type: "text",
  label,
  ...more,
});
const FIELDS = [
  text("title", "Title"),
  text("note", "Note"),
  text("code", "Code"),
  text("twoWords", "Two words"),
  { name: "open", type: "checkbox", label: "Open" },
  { name: "shown", type: "checkbox", label: "Shown", defaultValue: true },
  { name: "target", type: "relationship", label: "Target", relationTo: "x" },
  {
    name: "box",
    type: "group",
    label: "Box",
    fields: [text("line", "Line")],
  },
  {
    name: "rows",
    type: "repeater",
    label: "Rows",
    fields: [text("row", "Row")],
  },
  { name: "data", type: "json", label: "Data", defaultValue: [] },
];
const STORED: Doc = {
  title: "A title",
  note: "Stored note",
  code: "Stored code",
  twoWords: "Stored words",
  open: true,
  shown: false,
  target: "x1",
  box: { line: "Stored line" },
  rows: [{ id: "r1", row: "Stored row" }],
  data: [{ to: "a@example.com" }],
};
/** Everything but the title. */
const LEFT_OUT = Object.keys(STORED).filter(name => name !== "title");

const server = {
  stored: {} as Doc,
  leavesOut: LEFT_OUT as readonly string[],
  count: 1,
  fails: 0,
  /** Whether somebody saved a newer version, which the next save hears. */
  newer: false,
  /** Whether it keeps a save as a pending change, and whether it holds one. */
  drafts: false,
  pending: false,
};

const answer = (): Doc => ({
  ...Object.fromEntries(
    Object.entries(server.stored).filter(
      ([name]) => !server.leavesOut.includes(name)
    )
  ),
  ...(server.drafts ? { status: "published" } : {}),
  ...(server.pending ? { _isWorkingDraft: true } : {}),
  id: "p1",
  _rev: String(server.count),
  updatedAt: `2026-12-01T09:0${String(server.count)}:00.000Z`,
});
const sent: Doc[] = [];

function write(data: Doc): Promise<Doc> {
  if (server.newer && data._overwrite !== true) {
    server.newer = false;
    return Promise.reject(
      Object.assign(new Error("This document changed."), {
        status: 409,
        code: "STALE_VERSION",
        data: {
          currentVersion: "9",
          changedBy: { kind: "person", name: "Ana Ruiz" },
        },
      })
    );
  }
  if (server.fails > 0) {
    server.fails -= 1;
    return Promise.reject(new Error("The network is down."));
  }
  const { _rev, _overwrite, ...values } = data;
  sent.push(values);
  server.count += 1;
  server.pending = server.drafts && values.status !== "published";
  server.stored = { ...server.stored, ...values };
  return Promise.resolve(answer());
}

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>
        <TooltipProvider>{children}</TooltipProvider>
      </ShortcutProvider>
    </QueryClientProvider>
  );
}

let readAgain: () => void = () => undefined;

function Page({
  kind,
  fields = FIELDS,
}: {
  kind: string;
  fields?: readonly Doc[];
}): ReactElement {
  const [doc, setDoc] = useState(answer);
  readAgain = () => setDoc(answer());
  const schema = {
    name: "pages",
    slug: "pages",
    label: "Pages",
    ownIdentityFields: ["title"],
    versions: {
      enabled: true,
      drafts: {
        enabled: true,
        autosave: { enabled: true, intervalMs: INTERVAL_MS },
      },
    },
    ...(server.drafts
      ? { status: true, draftsEnabled: true, workflow: null }
      : {}),
    fields,
  };
  return kind === "Single" ? (
    <SingleForm
      schema={schema as never}
      document={doc as never}
      onSubmit={data => write(data as Doc) as never}
    />
  ) : (
    <EntryForm collection={schema as never} entry={doc as never} mode="edit" />
  );
}

const box = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });
const toggle = (name: RegExp) =>
  screen.queryByRole("checkbox", { name }) ??
  screen.getByRole("switch", { name });

async function save(
  user: ReturnType<typeof userEvent.setup>,
  saves: number
): Promise<Doc> {
  await user.click(
    await screen.findByRole("button", {
      name: /^(save|save changes|update)$/i,
    })
  );
  await waitFor(() => expect(sent).toHaveLength(saves));
  return sent[saves - 1]!;
}
/** The fields a save named that the answer had left out. */
const named = (saved: Doc) =>
  Object.keys(saved).filter(name => LEFT_OUT.includes(name));
const changeTitle = async (
  user: ReturnType<typeof userEvent.setup>,
  to: string
) => {
  await user.clear(box(/^title/i));
  await user.type(box(/^title/i), to);
};

beforeEach(() => {
  sent.length = 0;
  Object.assign(server, {
    stored: { ...STORED },
    leavesOut: LEFT_OUT,
    count: 1,
    fails: 0,
    newer: false,
    drafts: false,
    pending: false,
  });
  useDocumentLock.mockReturnValue({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  });
  saveAutosave.mockReset().mockResolvedValue({});
  getAutosave.mockReset().mockResolvedValue(null);
  update.mockReset().mockImplementation(async (data: Doc) => ({
    message: "Saved",
    item: await write(data),
  }));
  create.mockReset().mockImplementation((data: Doc) => {
    sent.push(data);
    return Promise.resolve({ message: "Created", item: { id: "p1", ...data } });
  });
});
afterEach(() => {
  cleanup();
  clearRegistry();
});

describe.each(["entry", "Single"])(
  "fields the answer of a %s doesn't name",
  kind => {
    it("keep what is stored when another field is saved, again and again", async () => {
      const user = userEvent.setup();
      render(<Page kind={kind} />, { wrapper: Providers });
      await changeTitle(user, "Second");
      expect(await save(user, 1)).toEqual({ title: "Second" });
      act(() => readAgain());
      await changeTitle(user, "Third");
      expect(named(await save(user, 2))).toEqual([]);
      expect(server.stored).toEqual({ ...STORED, title: "Third" });
    });

    it("do not hold the save where one of them is required", async () => {
      const user = userEvent.setup();
      render(
        <Page
          kind={kind}
          fields={[
            text("title", "Title"),
            text("code", "Code", { required: true }),
            {
              name: "box",
              type: "group",
              label: "Box",
              fields: [text("line", "Line", { required: true })],
            },
          ]}
        />,
        { wrapper: Providers }
      );
      await changeTitle(user, "Second");
      expect(await save(user, 1)).toEqual({ title: "Second" });
    });

    it("still hold the save where the answer names the required one as empty", async () => {
      server.stored = { title: "A title", code: null };
      server.leavesOut = [];
      const user = userEvent.setup();
      render(
        <Page
          kind={kind}
          fields={[
            text("title", "Title"),
            text("code", "Code", { required: true }),
          ]}
        />,
        { wrapper: Providers }
      );
      await changeTitle(user, "Second");
      await user.click(
        screen.getByRole("button", { name: /^(save|save changes|update)$/i })
      );
      await waitFor(() =>
        expect(screen.getAllByText("Code is required.").length).toBeGreaterThan(
          0
        )
      );
      expect(sent).toEqual([]);
    });

    it("are sent once somebody filled one in, and left out again by the save after", async () => {
      const user = userEvent.setup();
      render(<Page kind={kind} />, { wrapper: Providers });
      await user.type(box(/^note/i), "Typed");
      await user.type(box(/^line/i), "Typed line");
      expect(await save(user, 1)).toMatchObject({
        note: "Typed",
        box: { line: "Typed line" },
      });
      await changeTitle(user, "Second");
      expect(named(await save(user, 2))).toEqual([]);
      expect(server.stored).toMatchObject({
        title: "Second",
        note: "Typed",
        box: { line: "Typed line" },
        code: "Stored code",
      });
    });

    it("are sent as emptied where somebody filled one in and emptied it, also by a second try", async () => {
      const user = userEvent.setup();
      render(<Page kind={kind} />, { wrapper: Providers });
      await user.type(box(/^note/i), "T");
      await user.clear(box(/^note/i));
      await user.type(box(/^code/i), "T");
      await user.clear(box(/^code/i));
      await user.click(toggle(/^open/i));
      await user.click(toggle(/^open/i));
      await changeTitle(user, "Second");
      server.fails = 1;
      await user.click(
        screen.getByRole("button", { name: /^(save|save changes|update)$/i })
      );
      await waitFor(() => expect(server.fails).toBe(0));
      // The document put back after a failed save, as the cache does it.
      act(() => readAgain());
      const saved = await save(user, 1);
      expect(saved).toMatchObject({ note: null, code: null, open: false });
      expect(named(saved).sort()).toEqual(["code", "note", "open"]);
    });

    it("are named where the answer gives none, under either of a field's names", async () => {
      server.leavesOut = LEFT_OUT.filter(name => name !== "note");
      server.stored = { ...STORED, note: null, two_words: "Column words" };
      const user = userEvent.setup();
      render(<Page kind={kind} />, { wrapper: Providers });
      await changeTitle(user, "Second");
      const saved = await save(user, 1);
      expect(named(saved).sort()).toEqual(["note", "twoWords"]);
      expect(saved).toMatchObject({ note: null, twoWords: "Column words" });
    });

    it("are not published over either", async () => {
      server.drafts = true;
      const user = userEvent.setup();
      render(<Page kind={kind} />, { wrapper: Providers });
      await changeTitle(user, "Second");
      expect(await save(user, 1)).toEqual({ title: "Second" });
      act(() => readAgain());
      const publish = () =>
        document.querySelector<HTMLButtonElement>('[data-action="publish"]');
      await waitFor(() => expect(publish()).toBeInTheDocument());
      await waitFor(() =>
        expect(document.querySelector("[data-settling]")).toBeNull()
      );
      act(() => publish()!.focus());
      await user.keyboard("{Enter}");
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toMatchObject({ title: "Second", status: "published" });
      expect(named(sent[1]!)).toEqual([]);
    });

    it("are not saved over somebody's newer version by Save anyway either", async () => {
      server.newer = true;
      const user = userEvent.setup();
      render(<Page kind={kind} />, { wrapper: Providers });
      await changeTitle(user, "Second");
      await user.click(
        screen.getByRole("button", { name: /^(save|save changes|update)$/i })
      );
      await screen.findByRole("alertdialog");
      await user.click(screen.getByRole("button", { name: "Save anyway" }));
      await user.click(
        await screen.findByRole("button", { name: "Replace their changes" })
      );
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toEqual({ title: "Second" });
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await changeTitle(user, "Third");
      expect(named(await save(user, 2))).toEqual([]);
    });

    it("are left out of a recording until somebody changes one", async () => {
      const user = userEvent.setup();
      render(<Page kind={kind} />, { wrapper: Providers });
      await changeTitle(user, "Second");
      const last = () => (saveAutosave.mock.lastCall?.[1] ?? {}) as Doc;
      await waitFor(() => expect(last().title).toBe("Second"));
      expect(named(last())).toEqual([]);
      await user.type(box(/^note/i), "Typed");
      await waitFor(() => expect(last().note).toBe("Typed"));
      expect(named(last())).toEqual(["note"]);
    });

    it.each([
      ["recorded blank", { note: "", code: "", open: false }, []],
      ["filled in", { note: "Typed", code: "", open: true }, ["note", "open"]],
    ] as [string, Doc, string[]][])(
      "restored from a recovery point: %s",
      async (_how, point, expected) => {
        getAutosave.mockResolvedValue({
          updatedAt: "2026-12-01T08:00:00.000Z",
          locale: null,
          snapshot: { title: "Recovered", ...point, _rev: "1" },
        });
        const user = userEvent.setup();
        render(<Page kind={kind} />, { wrapper: Providers });
        await user.click(
          await screen.findByRole("button", { name: "Restore" })
        );
        await waitFor(() => expect(box(/^title/i).value).toBe("Recovered"));
        const saved = await save(user, 1);
        expect(saved.title).toBe("Recovered");
        expect(named(saved).sort()).toEqual(expected);
      }
    );

    it("make no recovery point worth offering by being left out of it alone", async () => {
      const point = (title: string) => ({
        updatedAt: "2026-12-01T08:00:00.000Z",
        locale: null,
        // A Single's form holds the address its config gives it as well.
        snapshot: {
          title,
          ...(kind === "Single" ? { slug: "pages" } : {}),
          _rev: "1",
        },
      });
      getAutosave.mockResolvedValue(point("A title"));
      const same = render(<Page kind={kind} />, { wrapper: Providers });
      await waitFor(() => expect(getAutosave).toHaveBeenCalled());
      await act(() => new Promise(done => setTimeout(done, INTERVAL_MS * 5)));
      expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
      same.unmount();

      getAutosave.mockResolvedValue(point("Typed"));
      render(<Page kind={kind} />, { wrapper: Providers });
      expect(
        await screen.findByRole("button", { name: "Restore" })
      ).toBeInTheDocument();
    });

    it("are left out of a field editor's own recording, but for what it holds", async () => {
      function Canvas() {
        const { getValues } = useFormContext();
        const { schedule } = useDocumentCheckpoint({
          snapshot: { ...getValues(), note: "On the canvas" },
          debounceMs: INTERVAL_MS,
        });
        return <button onClick={schedule}>Draw</button>;
      }
      registerComponent(OWN_VALUE, Canvas as never);
      const user = userEvent.setup();
      render(
        <Page
          kind={kind}
          fields={[
            text("title", "Title"),
            text("note", "Note", { admin: { component: OWN_VALUE } }),
            text("code", "Code"),
          ]}
        />,
        { wrapper: Providers }
      );
      await user.click(await screen.findByRole("button", { name: "Draw" }));
      await waitFor(() => expect(saveAutosave).toHaveBeenCalled());
      const recorded = saveAutosave.mock.lastCall?.[1] as Doc;
      expect(recorded).toMatchObject({
        title: "A title",
        note: "On the canvas",
      });
      expect(named(recorded)).toEqual(["note"]);
    });

    it("are sent each time a group among them is changed, with no read in between", async () => {
      const user = userEvent.setup();
      render(<Page kind={kind} />, { wrapper: Providers });
      for (const [at, line] of ["One", "Two"].entries()) {
        await user.clear(box(/^line/i));
        await user.type(box(/^line/i), line);
        expect(await save(user, at + 1)).toMatchObject({ box: { line } });
      }
    });

    it.each([false, true])(
      "keep what is stored where only a save's answer leaves them out, required: %s",
      async required => {
        server.leavesOut = [];
        const user = userEvent.setup();
        render(
          <Page
            kind={kind}
            fields={[
              text("title", "Title"),
              {
                name: "box",
                type: "group",
                label: "Box",
                fields: [text("line", "Line", { required })],
              },
            ]}
          />,
          { wrapper: Providers }
        );
        server.leavesOut = ["box"];
        await changeTitle(user, "Second");
        expect(await save(user, 1)).toMatchObject({ box: STORED.box });
        await changeTitle(user, "Third");
        expect(await save(user, 2)).not.toHaveProperty("box");
        expect(server.stored).toMatchObject({
          title: "Third",
          box: STORED.box,
        });
      }
    );

    it("keep what is stored over two saves in a row, whose answers leave all the rest out", async () => {
      server.stored = {
        ...STORED,
        card: { words: "Card words" },
        cards: [{ id: "c1", words: "Listed words" }],
      };
      server.leavesOut = [];
      const stored = server.stored;
      const group = (name: string, label: string, repeatable: boolean) => ({
        name,
        type: "component",
        label,
        component: "card",
        repeatable,
        componentFields: [text("words", "Words")],
      });
      const user = userEvent.setup();
      render(
        <Page
          kind={kind}
          fields={[
            ...FIELDS,
            group("card", "Card", false),
            group("cards", "Cards", true),
          ]}
        />,
        { wrapper: Providers }
      );
      server.leavesOut = Object.keys(stored).filter(name => name !== "title");
      await changeTitle(user, "Second");
      await save(user, 1);
      await changeTitle(user, "Third");
      expect(await save(user, 2)).toEqual({ title: "Third" });
      expect(server.stored).toMatchObject({ ...stored, title: "Third" });
    });

    it("are sent where the field's own control wrote a value into one", async () => {
      registerComponent(OWN_VALUE, function Own({ name }: { name: string }) {
        const { setValue, watch } = useFormContext();
        const value: unknown = watch(name);
        useEffect(() => {
          // Once it has worked it out, as one that asks for it does.
          if (value) return;
          void Promise.resolve().then(() => setValue(name, "Own value"));
        }, [name, setValue, value]);

        return <p>{`Own: ${String(value)}`}</p>;
      } as never);
      const user = userEvent.setup();
      render(
        <Page
          kind={kind}
          fields={[
            text("title", "Title"),
            text("note", "Note", { admin: { component: OWN_VALUE } }),
            text("code", "Code"),
          ]}
        />,
        { wrapper: Providers }
      );
      await screen.findByText("Own: Own value");
      await changeTitle(user, "Second");
      expect(named(await save(user, 1))).toEqual(["note"]);
    });
  }
);

it("a new entry is created with every field's starting value", async () => {
  const user = userEvent.setup();
  render(
    <EntryForm
      collection={
        {
          name: "pages",
          slug: "pages",
          label: "Pages",
          fields: FIELDS.filter(field => !["code", "box"].includes(field.name)),
        } as never
      }
      mode="create"
    />,
    { wrapper: Providers }
  );
  await user.type(box(/^title/i), "New");
  await user.click(
    document.querySelector<HTMLButtonElement>('[data-action="save"]') ??
      screen.getByRole("button", { name: /^(create|save)$/i })
  );
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({
    title: "New",
    note: null,
    open: false,
    shown: true,
    data: [],
  });
});
