/**
 * A version restored from History is the author's own change: the form takes
 * in the copy at the version the restore made, and that copy alone.
 *
 * The form used to wait for "a newer copy" and tell one by its `updatedAt`.
 * On a published page with no pending change yet, the restored copy starts
 * the form again for another reason (it is now a pending change), and the
 * wait went on after it. A colleague's next save then passed for the
 * author's own: their unsaved edits stayed, moved to the colleague's version,
 * and the save that followed went over the colleague's change with no
 * conflict said.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { act } from "@admin/__tests__/utils";

const { update } = vi.hoisted(() => ({ update: vi.fn() }));

vi.mock("@admin/hooks/queries/useCreateEntry", () => ({
  useCreateEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
}));
vi.mock("@admin/hooks/useCanRequest", () => ({
  useAsksTranslationStatus: () => false,
}));
vi.mock("@admin/hooks/queries/useDeleteEntry", () => ({
  useDeleteEntry: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@admin/hooks/queries/useDiscardWorkingDraft", () => ({
  useDiscardWorkingDraft: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { useEntryForm } from "../useEntryForm";

const collection = {
  name: "pages",
  label: "Pages",
  status: true,
  draftsEnabled: true,
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "summary", type: "text", label: "Summary" },
  ],
} as never;

/** A published page with a pending change, as the editor reads it. */
const pending = {
  id: "p1",
  title: "Pending",
  summary: "kept",
  status: "published",
  updatedAt: "2026-12-01T09:00:00.000Z",
  _isWorkingDraft: true,
  _rev: "3",
};
/**
 * The page after a write to its pending change, `rev` minutes past nine: the
 * read gives the pending change's own time, which moves with every write.
 */
const pendingAt = (rev: string, title: string) => ({
  ...pending,
  title,
  updatedAt: `2026-12-01T09:0${rev}:00.000Z`,
  _rev: rev,
});

afterEach(() => {
  update.mockReset();
});

interface Shown {
  entry: Record<string, unknown>;
  locale?: string;
}
function render(initial: Record<string, unknown>, locale?: string) {
  return renderHook(
    (shown: Shown) =>
      useEntryForm({
        collection,
        entry: shown.entry as never,
        mode: "edit",
        ...(shown.locale === undefined ? {} : { locale: shown.locale }),
      }),
    { initialProps: { entry: initial, locale } as Shown }
  );
}
type Rendered = ReturnType<typeof render>;

function type(rendered: Rendered, title: string) {
  act(() => {
    rendered.result.current.form.setValue("title", title, {
      shouldDirty: true,
    });
  });
}

/** Saves, and answers what the save sent. */
async function saved(rendered: Rendered): Promise<Record<string, unknown>> {
  update.mockImplementationOnce((sent: Record<string, unknown>) =>
    Promise.resolve({ message: "Saved", item: { ...pending, ...sent } })
  );
  await act(async () => {
    await rendered.result.current.handleSubmit(undefined, "save-working-draft");
  });
  return update.mock.lastCall?.[0] as Record<string, unknown>;
}

/** The page published, with no pending change. */
const { _isWorkingDraft: _none, ...published } = pending;

/** Edits in hand, sent from a version somebody else made: their change is lost. */
const overTheirs = { title: "Mine", _rev: "5" };

describe("saving after restoring a version", () => {
  it.each([
    ["a pending change", pending],
    ["no pending change", published],
  ])(
    "starts from the version the restore made, on a published page with %s",
    async (_name, entry) => {
      const rendered = render(entry);
      act(() => rendered.result.current.expectOwnChange("4"));
      // A read that started before the restore lands first.
      act(() => rendered.rerender({ entry: { ...entry } }));
      act(() => rendered.rerender({ entry: pendingAt("4", "Restored") }));
      expect(rendered.result.current.form.getValues("title")).toBe("Restored");

      type(rendered, "Edited after the restore");
      expect(await saved(rendered)).toMatchObject({
        title: "Edited after the restore",
        _rev: "4",
      });
    }
  );

  it("starts from it where the read gives the restored copy the same time", async () => {
    const rendered = render(pending);
    act(() => rendered.result.current.expectOwnChange("4"));
    act(() =>
      rendered.rerender({
        entry: {
          ...pendingAt("4", "Restored"),
          updatedAt: pending.updatedAt,
        },
      })
    );

    type(rendered, "Edited after the restore");
    expect(await saved(rendered)).toMatchObject({ _rev: "4" });
  });
});

