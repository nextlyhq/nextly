/**
 * A read whose version is not named yet, because the next save would still
 * send something older than it, stays unnamed until nothing older is left:
 * through the view closing, opening again, and another read arriving.
 *
 * The entry form's own hook and the open view's, together. The reads are the
 * author's own change by a plugin's panel, the one kind that keeps unsaved
 * edits over it; a colleague's change stands in the same read.
 */
import { render } from "@testing-library/react";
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

import { useOpenViewCopy } from "../open-view-copy";
import { useEntryForm, type UseEntryFormReturn } from "../useEntryForm";

const collection = {
  name: "pages",
  label: "Pages",
  status: true,
  draftsEnabled: true,
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "layout", type: "textarea", label: "Layout" },
    { name: "summary", type: "text", label: "Summary" },
  ],
} as never;

/** The page at version `rev`, read that many minutes past nine. */
const at = (rev: number, over: Record<string, unknown> = {}) => ({
  id: "p1",
  title: "Page",
  layout: "A",
  summary: "kept",
  status: "draft",
  updatedAt: `2026-12-01T09:0${String(rev)}:00.000Z`,
  _rev: String(rev),
  ...over,
});
type Read = ReturnType<typeof at>;

let editor: UseEntryFormReturn;
function View(): null {
  useOpenViewCopy(editor.viewVersion, editor.form, () => "layout", true);
  return null;
}
function Page({ read, view }: { read: Read; view: boolean }) {
  editor = useEntryForm({ collection, entry: read as never, mode: "edit" });
  return view ? <View /> : null;
}

/** The page at version 3 with its view open. */
function opened() {
  const first = at(3);
  const { rerender } = render(<Page read={first} view />);
  let shown = { read: first, view: true };
  const show = (next: Partial<typeof shown>) => {
    shown = { ...shown, ...next };
    act(() => rerender(<Page {...shown} />));
  };
  return {
    read: (read: Read) => show({ read }),
    /** A read the author's own change by a plugin's panel brought. */
    own: (read: Read) => {
      act(() => editor.expectOwnChange());
      show({ read });
    },
    closeView: () => show({ view: false }),
    openView: () => show({ view: true }),
  };
}

const type = (name: string, value: string) =>
  act(() => editor.form.setValue(name, value, { shouldDirty: true }));

/** Saves, and answers what the save sent. */
async function saved(
  answer?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  update.mockImplementationOnce((sent: Record<string, unknown>) =>
    Promise.resolve({
      message: "Saved",
      item: { ...at(9), ...sent, ...answer },
    })
  );
  await act(async () => {
    await editor.handleSubmit(undefined, "save-draft");
  });
  return update.mock.lastCall?.[0] as Record<string, unknown>;
}

afterEach(() => {
  update.mockReset();
});

describe("a read that left the layout alone and changed the title being edited", () => {
  it("is not named once the view closed", async () => {
    const page = opened();
    type("title", "Mine");
    page.own(at(4, { title: "Ana's" }));
    page.closeView();

    expect(await saved()).toMatchObject({ title: "Mine", _rev: "3" });
  });

  it("is not named once the view opened again", async () => {
    const page = opened();
    type("title", "Mine");
    page.own(at(4, { title: "Ana's" }));
    page.closeView();
    page.openView();

    expect(await saved()).toMatchObject({ title: "Mine", _rev: "3" });
  });

  it("is not named by a later read that changed nothing more", async () => {
    const page = opened();
    type("title", "Mine");
    page.own(at(4, { title: "Ana's" }));
    page.own(at(5, { title: "Ana's" }));

    expect(await saved()).toMatchObject({ title: "Mine", _rev: "3" });
  });

  it("is named once the author took the new title for their own", async () => {
    const page = opened();
    type("title", "Mine");
    page.own(at(4, { title: "Ana's" }));
    type("title", "Ana's");
    page.closeView();

    expect(await saved()).toMatchObject({ title: "Ana's", _rev: "4" });
  });
});

describe("a layout handed back by a view that closed over an untaken read", () => {
  it("stays on the version it began from when the author's own change is read next", async () => {
    const page = opened();
    page.read(at(4, { layout: "Ana's" }));
    // The view hands its older layout to the form as it closes.
    type("layout", "A, mine");
    page.closeView();
    page.own(at(5, { layout: "Ana's" }));

    expect(await saved()).toMatchObject({ layout: "A, mine", _rev: "3" });
  });
});

describe("what a view begins from after the author's own save", () => {
  it("is what it saved, so the content from before it, put back by somebody, is not taken for unchanged", async () => {
    const page = opened();
    // The view hands over B before the save writes.
    type("layout", "B");
    await saved(at(4, { layout: "B" }));
    page.read(at(4, { layout: "B" }));
    // Ana restores A.
    page.read(at(5, { layout: "A" }));
    type("layout", "B, more");

    expect(await saved()).toMatchObject({ layout: "B, more", _rev: "4" });
  });
});

