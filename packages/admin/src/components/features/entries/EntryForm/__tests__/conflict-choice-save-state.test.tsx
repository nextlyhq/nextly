/**
 * What Save reads after the author answers a refused save's conflict.
 *
 * The dialog's two choices store the work, or replace it, without going
 * through the document's Save. The bar went on saying "Retry save" after
 * either one went through, over a document with nothing left to save, and
 * pressing it saved again.
 *
 * Drawn from the whole form, for a collection entry and for a Single: the
 * real save, the real dialog and the bar a document view draws.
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
import {
  clearRegistry,
  registerComponent,
} from "@admin/lib/plugins/component-registry";

const { useDocumentLock, update } = vi.hoisted(() => ({
  useDocumentLock: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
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

import { SingleForm } from "../../../singles/SingleForm";
import { DocumentSaveAndPublish } from "../DocumentSavePublish";
import { EntryForm } from "../EntryForm";

const VIEW = "@acme/pb/admin#Builder";

/** A view with a field of the document and its own Save, as a page editor has. */
function BuilderView(): ReactElement {
  const { register } = useFormContext();
  return (
    <>
      <input aria-label="Intro" {...register("intro")} />
      <DocumentSaveAndPublish />
    </>
  );
}

const schema = {
  name: "pages",
  slug: "pages",
  label: "Pages",
  status: true,
  draftsEnabled: true,
  fields: [{ name: "intro", type: "text", label: "Intro" }],
};
const opened = {
  id: "p1",
  intro: "Opened",
  status: "draft",
  updatedAt: "2026-12-01T09:00:00.000Z",
  _rev: "3",
};
const anas = {
  ...opened,
  intro: "Ana's",
  updatedAt: "2026-12-01T09:05:00.000Z",
  _rev: "4",
};

const refusal = () =>
  Object.assign(
    new Error("This document changed since the version you gave."),
    {
      status: 409,
      code: "STALE_VERSION",
      data: {
        currentVersion: "4",
        changedBy: { kind: "person", name: "Ana Ruiz" },
        changedAt: anas.updatedAt,
      },
    }
  );

/** Hands the form another read of the document. */
let readAs: (document: typeof opened) => void = () => {};

function Page({ kind }: { kind: "entry" | "single" }): ReactElement {
  const [document, setDocument] = useState(opened);
  readAs = setDocument;
  const documentView = { component: VIEW, onExit: vi.fn() };
  return kind === "entry" ? (
    <EntryForm
      collection={schema as never}
      entry={document as never}
      mode="edit"
      documentView={documentView}
    />
  ) : (
    <SingleForm
      schema={schema as never}
      document={document as never}
      documentView={documentView}
      onSubmit={async data => ((await update(data)) as { item: never }).item}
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
  registerComponent(VIEW, BuilderView);
  useDocumentLock.mockReturnValue({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  clearRegistry();
});

const save = () =>
  document.querySelector<HTMLButtonElement>('[data-action="save"]');
const intro = () => screen.getByLabelText<HTMLInputElement>("Intro");

/** Opens the page, edits it and saves, refused because Ana saved meanwhile. */
async function refusedSave(kind: "entry" | "single"): Promise<void> {
  render(<Page kind={kind} />, { wrapper: Providers });
  await userEvent.clear(await screen.findByLabelText("Intro"));
  await userEvent.type(intro(), "Mine");
  update.mockRejectedValueOnce(refusal());
  await userEvent.click(save() as HTMLButtonElement);
  await screen.findByRole("alertdialog");
  // The failure is said while the conflict is open.
  expect(save()?.textContent).toBe("Retry save");
  // Ana's version is read behind the dialog.
  act(() => readAs(anas));
}

describe.each(["entry", "single"] as const)("a refused save, on a %s", kind => {
  it("reads Saved once the author saved anyway", async () => {
    await refusedSave(kind);
    update.mockResolvedValueOnce({
      message: "Saved",
      item: { ...anas, intro: "Mine", _rev: "5" },
    });

    await userEvent.click(screen.getByRole("button", { name: "Save anyway" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Replace their changes" })
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ intro: "Mine", _overwrite: true })
    );
    expect(save()?.textContent).toBe("Saved");
  });

  it("reads Saved once the author loaded the current version", async () => {
    await refusedSave(kind);

    await userEvent.click(
      screen.getByRole("button", { name: "Load current version" })
    );
    await waitFor(() => expect(intro().value).toBe("Ana's"));

    expect(save()?.textContent).toBe("Saved");
  });

  it("still reads Retry save where saving anyway failed, and where the author keeps editing", async () => {
    await refusedSave(kind);
    update.mockRejectedValueOnce(new Error("The server is unavailable."));
    await userEvent.click(screen.getByRole("button", { name: "Save anyway" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Replace their changes" })
    );
    await screen.findByText("The server is unavailable.");
    expect(save()?.textContent).toBe("Retry save");

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(save()?.textContent).toBe("Retry save");
    expect(intro().value).toBe("Mine");
  });
});
