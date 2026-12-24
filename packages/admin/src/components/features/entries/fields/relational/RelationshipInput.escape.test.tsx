/**
 * Escape inside the relationship picker closes the picker, and only the
 * picker.
 *
 * The picker is drawn inside the field rather than as a popover, so nothing
 * of a popover's own took Escape: inside its search box Escape did nothing at
 * all, and from one of its buttons it reached the entry form's own Escape,
 * which leaves the form and so asked whether to discard every change. Driven
 * through the real shortcut layer, with the entry form's Escape registered
 * beside the field as the editor registers it.
 */
import { ShortcutProvider, TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RelationshipFieldConfig } from "nextly/config";
import type { ReactElement } from "react";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useEntryFormShortcuts } from "@admin/hooks/useKeyboardShortcuts";

vi.mock("@admin/hooks/useDebouncedValue", () => ({
  useDebouncedValue: (value: unknown) => value,
}));

/**
 * One answer, the same object on every render, as the query cache hands it
 * back: a fresh object per render would read as a new answer each time.
 */
const ANSWER = {
  data: {
    items: [
      { id: "t1", name: "Open Source" },
      { id: "t2", name: "Community" },
    ],
    meta: { hasNext: false, total: 2 },
  },
  isLoading: false,
  isFetching: false,
  isPlaceholderData: false,
  isError: false,
  refetch: () => Promise.resolve(),
};

vi.mock("@admin/hooks/queries", () => ({
  useEntries: () => ANSWER,
}));

const { RelationshipInput } = await import("./RelationshipInput");

afterEach(cleanup);

const TAGS = {
  type: "relationship",
  name: "tags",
  label: "Tags",
  relationTo: "tags",
  hasMany: true,
} as unknown as RelationshipFieldConfig;

function Form({ onCancel }: { onCancel: () => void }): ReactElement {
  const form = useForm<{ tags: unknown }>({ defaultValues: { tags: [] } });
  // A form with nothing unsaved, the one Escape may leave: so a picker that
  // let the key through would show here as the form being left.
  useEntryFormShortcuts({ onSave: () => {}, onCancel, isDirty: false });
  return (
    <div data-field="tags">
      <RelationshipInput name="tags" field={TAGS} control={form.control} />
    </div>
  );
}

function renderForm(onCancel: () => void) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ShortcutProvider isApple={false}>
        <TooltipProvider>
          <Form onCancel={onCancel} />
        </TooltipProvider>
      </ShortcutProvider>
    </QueryClientProvider>
  );
}

const searchBox = () => screen.queryByPlaceholderText("Search...");
const opener = () => screen.getByRole("button", { name: /Add Tags/ });

describe("Escape in the relationship picker", () => {
  it("closes the picker from its search box, with the focus back on the button that opened it", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderForm(onCancel);

    await user.click(opener());
    expect(searchBox()).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(searchBox()).toBeNull();
    expect(opener()).toHaveFocus();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("closes the picker from one of its results, and never leaves the form", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderForm(onCancel);

    await user.click(opener());
    act(() => {
      screen.getByRole("button", { name: /Open Source/ }).focus();
    });

    await user.keyboard("{Escape}");
    expect(searchBox()).toBeNull();
    expect(opener()).toHaveFocus();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("keeps the keyboard in the picker after a pick, so Escape still closes it", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderForm(onCancel);

    await user.click(opener());
    await user.click(screen.getByRole("button", { name: /Open Source/ }));
    // The result picked is no longer offered, so its button is gone; the
    // search box takes the focus rather than the page.
    expect(searchBox()).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(searchBox()).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("still leaves the form from outside every field", async () => {
    // The control: the form's own Escape is registered and reachable.
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderForm(onCancel);

    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
