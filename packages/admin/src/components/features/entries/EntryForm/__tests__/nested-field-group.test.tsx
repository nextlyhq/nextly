/**
 * A field group inside another, of a field offering several, in the entry form.
 *
 * The document gives that one instance in a list, after a read and after every
 * save. The broken form found no type on the list: it asked for a field group
 * to be chosen where one held content, and any save, the title's alone among
 * them, stored the group empty. So the title is saved three times in one visit,
 * the later saves from what the one before answered.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
} from "@admin/__tests__/utils";

const { update } = vi.hoisted(() => ({ update: vi.fn() }));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({
  useDocumentLock: () => ({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
}));
vi.mock("@admin/hooks/useAutosaveRecovery", () => ({
  useAutosaveRecovery: () => ({
    offer: null,
    isResolved: true,
    dismiss: () => {},
    restore: () => {},
  }),
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));

import { EntryForm } from "../EntryForm";

type Doc = Record<string, unknown>;
const CHOOSE = "Select a field group to add fields.";

const schemas = {
  hero: {
    label: "Hero",
    fields: [{ name: "heading", type: "text", label: "Heading" }],
  },
};
const collection = (drafts: boolean) =>
  ({
    name: "pages",
    label: "Pages",
    ...(drafts ? { status: true, versions: { drafts: {} } } : {}),
    fields: [
      { name: "title", type: "text", label: "Title" },
      {
        name: "panel",
        type: "component",
        label: "Panel",
        component: "card",
        componentFields: [
          { name: "note", type: "text", label: "Note" },
          {
            name: "lead",
            type: "component",
            label: "Lead",
            components: ["hero"],
            componentSchemas: schemas,
          },
        ],
      },
    ],
  }) as never;

const hero = { id: "i1", _componentType: "hero", heading: "Hello" };
const entry = (lead: unknown[], drafts: boolean): Doc => ({
  id: "e1",
  title: "Title",
  panel: { id: "c1", note: "Note", lead },
  ...(drafts ? { status: "published" } : {}),
});

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

function open(lead: unknown[], drafts: boolean) {
  render(
    <EntryForm
      collection={collection(drafts)}
      entry={entry(lead, drafts) as never}
      mode="edit"
    />,
    { wrapper: Providers }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  // As the server answers: what was sent, its one instance in a list.
  update.mockImplementation((sent: Doc) => {
    const panel = sent.panel as Doc;
    return Promise.resolve({
      item: {
        ...entry([], true),
        ...sent,
        panel: {
          ...panel,
          lead: Array.isArray(panel.lead) ? panel.lead : [panel.lead],
        },
      },
    });
  });
});
afterEach(cleanup);

describe("a field group inside another", () => {
  it("shows the fields of the one it holds, and no request to choose one", () => {
    open([hero], false);
    expect(screen.getByRole("textbox", { name: /heading/i })).toHaveValue(
      "Hello"
    );
    expect(screen.queryByText(CHOOSE)).toBeNull();
  });

  it("asks for one to be chosen where it holds none", () => {
    open([], false);
    expect(screen.queryByRole("textbox", { name: /heading/i })).toBeNull();
    expect(screen.getByText(CHOOSE)).toBeInTheDocument();
  });

  it.each([
    ["without drafts", false],
    ["with drafts", true],
  ])(
    "is sent whole each time the title alone is saved, %s",
    async (_what, drafts) => {
      open([hero], drafts);
      const user = userEvent.setup();
      for (const title of ["One", "Two", "Three"]) {
        const box = screen.getByRole("textbox", { name: /^title/i });
        await user.clear(box);
        await user.type(box, title);
        const before = update.mock.calls.length;
        act(() => box.focus());
        await user.keyboard("{Control>}s{/Control}");
        await waitFor(() => expect(update.mock.calls.length).toBe(before + 1));
        const sent = update.mock.calls[before][0] as Doc;
        expect(sent.title).toBe(title);
        expect((sent.panel as Doc).lead).toEqual(hero);
        await waitFor(() =>
          expect(screen.getByRole("textbox", { name: /heading/i })).toHaveValue(
            "Hello"
          )
        );
      }
    }
  );
});
