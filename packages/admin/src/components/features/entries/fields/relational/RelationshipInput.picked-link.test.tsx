/**
 * The link field stores the picked entry's id, whatever fields the entry has of its own, one named
 * like a part of the link among them. Picked through the real field, its search answered here.
 */
import { ShortcutProvider, TooltipProvider } from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RelationshipFieldConfig } from "nextly/config";
import type { ReactElement } from "react";
import { useForm, type UseFormReturn } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@admin/hooks/useDebouncedValue", () => ({
  useDebouncedValue: (value: unknown) => value,
}));

/** The one entry the search finds, the same answer on every render. */
const answer = vi.hoisted(() => ({
  data: {
    items: [] as Record<string, unknown>[],
    meta: { hasNext: false, total: 1 },
  },
  isLoading: false,
  isFetching: false,
  isPlaceholderData: false,
  isError: false,
  refetch: () => Promise.resolve(),
}));
vi.mock("@admin/hooks/queries", () => ({ useEntries: () => answer }));

const { RelationshipInput } = await import("./RelationshipInput");

afterEach(cleanup);

const ENTRIES: Record<string, Record<string, unknown>> = {
  "no such field": {},
  "a field named value": { value: "a text of its own" },
  "a field named relationTo": { relationTo: "a text of its own" },
};

type Goal = { goal: unknown };

/** What the form holds once the entry is picked, and the field as it is shown then. */
async function pick(own: Record<string, unknown>, more: object) {
  answer.data.items = [{ id: "t1", title: "Open Source", ...own }];
  let form: UseFormReturn<Goal> | undefined;
  function Field(): ReactElement {
    form = useForm<Goal>({ defaultValues: { goal: null } });
    const field = {
      type: "relationship",
      name: "goal",
      label: "Goal",
      ...more,
    } as unknown as RelationshipFieldConfig;
    return (
      <RelationshipInput name="goal" field={field} control={form.control} />
    );
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ShortcutProvider isApple={false}>
        <TooltipProvider>
          <Field />
        </TooltipProvider>
      </ShortcutProvider>
    </QueryClientProvider>
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^(Add|Select) Goal/ }));
  await user.click(await screen.findByText("Open Source"));
  return form?.getValues("goal");
}

describe.each(Object.keys(ENTRIES))("an entry with %s", kind => {
  const own = ENTRIES[kind];
  const pair = { relationTo: "tags", value: "t1" };

  it("is linked by its id in a field of several collections", async () => {
    const goal = await pick(own, { relationTo: ["tags", "docs"] });
    expect(goal).toMatchObject(pair);
  });

  it("is linked by its id in a list of several collections", async () => {
    const more = { relationTo: ["tags", "docs"], hasMany: true };
    expect(await pick(own, more)).toMatchObject([pair]);
  });

  it.each([{}, { hasMany: true }])(
    "is shown as any picked entry is, in a field of several collections: %o",
    async list => {
      const more = { relationTo: ["tags", "docs"], ...list };
      const shown = async (fields: Record<string, unknown>) => {
        await pick(fields, more);
        const text = document.body.textContent;
        cleanup();
        return text;
      };
      expect(await shown(own)).toBe(await shown({}));
    }
  );

  it("is linked by its id in a field of one collection", async () => {
    expect(await pick(own, { relationTo: "tags" })).toMatchObject({ id: "t1" });
    expect(screen.getByText("Open Source")).toBeDefined();
    cleanup();
    const listed = await pick(own, { relationTo: "tags", hasMany: true });
    expect(listed).toMatchObject([{ id: "t1" }]);
  });
});
