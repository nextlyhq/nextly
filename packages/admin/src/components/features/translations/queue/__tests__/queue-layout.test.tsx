/**
 * The queue as it is designed: one row per text, the filters with their
 * counts, the bar's language, and the places kept for what is not built yet.
 *
 * The item itself (its place line, its link to the editor, its note and a text
 * inside a group) is tested beside the rest of the item, where the reads it
 * makes are mocked.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SuggestionBlock } from "@admin/components/features/translations/page/SuggestionBlock";
import { renderWithProviders } from "@admin/__tests__/utils";

import { countShown } from "../queue-counts";
import {
  flattenQueueItems,
  type QueueDocumentFields,
  type QueueItemKey,
} from "../queue-items";
import { QUEUE_WORK_LABELS, queueWorkFrom } from "../queue-params";
import { QueueBar } from "../QueueBar";
import {
  GlossaryPlace,
  QueueContext,
  StylePlace,
  SuggestAllPlace,
  TranslatedBeforePlace,
} from "../QueueContext";
import { QueueList } from "../QueueList";

/** A document whose work the server lists text by text, one inside a group. */
const MEMO: QueueDocumentFields = {
  kind: "collection",
  collection: "pages",
  collectionLabel: "Pages",
  id: "a1",
  title: "About",
  updatedAt: "2026-12-06T10:00:00.000Z",
  // The per-field list names the group as one field; the texts inside it are
  // what the counts count, and what the list shows.
  fields: [
    { name: "title", label: "Title", state: "missing" },
    { name: "seo", label: "SEO", state: "outOfDate" },
  ],
  units: [
    { path: "title", label: "Title", state: "missing" },
    { path: "seo.description", label: "SEO › Description", state: "outOfDate" },
  ],
};

const SPANISH = { code: "es", label: "Spanish", rtl: false };
const ARABIC = { code: "ar", label: "Arabic", rtl: true };

describe("the queue's items, text by text", () => {
  it("lists each text the server names, a text inside a group among them, by its path", () => {
    const items = flattenQueueItems([MEMO]);
    expect(items.map(i => [i.field, i.fieldLabel, i.state])).toEqual([
      ["title", "Title", "missing"],
      ["seo.description", "SEO › Description", "outOfDate"],
    ]);
  });

  it("lists a document's fields where the server names no texts", () => {
    const { units: _units, ...fieldsOnly } = MEMO;
    expect(flattenQueueItems([fieldsOnly]).map(i => i.field)).toEqual([
      "title",
      "seo",
    ]);
  });
});

describe("a filter's count", () => {
  it("says a count that is exact as the number, and one that is a floor as at least that many", () => {
    expect(countShown(3, true)).toEqual({ text: "3", spoken: "3" });
    expect(countShown(500, false)).toEqual({
      text: "500+",
      spoken: "at least 500",
    });
  });
});

describe("the queue's filters", () => {
  it("offers All first, and opens on it", () => {
    expect(QUEUE_WORK_LABELS.map(l => l.label)).toEqual([
      "All",
      "Missing",
      "Out of date",
    ]);
    expect(queueWorkFrom(undefined)).toBe("all");
    // An old worklist address's state is no work the queue knows: it opens on
    // All too.
    expect(queueWorkFrom("not-translated")).toBe("all");
    expect(queueWorkFrom("outOfDate")).toBe("outOfDate");
  });
});

describe("the queue's bar", () => {
  const draw = (
    counts: Parameters<typeof QueueBar>[0]["counts"],
    onWork = vi.fn()
  ) =>
    renderWithProviders(
      <QueueBar
        languages={[SPANISH, ARABIC]}
        active="es"
        sourceLabel="English"
        work="all"
        counts={counts}
        onLanguage={() => {}}
        onWork={onWork}
      />
    );

  it("names the language being written and the one it is written from", () => {
    draw(undefined);
    expect(
      screen.getByRole("combobox", { name: "Language" })
    ).toHaveTextContent("Spanish");
    expect(screen.getByText("from English")).toBeTruthy();
  });

  it("shows each filter's count beside it, and hands the chosen filter back", async () => {
    const onWork = vi.fn();
    draw({ all: 4, missing: 3, outOfDate: 1, exact: true }, onWork);
    const filters = screen.getByRole("group", { name: "Show" });
    const all = within(filters).getByRole("button", { name: "All 4" });
    expect(all).toHaveAttribute("aria-pressed", "true");
    // Named by the words it shows, as a person who says what they see would
    // name it: no label of its own over them.
    expect(all).not.toHaveAttribute("aria-label");
    expect(
      within(filters).getByRole("button", { name: "Missing 3" })
    ).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(
      within(filters).getByRole("button", { name: "Out of date 1" })
    );
    expect(onWork).toHaveBeenCalledWith("outOfDate");
  });

  it("says a count it could not finish as a floor, never as a total", () => {
    draw({ all: 500, missing: 500, outOfDate: 0, exact: false });
    // The name holds the words on the button, "500+", and says what they
    // mean, so a person who says what they see reaches it and one who hears
    // it is told it is a floor.
    expect(
      screen.getByRole("button", { name: "Missing 500+ (at least 500)" })
    ).toBeTruthy();
    // Not finished is not nothing: a floor of none is still said as a floor.
    expect(
      screen.getByRole("button", { name: "Out of date 0+ (at least 0)" })
    ).toBeTruthy();
  });

  it("shows no number where the answer carries no counts", () => {
    draw(undefined);
    expect(screen.getByRole("button", { name: "All" })).toHaveTextContent(
      /^All$/
    );
  });
});

