/**
 * "Restore as draft" from a document view: unsaved work is saved first only
 * when the author chose to, and a failed save restores nothing; the view goes
 * before the server restores, the restore is judged from the version the copy
 * started from, discarded work is dropped before the read-back, and the view
 * is drawn afresh once the form holds the restored draft, or at once when
 * the server refuses.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { describe, it, expect, vi, beforeEach } from "vitest";

const { restoreMock } = vi.hoisted(() => ({ restoreMock: vi.fn() }));

vi.mock("@admin/services/versionApi", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/services/versionApi")
  >("@admin/services/versionApi");
  return {
    ...actual,
    versionApi: { ...actual.versionApi, restore: restoreMock },
  };
});

import { useViewVersionRestore } from "../view-version-restore";

const scope = { kind: "collection" as const, slug: "pages", entryId: "e1" };

beforeEach(() => {
  restoreMock.mockReset();
  restoreMock.mockResolvedValue({
    message: "Version restored.",
    restoredFrom: 3,
  });
});

/** The hook over a real form, with what the editor would hand it. */
function setup(
  overrides: {
    saveDraft?: () => Promise<
      { ok: true } | { ok: false; reason: "cancelled"; message: string }
    >;
  } = {}
) {
  const calls: string[] = [];
  const saveDraft =
    overrides.saveDraft ??
    vi.fn(() => {
      calls.push("save");
      return Promise.resolve({ ok: true as const });
    });
  const versionFor = vi.fn(() => Promise.resolve("rev-after-save"));
  restoreMock.mockImplementation(() => {
    calls.push("restore");
    return Promise.resolve({
      message: "",
      restoredFrom: 3,
      droppedFields: ["offer"],
    });
  });
  const hook = renderHook(() => {
    const form = useForm<Record<string, unknown>>({
      defaultValues: { title: "Saved" },
    });
    const restore = useViewVersionRestore({
      form,
      saveDraft,
      versionFor,
      // The read-back: the form takes the restored draft in as its own.
      takeOwnChange: () => {
        calls.push("read-back");
        form.reset({ title: "Restored" });
        return Promise.resolve();
      },
      readVersion: undefined,
    });
    return { form, restore };
  });
  return { hook, calls, saveDraft, versionFor };
}

type Setup = ReturnType<typeof setup>["hook"];

/**
 * Starts a restore and waits for its outcome. Started inside `act`, so the
 * view's withdrawal is drawn, and awaited outside it, as a click's work runs
 * on after the click: an `act` held open across the whole restore would hold
 * back the very render the restore waits for.
 */
async function run(
  hook: Setup,
  args: Parameters<Setup["result"]["current"]["restore"]["restoreAsDraft"]>[0]
): Promise<unknown> {
  let pending: Promise<unknown> = Promise.resolve();
  await act(async () => {
    pending = hook.result.current.restore.restoreAsDraft(args);
  });
  let outcome: unknown;
  await waitFor(async () => {
    outcome = await pending;
  });
  return outcome;
}