describe("the second read after a colleague's change", () => {
  it("is measured from the version named, not from the read before it", async () => {
    // An API key changed the title under an unsaved one. The form shows the
    // first read's values as its own starting ones from then on, so a second
    // read compared with those finds nothing new.
    const page = opened();
    type("title", "Mine");
    page.own(at(4, { title: "The key's" }));
    page.own(at(5, { title: "The key's" }));
    page.closeView();
    page.openView();
    page.own(at(6, { title: "The key's" }));

    expect(await saved()).toMatchObject({ title: "Mine", _rev: "3" });
  });

  it("is too where the first came with the time of the copy on screen", async () => {
    // The same time on both: the form keeps the edits and names no version.
    const page = opened();
    type("title", "Mine");
    page.read({ ...at(4, { title: "The key's" }), updatedAt: at(3).updatedAt });
    page.own(at(5, { title: "The key's" }));

    expect(await saved()).toMatchObject({ title: "Mine", _rev: "3" });
  });

  it("is too with no view open", async () => {
    const page = opened();
    page.closeView();
    type("title", "Mine");
    page.own(at(4, { title: "The key's" }));
    page.own(at(5, { title: "The key's" }));

    expect(await saved()).toMatchObject({ title: "Mine", _rev: "3" });
  });
});

describe("a recovery point restored over an untaken read", () => {
  it("names the version its edits began from, though the layout is the read's", async () => {
    const page = opened();
    page.read(at(4, { title: "Ana's", layout: "Ana's" }));
    // The recovered copy: an older title, over the very layout read.
    act(() => {
      editor.form.reset({ title: "Recovered", layout: "Ana's" });
      editor.adoptRecoveredVersion("2");
    });
    page.closeView();
    page.openView();

    expect(await saved()).toMatchObject({ title: "Recovered", _rev: "2" });
  });

  it("is not moved from it by the next read", async () => {
    const page = opened();
    act(() => {
      editor.form.reset({ title: "Recovered", layout: "A" });
      editor.adoptRecoveredVersion("2");
    });
    type("title", "Recovered, mine");
    page.own(at(4, { title: "Ana's" }));

    expect(await saved()).toMatchObject({ _rev: "2" });
  });
});

describe("the author's own work, with nobody else writing", () => {
  it("is saved after a plugin's panel wrote a field they are not editing", async () => {
    const page = opened();
    type("title", "Mine");
    type("layout", "A, mine");
    page.own(at(4, { summary: "The plugin's" }));

    expect(await saved()).toMatchObject({
      title: "Mine",
      layout: "A, mine",
      summary: "The plugin's",
      _rev: "4",
    });
  });

  it("is saved after it wrote the very value they had typed", async () => {
    const page = opened();
    type("title", "Mine");
    page.own(at(4, { title: "Mine" }));

    expect(await saved()).toMatchObject({ title: "Mine", _rev: "4" });
  });

  it("is saved after they restored a version from History and edited it", async () => {
    const page = opened();
    // The view is away while the restore runs, and opens on what it made.
    page.closeView();
    act(() => editor.expectOwnChange("4"));
    page.read(at(4, { title: "Old", layout: "Old" }));
    page.openView();
    type("layout", "Old, mine");
    type("title", "Mine");

    expect(await saved()).toMatchObject({ layout: "Old, mine", _rev: "4" });
  });

  it("is saved after they published chosen parts, which stores their edits first", async () => {
    const page = opened();
    type("layout", "B");
    // Publishing parts with unsaved edits saves them, then publishes: the
    // version moves again, by a write that tells the form nothing.
    await saved(at(4, { layout: "B" }));
    page.read(at(5, { layout: "B", status: "published" }));
    type("layout", "B, more");

    expect(await saved()).toMatchObject({ layout: "B, more", _rev: "5" });
  });

  it("is refused where the plugin's panel changed the very field being edited", async () => {
    const page = opened();
    type("title", "Mine");
    page.own(at(4, { title: "The plugin's" }));

    expect(await saved()).toMatchObject({ title: "Mine", _rev: "3" });
  });
});

describe("a new entry's first save and the one after it", () => {
  it("starts from the version the first save made", async () => {
    const { rerender } = render(
      <Page read={undefined as never} view={false} />
    );
    act(() => rerender(<Page read={at(1)} view />));
    type("layout", "First");
    expect(await saved(at(2, { layout: "First" }))).toMatchObject({
      _rev: "1",
    });
    act(() => rerender(<Page read={at(2, { layout: "First" })} view />));
    type("layout", "Second");

    expect(await saved()).toMatchObject({ layout: "Second", _rev: "2" });
  });
});
