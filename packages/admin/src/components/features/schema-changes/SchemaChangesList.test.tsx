// @vitest-environment jsdom
/**
 * The Schema changes list draws each change in plain words, with who made it
 * and when, marks a failure and says why, and offers "Load more" while older
 * changes remain.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { JournalRow } from "@admin/services/journalApi";

// The admin's own formatter, in the General Settings time zone; marked so a
// time shown in the browser's zone can't pass.
vi.mock("@admin/hooks/useAdminDateFormatter", () => ({
  formatDateWithAdminTimezone: (value: Date | string) =>
    `ADMIN-TZ ${new Date(value).toISOString()}`,
}));
import type { EntityNames } from "./schema-change-words";
import { SchemaChangesList } from "./SchemaChangesList";

const NOW = new Date("2026-12-08T12:00:00.000Z").getTime();

const NAMES: EntityNames = {
  collection: slug => (slug === "posts" ? "Posts" : undefined),
  single: slug => (slug === "home" ? "Home page" : undefined),
};

function row(overrides: Partial<JournalRow>): JournalRow {
  return {
    id: "a",
    source: "ui",
    event: "ui_save",
    status: "success",
    scope: { kind: "collection", slug: "posts" },
    appliedBy: { kind: "person", name: "Sara", standing: "found" },
    startedAt: "2026-12-08T11:58:00.000Z",
    endedAt: "2026-12-08T11:58:00.199Z",
    durationMs: 199,
    errorCode: null,
    errorMessage: null,
    ...overrides,
  };
}

const ROWS: JournalRow[] = [
  row({ id: "builder" }),
  row({
    id: "code",
    event: "dev_push",
    source: "code",
    appliedBy: null,
    scope: { kind: "single", slug: "home" },
    startedAt: "2026-12-08T09:00:00.000Z",
  }),
  row({
    id: "sync",
    event: "db_sync",
    source: "code",
    appliedBy: null,
    scope: { kind: "global" },
    startedAt: "2026-12-05T12:00:00.000Z",
  }),
  row({
    id: "broken",
    status: "failed",
    errorMessage: 'column "title" already exists\n  at push',
    startedAt: "2026-12-08T11:59:30.000Z",
  }),
];

function draw(
  props: Partial<Parameters<typeof SchemaChangesList>[0]> = {}
): void {
  render(
    <SchemaChangesList
      rows={ROWS}
      names={NAMES}
      now={NOW}
      hasMore={false}
      loadingMore={false}
      onLoadMore={() => {}}
      {...props}
    />
  );
}

/** The list item whose headline is `title`. */
function item(title: string): HTMLElement {
  return screen.getByText(title).closest("li")!;
}

describe("SchemaChangesList", () => {
  it("draws a Builder save with what changed, who, where and when", () => {
    draw();
    const saved = item("Posts collection changed");
    expect(
      within(saved).getByText("By Sara in the Schema Builder")
    ).toBeTruthy();
    const when = within(saved).getByText("2m ago");
    // The exact moment, in the admin's time zone, behind the relative one.
    expect(when.closest("time")?.getAttribute("dateTime")).toBe(
      "2026-12-08T11:58:00.000Z"
    );
    expect(when.closest("time")?.getAttribute("title")).toContain("ADMIN-TZ");
  });

  it("draws a push from code and a db:sync naming no one", () => {
    draw();
    expect(
      within(item("Home page Single changed")).getByText("From code")
    ).toBeTruthy();
    expect(within(item("Schema changed")).getByText("By db:sync")).toBeTruthy();
  });

  it("marks a failure and says why", () => {
    draw();
    const failed = item("Couldn't change the Posts collection");
    expect(within(failed).getByText("Failed")).toBeTruthy();
    expect(
      within(failed).getByText('column "title" already exists')
    ).toBeTruthy();
  });

  it("marks a change that never ended as interrupted", () => {
    render(
      <SchemaChangesList
        rows={[row({ id: "stuck", status: "interrupted", endedAt: null })]}
        names={NAMES}
        now={NOW}
        hasMore={false}
        loadingMore={false}
        onLoadMore={() => {}}
      />
    );
    const stuck = item("Change to the Posts collection was interrupted");
    expect(within(stuck).getByText("Interrupted")).toBeTruthy();
  });

  it("never shows the journal's own terms", () => {
    draw();
    const list = screen.getByRole("list", { name: "Schema changes" });
    expect(list.textContent).not.toMatch(/Global|Schema apply|\d+ms/);
  });

  it("offers Load more while older changes remain, and asks for them", () => {
    const onLoadMore = vi.fn();
    draw({ hasMore: true, onLoadMore });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("offers no Load more once every change is shown", () => {
    draw({ hasMore: false });
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("says it is loading more while the next page comes", () => {
    draw({ hasMore: true, loadingMore: true });
    const button = screen.getByRole("button", { name: "Loading…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});
