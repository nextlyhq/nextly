/**
 * Delete selected while a plugin holds one of the selected rows' Delete: the
 * whole action is held, with the plugin's reason beside it, and it runs as
 * before where nothing is held.
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import { BulkActionBar } from "../BulkActionBar";

vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));

const collection = {
  slug: "things",
  fields: [{ type: "text", name: "title", label: "Title" } as never],
};

describe("BulkActionBar — a held Delete", () => {
  it("holds Delete selected, saying why", async () => {
    const onDelete = vi.fn();
    render(
      <BulkActionBar
        selectedCount={2}
        collection={collection}
        onDelete={onDelete}
        deleteHold="Choose another one first."
        onClear={vi.fn()}
      />
    );
    const button = screen.getByRole("button", { name: /Delete selected/ });
    expect(button).toBeDisabled();
    expect(screen.getByText("Choose another one first.")).toBeInTheDocument();
    await userEvent.click(button);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("runs Delete selected where nothing is held", async () => {
    const onDelete = vi.fn();
    render(
      <BulkActionBar
        selectedCount={2}
        collection={collection}
        onDelete={onDelete}
        onClear={vi.fn()}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /Delete selected/ })
    );
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