describe("someone else's newer version after a restore", () => {
  it.each([
    ["a pending change", pending],
    ["no pending change", published],
  ])(
    "is never saved over unseen, on a published page with %s",
    async (_name, entry) => {
      const rendered = render(entry);
      act(() => rendered.result.current.expectOwnChange("4"));
      act(() => rendered.rerender({ entry: pendingAt("4", "Restored") }));
      type(rendered, "Mine");
      act(() => rendered.rerender({ entry: pendingAt("5", "Ana's") }));

      expect(await saved(rendered)).not.toMatchObject(overTheirs);
    }
  );

  it("is never saved over unseen where they saved before the restore was read back", async () => {
    const rendered = render(pending);
    act(() => rendered.result.current.expectOwnChange("4"));
    type(rendered, "Mine");
    act(() => rendered.rerender({ entry: pendingAt("5", "Ana's") }));

    expect(await saved(rendered)).not.toMatchObject(overTheirs);
  });

  it("is refused by the server where no read brought it, the save naming the restore's version", async () => {
    const rendered = render(published);
    act(() => rendered.result.current.expectOwnChange("4"));
    act(() => rendered.rerender({ entry: pendingAt("4", "Restored") }));
    type(rendered, "Mine");
    update.mockRejectedValueOnce(
      Object.assign(new Error("This document changed."), {
        status: 409,
        code: "STALE_VERSION",
        data: { currentVersion: "5" },
      })
    );
    await act(async () => {
      await rendered.result.current.handleSubmit(
        undefined,
        "save-working-draft"
      );
    });

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Mine", _rev: "4" })
    );
    expect(rendered.result.current.versionConflict).not.toBeNull();
    expect(rendered.result.current.form.getValues("title")).toBe("Mine");
  });
});

describe("a change of language after a restore", () => {
  const inEnglish = (rev: string, title: string) => ({
    ...pendingAt(rev, title),
    _rev: `${rev}.en:3`,
  });
  const inSpanish = (rev: string, language: string, title: string) => ({
    ...pendingAt(rev, title),
    _rev: `${rev}.es:${language}`,
  });

  it("never saves over a colleague's change to the language moved to", async () => {
    // 🔴 The restore was made in English; the form is in Spanish before its
    // copy is read. The next newer Spanish copy is not the author's restore.
    const rendered = render(inEnglish("3", "Pending"), "en");
    act(() => rendered.result.current.expectOwnChange("4.en:3"));
    act(() =>
      rendered.rerender({ entry: inSpanish("4", "1", "Hola"), locale: "es" })
    );
    type(rendered, "Mine");
    act(() =>
      rendered.rerender({ entry: inSpanish("5", "2", "De Ana"), locale: "es" })
    );

    expect(await saved(rendered)).not.toMatchObject({
      title: "Mine",
      _rev: "5.es:2",
    });
  });

  it("starts from the restore's version on returning to its language", async () => {
    const rendered = render(inEnglish("3", "Pending"), "en");
    act(() => rendered.result.current.expectOwnChange("4.en:3"));
    act(() =>
      rendered.rerender({ entry: inSpanish("4", "1", "Hola"), locale: "es" })
    );
    act(() =>
      rendered.rerender({ entry: inEnglish("4", "Restored"), locale: "en" })
    );
    type(rendered, "Mine");
    expect(await saved(rendered)).toMatchObject({
      title: "Mine",
      _rev: "4.en:3",
    });

    // And the restore is no longer awaited: Ana's newer copy is hers.
    type(rendered, "Mine again");
    act(() =>
      rendered.rerender({ entry: inEnglish("6", "Ana's"), locale: "en" })
    );
    expect(await saved(rendered)).not.toMatchObject({
      title: "Mine again",
      _rev: "6.en:3",
    });
  });
});

describe("a change a plugin's surface made, which names no version", () => {
  it("is no longer awaited once it made the page's first pending change", async () => {
    // Told by time, since nothing says which version it made. Its copy starts
    // the form again, as the first pending change does, and ends the wait.
    const rendered = render(published);
    act(() => rendered.result.current.expectOwnChange());
    act(() => rendered.rerender({ entry: pendingAt("4", "The plugin's") }));
    type(rendered, "Mine");
    act(() => rendered.rerender({ entry: pendingAt("5", "Ana's") }));

    expect(await saved(rendered)).not.toMatchObject(overTheirs);
  });
});
