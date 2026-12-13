/**
 * "Copy ID" in the entry title's menu: it copies the document's id whole,
 * as the panel's Details button does, so the id is one press away wherever
 * the panel is folded or scrolled.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, createTestQueryClient, screen } from "@admin/__tests__/utils";

const { useDocumentLock, sidebarProps } = vi.hoisted(() => ({
  useDocumentLock: vi.fn(),
  sidebarProps: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
// Drawn as it is, its props recorded: the panel's holds are handed down here.
vi.mock("../EntryFormSidebar", async importOriginal => {
  const actual = await importOriginal<typeof import("../EntryFormSidebar")>();
  return {
    EntryFormSidebar: (
      props: Parameters<typeof actual.EntryFormSidebar>[0]
    ) => {
      sidebarProps(props);
      return actual.EntryFormSidebar(props);
    },
  };
});
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useCreateEntry", () => ({
  useCreateEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/useAutosaveRecovery", () => ({
  useAutosaveRecovery: () => ({
    offer: null,
    isResolved: true,
    dismiss: () => {},
    restore: () => {},
  }),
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
// Every permission held, so whatever is withheld is withheld for the removal.
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => true,
}));
vi.mock("@admin/hooks/useUpdateAnswer", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useUpdateAnswer")>()),
  useUpdateAnswer: () => "allowed",
}));

import { EntryForm } from "../EntryForm";

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

function pages(removed: boolean) {
  return {
    name: "pages",
    label: "Pages",
    status: true,
    fields: [{ name: "title", type: "text", label: "Title" }],
    ...(removed
      ? {
          removedFromCode: true,
          removedFromCodeState: { state: "not-dropped" },
        }
      : {}),
  } as never;
}

const published = { id: "p1", title: "About", status: "published" } as never;

function clipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    writable: true,
    value: { writeText },
  });
  return writeText;
}

beforeEach(() => {
  vi.clearAllMocks();
  useDocumentLock.mockReturnValue({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
});

describe("the entry title's menu", () => {
  it('copies the whole id from "Copy ID"', async () => {
    // After user-event's own setup, which puts a clipboard of its own in.
    const user = userEvent.setup();
    const writeText = clipboard();
    render(
      <EntryForm collection={pages(false)} entry={published} mode="edit" />,
      { wrapper: Providers }
    );
    const bar = await screen.findByTestId("document-bar");
    await user.click(within(bar).getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy ID" }));
    expect(writeText).toHaveBeenCalledWith("p1");
  });
});
