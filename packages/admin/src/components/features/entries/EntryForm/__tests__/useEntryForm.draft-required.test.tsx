/**
 * Save Draft sends an entry whose required field is still empty, and Publish
 * holds it back in the form, naming the field: a draft leaves `required` to
 * publishing, as the server does.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { act } from "@admin/__tests__/utils";

const { create, update } = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useCreateEntry", () => ({
  useCreateEntry: () => ({ mutateAsync: create, isPending: false }),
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
  name: "guides",
  label: "Guides",
  status: true,
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "summary", type: "text", label: "Summary", required: true },
  ],
} as never;

afterEach(() => {
  create.mockReset();
  update.mockReset();
});

describe("useEntryForm and a required field a draft leaves empty", () => {
  it("Save Draft sends it as a draft", async () => {
    create.mockResolvedValue({ item: { id: "g1", title: "Draft" } });
    const { result } = renderHook(() =>
      useEntryForm({ collection, mode: "create" })
    );
    act(() => {
      result.current.form.setValue("title", "Draft");
    });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.handleSubmit(undefined, "save-draft");
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({
      title: "Draft",
      status: "draft",
    });
    expect(outcome).toMatchObject({ ok: true });
  });

  it("Publish holds it back, naming the field, and sends nothing", async () => {
    const { result } = renderHook(() =>
      useEntryForm({ collection, mode: "create" })
    );
    act(() => {
      result.current.form.setValue("title", "Live");
    });

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.handleSubmit(undefined, "publish");
    });

    expect(create).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ ok: false, reason: "invalid" });
    expect(result.current.form.getFieldState("summary").error?.message).toBe(
      "Summary is required."
    );
  });

  it("a Publish after a Save Draft is held to required again", async () => {
    create.mockResolvedValue({ item: { id: "g1", title: "Draft" } });
    const { result } = renderHook(() =>
      useEntryForm({ collection, mode: "create" })
    );
    await act(async () => {
      await result.current.handleSubmit(undefined, "save-draft");
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.handleSubmit(undefined, "publish");
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("so is a Publish after a saved draft was saved again, whose answer leaves the empty field out", async () => {
    update.mockResolvedValue({ item: { id: "g1", title: "Second" } });
    const draft = { id: "g1", title: "Draft", summary: null, status: "draft" };
    const { result } = renderHook(() =>
      useEntryForm({ collection, mode: "edit", entry: draft })
    );
    act(() => {
      result.current.form.setValue("title", "Second", { shouldDirty: true });
    });
    await act(async () => {
      await result.current.handleSubmit(undefined, "save-draft");
    });
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.handleSubmit(undefined, "publish");
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ ok: false, reason: "invalid" });
  });
});
