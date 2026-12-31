/**
 * Changes waiting from a last visit that would empty fields filled in now.
 *
 * Save never takes them in: where a view's own Save would (restore, then
 * save), the banner makes the offer instead, with how many fields it would
 * empty, and only Restore puts them into the document. Changes that empty
 * nothing are kept by that Save as before.
 *
 * The whole form, for a collection entry and for a Single, with the real
 * recovery read, on the document's own page and in a view such as the page
 * builder's.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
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

const { update, getAutosave, saveAutosave } = vi.hoisted(() => ({
  update: vi.fn(),
  getAutosave: vi.fn(),
  saveAutosave: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({
  useDocumentLock: () => ({
    state: { status: "held-by-me", someoneWaiting: false },
    gains: 0,
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
    change: null,
    settleChange: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
}));
vi.mock("@admin/services/versionApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/versionApi")>();
  return {
    ...actual,
    versionApi: { ...actual.versionApi, getAutosave, saveAutosave },
  };
});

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
    {
      name: "questions",
      type: "repeater",
      label: "Questions",
      fields: [{ name: "question", type: "text", label: "Question" }],
    },
  ],
};
/** The document with its pending change, as the editor reads it. */
const DOCUMENT = {
  id: "p1",
  intro: "Intro as it is",
  summary: "Summary as it is",
  questions: [
    { id: "q1", question: "Why?" },
    { id: "q2", question: "How?" },
  ],
  status: "published",
  _isWorkingDraft: true,
  updatedAt: "2026-12-01T09:00:00.000Z",
  _rev: "3",
};

/** The one field the view edits: the page builder's content, here a text. */
const view = { field: "intro" };

/** A view with a field of the document and the document's own Save. */
function BuilderView(): ReactElement {
  const { register } = useFormContext();
  return (
    <>
      <input aria-label="Field in the view" {...register(view.field)} />
      <DocumentSaveAndPublish />
    </>
  );
}

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

/** Opens the document with `point` waiting from a last visit. */
async function open(
  kind: "entry" | "single",
  inView: boolean,
  point: Doc,
  standing: Doc = {},
  fields: readonly Doc[] = schema.fields
): Promise<void> {
  const document = { ...DOCUMENT, ...standing };
  const held = {
    ...schema,
    fields,
    // As the server says it of a Single that declares a title of its own.
    ownIdentityFields: fields.some(({ name }) => name === "title")
      ? ["title"]
      : [],
  };
  view.field = fields === schema.fields ? "intro" : "author";
  getAutosave.mockResolvedValue({
    updatedAt: "2026-12-01T08:00:00.000Z",
    locale: null,
    snapshot: {
      ...(fields === schema.fields
        ? {
            intro: DOCUMENT.intro,
            summary: DOCUMENT.summary,
            questions: DOCUMENT.questions,
          }
        : {}),
      _rev: "3",
      ...point,
    },
  });
  const shared = inView
    ? { documentView: { component: VIEW, onExit: vi.fn() } }
    : {};
  render(
    kind === "entry" ? (
      <EntryForm
        {...shared}
        collection={held as never}
        entry={document as never}
        mode="edit"
      />
    ) : (
      <SingleForm
        {...shared}
        schema={held as never}
        document={document as never}
        onSubmit={async data => (await update(data)).item as never}
      />
    ),
    { wrapper: Providers }
  );
  await (inView
    ? screen.findByLabelText("Field in the view")
    : screen.findAllByRole("textbox"));
  await waitFor(() => expect(getAutosave).toHaveBeenCalled());
}

/** What the last save was sent. */
const sent = (): Doc => {
  const call = update.mock.lastCall?.[0] as Doc;
  return (call.data as Doc | undefined) ?? call;
};
/** Values as a save sends them: an emptied text goes as null. */
const asSent = (values: Doc): Doc =>
  Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      value === "" ? null : value,
    ])
  );
/**
 * The waiting changes are on offer, by the view's own Save (which says so on
 * screen and to a screen reader) or by the banner.
 */
const offered = () =>
  screen.findAllByText(
    /You have unsaved changes from|Changes from your last visit aren't saved yet/
  );
/** Everything a Save has under way is done, or it had nothing to do. */
const settled = () =>
  act(() => new Promise<void>(resolve => setTimeout(resolve, 100)));
const SAVE_SHORTCUT = "{Control>}s{/Control}";

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  registerComponent(VIEW, BuilderView);
  update.mockImplementation(async (data: Doc) => ({
    message: "Saved",
    item: { ...DOCUMENT, ...data, _rev: "4" },
  }));
  saveAutosave.mockResolvedValue({
    message: "",
    item: { updatedAt: "2026-12-01T09:59:00.000Z", locale: null },
  });
});
afterEach(() => {
  cleanup();
  clearRegistry();
});