describe("restoring a version as the draft from a document view", () => {
  it("saves unsaved work first when asked, then restores from the saved version and draws the view afresh", async () => {
    const { hook, calls, versionFor } = setup();
    const before = hook.result.current.restore.generation;

    const outcome = await run(hook, {
      scope,
      versionNo: 3,
      locale: null,
      choice: "save",
    });

    // With the fields the server left out, which the notice names.
    expect(outcome).toEqual({ ok: true, left: ["offer"] });
    expect(calls).toEqual(["save", "restore", "read-back"]);
    expect(versionFor).toHaveBeenCalledWith(null);
    expect(restoreMock).toHaveBeenCalledWith(scope, 3, "rev-after-save");
    await waitFor(() =>
      expect(hook.result.current.restore.generation).toBe(before + 1)
    );
    expect(hook.result.current.restore.withdrawn).toBe(false);
    expect(hook.result.current.form.getValues("title")).toBe("Restored");
  });

  it("restores nothing when the save of unsaved work fails", async () => {
    const saveDraft = vi.fn(() =>
      Promise.resolve({
        ok: false as const,
        reason: "cancelled" as const,
        message: "A required field is empty.",
      })
    );
    const { hook } = setup({ saveDraft });

    const outcome = await run(hook, {
      scope,
      versionNo: 3,
      locale: null,
      choice: "save",
    });

    expect(outcome).toEqual({
      ok: false,
      message:
        "Your changes weren't saved, so nothing was restored. A required field is empty.",
    });
    expect(restoreMock).not.toHaveBeenCalled();
    expect(hook.result.current.restore.withdrawn).toBe(false);
  });

  it("saves nothing without being asked, and drops discarded work before the read-back", async () => {
    const { hook, calls, saveDraft } = setup();
    act(() =>
      hook.result.current.form.setValue("title", "Typed", { shouldDirty: true })
    );
    const reset = vi.spyOn(hook.result.current.form, "reset");

    await run(hook, {
      scope,
      versionNo: 3,
      locale: null,
      choice: "discard",
    });

    expect(saveDraft).not.toHaveBeenCalled();
    expect(calls).toEqual(["restore", "read-back"]);
    // The discard is the first reset, before the read-back's.
    expect(reset.mock.calls[0]).toEqual([]);
    await waitFor(() =>
      expect(hook.result.current.form.getValues("title")).toBe("Restored")
    );
  });

  it("draws the view again over the form as it was when the server refuses", async () => {
    const { hook } = setup();
    restoreMock.mockImplementation(() =>
      Promise.reject(new Error("This page changed since you opened it."))
    );
    const before = hook.result.current.restore.generation;

    const outcome = await run(hook, {
      scope,
      versionNo: 3,
      locale: null,
      choice: null,
    });

    expect(outcome).toMatchObject({ ok: false });
    expect(hook.result.current.restore.withdrawn).toBe(false);
    expect(hook.result.current.restore.generation).toBe(before + 1);
    expect(hook.result.current.form.getValues("title")).toBe("Saved");
  });

  it("waits for the read of the restored version, not an earlier read landing meanwhile", async () => {
    restoreMock.mockResolvedValue({
      message: "",
      restoredFrom: 3,
      _rev: "rev-restored",
    });
    const takenIn = vi.fn();
    const hook = renderHook(
      ({ readVersion }: { readVersion: string }) => {
        const form = useForm<Record<string, unknown>>({
          defaultValues: { title: "Saved" },
        });
        const restore = useViewVersionRestore({
          form,
          saveDraft: undefined,
          versionFor: () => Promise.resolve("rev-saved"),
          // A save's own read lands first: the form starts again from it.
          takeOwnChange: made => {
            takenIn(made);
            form.reset({ title: "Saved" });
            return Promise.resolve();
          },
          readVersion,
        });
        return { form, restore };
      },
      { initialProps: { readVersion: "rev-saved" } }
    );
    const before = hook.result.current.restore.generation;
    await run(hook as never, {
      scope,
      versionNo: 3,
      locale: null,
      choice: null,
    });

    // Read back as the version the restore made, so the form can tell it from
    // anyone else's.
    expect(takenIn).toHaveBeenCalledWith("rev-restored");
    // Still away: the read that reached the form is not the restore's.
    expect(hook.result.current.restore.withdrawn).toBe(true);
    expect(hook.result.current.restore.generation).toBe(before);

    // The restored version's read arrives: the view is drawn over it.
    act(() => hook.result.current.form.reset({ title: "Restored" }));
    hook.rerender({ readVersion: "rev-restored" });
    await waitFor(() =>
      expect(hook.result.current.restore.generation).toBe(before + 1)
    );
    expect(hook.result.current.restore.withdrawn).toBe(false);
  });
});
