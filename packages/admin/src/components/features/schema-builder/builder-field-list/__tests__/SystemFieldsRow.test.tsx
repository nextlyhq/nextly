// Why: PR D collapses the 2-row "Built in" group into a single
// horizontal row labeled "System Fields" containing all 5 reserved
// names (title, slug, id, createdAt, updatedAt). The entity's built-in
// fields (title, slug) are buttons that open their settings, as an outline
// row does; the internal names have none to open and stay plain labels.
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import type { BuilderField } from "../../types";
import { SystemFieldsRow } from "../SystemFieldsRow";

const titleField: BuilderField = {
  id: "system_title",
  name: "title",
  label: "Title",
  type: "text",
  isSystem: true,
  validation: { required: true },
};
const slugField: BuilderField = {
  id: "system_slug",
  name: "slug",
  label: "Slug",
  type: "text",
  isSystem: true,
  validation: {},
};

describe("SystemFieldsRow", () => {
  it("renders all 5 system field names (title, slug, id, createdAt, updatedAt)", () => {
    render(
      <SystemFieldsRow
        systemFields={[titleField, slugField]}
        onSetVisible={vi.fn()}
        onSelect={vi.fn()}
        selectedId={null}
      />
    );
    expect(screen.getByText("title")).toBeInTheDocument();
    expect(screen.getByText("slug")).toBeInTheDocument();
    expect(screen.getByText("id")).toBeInTheDocument();
    expect(screen.getByText("createdAt")).toBeInTheDocument();
    expect(screen.getByText("updatedAt")).toBeInTheDocument();
  });

  it("renders the 'System fields' label above the box", () => {
    render(
      <SystemFieldsRow
        systemFields={[titleField, slugField]}
        onSetVisible={vi.fn()}
        onSelect={vi.fn()}
        selectedId={null}
      />
    );
    expect(screen.getByText(/^System fields$/)).toBeInTheDocument();
  });

  it("draws Hide at least 24px tall, and each chip's type at the chip's own colour", () => {
    render(
      <SystemFieldsRow
        systemFields={[titleField, slugField]}
        onSetVisible={vi.fn()}
        onSelect={vi.fn()}
        selectedId={null}
      />
    );
    // jsdom lays nothing out, so this reads the classes that size and colour.
    expect(screen.getByRole("button", { name: /^hide$/i }).className).toMatch(
      /(^|\s)min-h-6(\s|$)/
    );
    const chip = document.querySelector('[data-row-id="system-title"]');
    for (const part of chip?.querySelectorAll("span") ?? []) {
      expect(part.className).not.toMatch(/opacity-/);
    }
  });

  it("renders a Hide button (PR G alert-style)", () => {
    render(
      <SystemFieldsRow
        systemFields={[titleField, slugField]}
        onSetVisible={vi.fn()}
        onSelect={vi.fn()}
        selectedId={null}
      />
    );
    expect(screen.getByRole("button", { name: /^hide$/i })).toBeInTheDocument();
  });

  // The outline does not draw the built-in fields, so their chips are the way to their settings:
  // real buttons, reached by Tab, opening the field as selecting a row does.
  it("opens a built-in field's settings from its chip, by click and by keyboard", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <SystemFieldsRow
        systemFields={[titleField, slugField]}
        onSetVisible={vi.fn()}
        onSelect={onSelect}
        selectedId={null}
      />
    );
    const title = screen.getByRole("button", {
      name: /^Open settings for title\b/,
    });
    expect(title).toHaveAttribute("type", "button");
    expect(title).toHaveTextContent("title");
    await user.click(title);
    expect(onSelect).toHaveBeenLastCalledWith("system_title");

    screen.getByRole("button", { name: /^Open settings for slug\b/ }).focus();
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenLastCalledWith("system_slug");
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("leaves the internal names as plain labels, with nothing to open", () => {
    render(
      <SystemFieldsRow
        systemFields={[titleField, slugField]}
        onSetVisible={vi.fn()}
        onSelect={vi.fn()}
        selectedId={null}
      />
    );
    // Hide and the two built-in fields' chips are the row's only buttons.
    expect(screen.getAllByRole("button")).toHaveLength(3);
    for (const internal of ["id", "createdAt", "updatedAt"]) {
      expect(screen.getByText(internal).closest("button")).toBeNull();
    }
  });

  it("shows the chip of the field whose settings are open as selected", () => {
    render(
      <SystemFieldsRow
        systemFields={[titleField, slugField]}
        onSetVisible={vi.fn()}
        onSelect={vi.fn()}
        selectedId="system_slug"
      />
    );
    const slug = screen.getByRole("button", {
      name: /^Open settings for slug\b/,
    });
    const title = screen.getByRole("button", {
      name: /^Open settings for title\b/,
    });
    expect(slug).toHaveAttribute("data-selected", "true");
    expect(title).not.toHaveAttribute("data-selected");
    // Told to a screen reader as well, not by colour alone.
    expect(slug).toHaveAttribute("aria-expanded", "true");
    expect(title).toHaveAttribute("aria-expanded", "false");
  });

  it("invokes onSetVisible(false) when the Hide button is clicked", async () => {
    const user = userEvent.setup();
    const onSetVisible = vi.fn();
    render(
      <SystemFieldsRow
        systemFields={[titleField, slugField]}
        onSetVisible={onSetVisible}
        onSelect={vi.fn()}
        selectedId={null}
      />
    );
    await user.click(screen.getByRole("button", { name: /^hide$/i }));
    expect(onSetVisible).toHaveBeenCalledWith(false);
  });

  it("broadcasts via window event so the Settings modal switch stays in sync", async () => {
    const user = userEvent.setup();
    const handler = vi.fn();
    window.addEventListener("builder:show-system-fields", handler);
    render(
      <SystemFieldsRow
        systemFields={[titleField, slugField]}
        onSetVisible={vi.fn()}
        onSelect={vi.fn()}
        selectedId={null}
      />
    );
    await user.click(screen.getByRole("button", { name: /^hide$/i }));
    expect(handler).toHaveBeenCalled();
    const evt = handler.mock.lastCall?.[0] as CustomEvent<boolean>;
    expect(evt.detail).toBe(false);
    window.removeEventListener("builder:show-system-fields", handler);
  });
});