const EMPTYING = [
  ["every text lost", { intro: "", summary: null }, 2],
  [
    "one field filled and another emptied",
    { intro: "A better intro", summary: "" },
    1,
  ],
  [
    "a text in a row emptied",
    {
      questions: [{ id: "q1", question: "" }, DOCUMENT.questions[1]],
    },
    1,
  ],
  ["every row of a list gone", { questions: [] }, 1],
] as const;

const warning = (count: number) =>
  `Restoring them would empty ${
    count === 1
      ? "1 field that is filled in now"
      : `${String(count)} fields that are filled in now`
  }. Your next save drops them unless you restore them.`;

describe.each(["entry", "single"] as const)(
  "changes from a last visit, on a %s",
  kind => {
    describe.each(EMPTYING)("with %s", (_, point, count) => {
      it("are not stored by the view's Save, by its shortcut or its button", async () => {
        await open(kind, true, point as Doc);
        await offered();

        await userEvent.keyboard(SAVE_SHORTCUT);
        await settled();
        const save = document.querySelector<HTMLElement>(
          '[data-action="save"]'
        );
        save?.focus();
        await userEvent.keyboard("{Enter}");
        await settled();

        expect(update).not.toHaveBeenCalled();
        // Nothing is deleted, and nothing recorded over it.
        expect(saveAutosave).not.toHaveBeenCalled();
      });

      it("are offered in the banner above the view, with how many fields they empty", async () => {
        await open(kind, true, point as Doc);

        expect(await screen.findByText(warning(count))).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Restore" })).toBeEnabled();
      });

      it("are put into the document by Restore, and then stored by Save", async () => {
        await open(kind, true, point as Doc);
        const restore = await screen.findByRole("button", { name: "Restore" });
        restore.focus();
        await userEvent.keyboard("{Enter}");

        await waitFor(() =>
          expect(screen.queryByText(warning(count))).toBeNull()
        );
        await userEvent.keyboard(SAVE_SHORTCUT);

        await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        expect(sent()).toMatchObject(asSent(point as Doc));
      });

      it("say so on the document's own page too, whose Save never took them in", async () => {
        await open(kind, false, point as Doc);

        expect(await screen.findByText(warning(count))).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Restore" })).toBeEnabled();
        expect(update).not.toHaveBeenCalled();
      });
    });

    it.each([
      ["fill or change fields", { intro: "A better intro", summary: "Newer" }],
      ["take a row out", { questions: [DOCUMENT.questions[0]] }],
    ])(
      "CONTROL: that only %s are kept by the view's Save, with no number",
      async (_, point) => {
        await open(kind, true, point);
        await offered();
        expect(screen.queryByText(/Restoring them would empty/)).toBeNull();

        await userEvent.keyboard(SAVE_SHORTCUT);

        await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        expect(sent()).toMatchObject(asSent(point));
      }
    );

    it("are measured against the live document where nothing is pending", async () => {
      await open(kind, true, { summary: "" }, { _isWorkingDraft: undefined });

      expect(await screen.findByText(warning(1))).toBeInTheDocument();
      await userEvent.keyboard(SAVE_SHORTCUT);
      await settled();
      expect(update).not.toHaveBeenCalled();
    });

    it("are measured against the pending change where there is one, which had emptied the field already", async () => {
      const point = { intro: "A better intro", summary: "" };
      await open(kind, true, point, { summary: "" });
      await offered();
      expect(screen.queryByText(/Restoring them would empty/)).toBeNull();

      await userEvent.keyboard(SAVE_SHORTCUT);

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(sent()).toMatchObject(asSent(point));
    });

    it("are still on offer in a later visit after Keep current content, which changes nothing", async () => {
      await open(kind, true, { intro: "" });
      const dismiss = await screen.findByRole("button", {
        name: "Keep current content",
      });
      dismiss.focus();
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(screen.queryByText(warning(1))).toBeNull());
      expect(saveAutosave).not.toHaveBeenCalled();
      cleanup();

      // Another tab: what this one put off is not remembered there.
      sessionStorage.clear();
      await open(kind, true, { intro: "" });
      expect(await screen.findByText(warning(1))).toBeInTheDocument();
    });
  }
);

/**
 * What an editor of 0.0.2-alpha.95 to 0.0.2-alpha.102 recorded by itself after
 * a Save of a Single: every translated text empty, the author as before the
 * Save, and a group's own texts and switch left out altogether.
 */