describe("the places kept for what is not built yet", () => {
  it("draws nothing for each, so none takes space", () => {
    for (const place of [
      <GlossaryPlace key="glossary" />,
      <StylePlace key="style" language={SPANISH} />,
      <TranslatedBeforePlace key="before" />,
      <SuggestAllPlace key="all" />,
    ]) {
      const { container, unmount } = render(place);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
    // The suggestion's place under the translation is the page's own, and
    // draws nothing while there is no suggestion.
    const { container } = render(
      <SuggestionBlock
        field={{ name: "title", type: "text" }}
        fieldLabel="Title"
        suggestion={undefined}
        language={SPANISH}
        choices={undefined}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("draws no column at all where it has nothing to show", () => {
    const { container } = render(
      <QueueContext note={undefined} language={SPANISH} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the field's note in the column, and nothing of the places beside it", () => {
    render(
      <QueueContext
        note="Shown under the name on author cards."
        language={SPANISH}
      />
    );
    const column = screen.getByRole("complementary", {
      name: "About this field",
    });
    expect(within(column).getByText("Field note")).toBeTruthy();
    expect(
      within(column).getByText("Shown under the name on author cards.")
    ).toBeTruthy();
    expect(within(column).queryByText(/glossary/i)).toBeNull();
    expect(within(column).queryByText(/style/i)).toBeNull();
    expect(within(column).queryByText(/translated before/i)).toBeNull();
  });
});

describe("the queue's list, row by row", () => {
  const drawList = (onSelect = vi.fn(), selected?: QueueItemKey) =>
    renderWithProviders(
      <QueueList
        pages={[{ documents: [MEMO], meta: { total: 1 } }]}
        selected={selected}
        removedKeys={new Set()}
        isLoading={false}
        isError={false}
        errorMessage={undefined}
        isFetchingNextPage={false}
        hasNextPage={false}
        onLoadMore={() => {}}
        onSelect={onSelect}
      />
    );

  it("draws one row per text, each naming its document, its collection and its field", async () => {
    const onSelect = vi.fn();
    drawList(onSelect);
    const list = screen.getByRole("list", { name: "Translation work" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("About");
    expect(rows[0]).toHaveTextContent("Pages · Title");
    expect(rows[1]).toHaveTextContent("Pages · SEO › Description");
    expect(within(rows[1]).getByText("Out of date")).toBeTruthy();
    await userEvent.click(
      within(rows[1]).getByRole("button", {
        name: "About, Out of date, Pages · SEO › Description",
      })
    );
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ field: "seo.description" })
    );
  });

  it("marks the text being worked on as the current row, and no other", () => {
    const [title, description] = flattenQueueItems([MEMO]);
    drawList(vi.fn(), description);
    const current = screen.getByRole("button", {
      name: "About, Out of date, Pages · SEO › Description",
    });
    const other = screen.getByRole("button", {
      name: "About, Missing, Pages · Title",
    });
    // Said to assistive tech as the current row: a row picks the text to
    // work on, it is not a toggle, so it carries no pressed state.
    expect(current).toHaveAttribute("aria-current", "true");
    expect(other).not.toHaveAttribute("aria-current");
    expect(current).not.toHaveAttribute("aria-pressed");
    expect(other).not.toHaveAttribute("aria-pressed");
    // Drawn in the admin's selected look, not the hover fill every row has:
    // the accent surface at rest (the class itself, not its hover variant),
    // with a line at its left edge.
    expect(current).toHaveClass("bg-accent");
    expect(current).toHaveClass("shadow-[inset_2px_0_0_var(--nx-foreground)]");
    expect(other).not.toHaveClass("bg-accent");
    expect(title.field).toBe("title");
  });

  it("says under the list that only documents the reader may read are listed", () => {
    drawList();
    expect(
      screen.getByText("Only documents you may read are listed.")
    ).toBeTruthy();
  });
});