const LOST = {
  slug: "nested-notice",
  title: "",
  metaTitle: "",
  author: "before",
  intro: {
    links: [
      { id: "n1", label: "" },
      { id: "n2", label: "" },
    ],
  },
  faq: [
    { id: "q1", rank: 1, question: "" },
    { id: "q2", rank: 2, question: "" },
  ],
  card: { label: "", details: { line: "" } },
};
const WHOLE = {
  slug: "nested-notice",
  title: "Title",
  metaTitle: "Meta title",
  author: "after",
  intro: {
    heading: "Heading",
    note: "Note",
    hidden: true,
    links: [
      { id: "n1", label: "One" },
      { id: "n2", label: "Two" },
    ],
  },
  faq: [
    { id: "q1", rank: 1, question: "Why?" },
    { id: "q2", rank: 2, question: "How?" },
  ],
  card: { label: "Card", details: { line: "Line" } },
};
const text = (name: string, label = name) => ({ name, type: "text", label });
const NOTICE_FIELDS = [
  text("title", "Title"),
  text("metaTitle", "Meta title"),
  text("author", "Author"),
  {
    name: "intro",
    type: "group",
    label: "Intro block",
    fields: [
      text("heading", "Heading"),
      text("note", "Note"),
      { name: "hidden", type: "checkbox", label: "Hidden" },
      {
        name: "links",
        type: "repeater",
        label: "Links",
        fields: [text("label", "Label")],
      },
    ],
  },
  {
    name: "faq",
    type: "repeater",
    label: "FAQ",
    fields: [
      { name: "rank", type: "number", label: "Rank" },
      text("question", "Question"),
    ],
  },
  {
    name: "card",
    type: "component",
    label: "Card",
    component: "card",
    componentFields: [
      text("label", "Card label"),
      { name: "details", type: "group", fields: [text("line", "Line")] },
    ],
  },
];

describe.each(["entry", "single"] as const)(
  "a form's lost texts, recorded before the update, on a %s",
  kind => {
    const openLost = (inView: boolean, point: Doc = LOST) =>
      open(kind, inView, point, WHOLE, NOTICE_FIELDS);
    /** Title, Meta title, two links, two questions, the card and its line. */
    const COUNT = 8;
    const press = async (name: string | RegExp) => {
      const button = await screen.findByRole("button", { name });
      button.focus();
      await userEvent.keyboard("{Enter}");
    };

    it.each([
      ["the document's own page", false],
      ["a view such as the page builder", true],
    ])("say how many fields they would empty, on %s", async (_, inView) => {
      await openLost(inView);

      expect(await screen.findByText(warning(COUNT))).toBeInTheDocument();
      const [first, second] = [
        screen.getByRole("button", { name: "Keep current content" }),
        screen.getByRole("button", { name: "Restore" }),
      ];
      expect(
        first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });

    it.each([
      ["the document's own page", false],
      ["a view such as the page builder", true],
    ])(
      "are no part of a save of another edit, on %s, which ends the offer",
      async (_, inView) => {
        await openLost(inView);
        await screen.findByText(warning(COUNT));
        await userEvent.type(
          screen.getByLabelText(inView ? "Field in the view" : "Author"),
          ", edited"
        );

        await userEvent.keyboard(SAVE_SHORTCUT);

        await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        // The edit, and every text as it is: nothing the point had lost.
        const { slug: _slug, ...kept } = WHOLE;
        expect(sent()).toMatchObject({
          ...kept,
          author: "after, edited",
        });
        await waitFor(() =>
          expect(screen.queryByText(warning(COUNT))).toBeNull()
        );
      }
    );

    it("restored on the page, leave Save ready, which stores them and keeps what they leave out", async () => {
      await openLost(false);
      await screen.findByText(/You have unsaved changes from/);
      await press("Restore");
      await waitFor(() =>
        expect(screen.queryByText(/You have unsaved changes from/)).toBeNull()
      );

      const save = screen.getByRole("button", { name: /^Save( draft)?$/ });
      expect(save).toBeEnabled();
      expect(save).not.toHaveAttribute("aria-disabled", "true");
      // The document counts as changed, so leaving the page asks first.
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(true);
      await press(/^Save( draft)?$/);

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(sent()).toMatchObject({
        title: null,
        author: "before",
        intro: { heading: "Heading", note: "Note", hidden: true },
      });
    });

    it("restored in a view, keep what they leave out of a group too", async () => {
      await openLost(true);
      await press("Restore");
      await waitFor(() =>
        expect(screen.queryByText(warning(COUNT))).toBeNull()
      );
      await userEvent.keyboard(SAVE_SHORTCUT);

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(sent()).toMatchObject({
        title: null,
        intro: { heading: "Heading", note: "Note", hidden: true },
      });
    });

    it("changes that empty nothing and leave a group's texts out, kept by the view's Save, keep those too", async () => {
      const { heading: _, ...intro } = WHOLE.intro;
      await openLost(true, { ...WHOLE, author: "new", intro });
      await offered();
      await userEvent.keyboard(SAVE_SHORTCUT);

      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(sent()).toMatchObject({
        author: "new",
        intro: { heading: "Heading", note: "Note" },
      });
    });
  }
);
