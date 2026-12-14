/**
 * The document panel draws its sections together, once its plugins'
 * sections and who made and changed the document are known.
 *
 * A plugin's section draws nothing until its own read answers, and Details
 * names who changed the document beside the date once its read answers. Drawn
 * before either, the panel moves: the plugin's section lands above the
 * sections under it, and the date is pushed aside by the name. So the panel
 * holds an outline while either is out, for as long as the editor waits on a
 * colleague's claim at most.
 */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

const { readMock } = vi.hoisted(() => ({ readMock: vi.fn() }));

vi.mock("../entry-details-read", () => ({
  useEntryDetailsRead: (...args: unknown[]) => readMock(...args),
}));

vi.mock("../panels", () => ({
  DocumentPanel: () => <div data-testid="document-panel-sections" />,
}));

import { EDITOR_CLAIM_HOLD_MS } from "@admin/components/shared/loading-frame/delayed-reveal";

import { EntryFormSidebar } from "../EntryFormSidebar";

const detailsOf = {
  collectionSlug: "posts",
  entryId: "e1",
  locale: undefined,
};

const drawn = () => screen.queryByTestId("document-panel-sections");
const held = () => screen.queryByTestId("document-panel-held");

beforeEach(() => {
  vi.useFakeTimers();
  readMock.mockReturnValue({ details: undefined, settled: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the document panel's sections", () => {
  it("are drawn at once when nothing is out", () => {
    render(<EntryFormSidebar mode="edit" detailsOf={detailsOf} />);
    expect(drawn()).not.toBeNull();
    expect(held()).toBeNull();
  });

  it("are held while a plugin section's read is out", () => {
    render(<EntryFormSidebar mode="edit" detailsOf={detailsOf} partsReading />);
    expect(drawn()).toBeNull();
    expect(held()).not.toBeNull();
  });

  it("are held while who made and changed the document is not known", () => {
    readMock.mockReturnValue({ details: undefined, settled: false });
    render(<EntryFormSidebar mode="edit" detailsOf={detailsOf} />);
    expect(drawn()).toBeNull();
    expect(held()).not.toBeNull();
  });

  it("are drawn together once both have answered", () => {
    readMock.mockReturnValue({ details: undefined, settled: false });
    const { rerender } = render(
      <EntryFormSidebar mode="edit" detailsOf={detailsOf} partsReading />
    );
    expect(drawn()).toBeNull();
    readMock.mockReturnValue({ details: undefined, settled: true });
    rerender(
      <EntryFormSidebar
        mode="edit"
        detailsOf={detailsOf}
        partsReading={false}
      />
    );
    expect(drawn()).not.toBeNull();
    expect(held()).toBeNull();
  });

  /**
   * The control on the hold's length: a read that never answers holds the
   * panel no longer than the editor waits on a claim, and once drawn the
   * panel is never taken back.
   */
  it("are drawn once the hold's limit has passed, whatever is still out", () => {
    render(<EntryFormSidebar mode="edit" detailsOf={detailsOf} partsReading />);
    expect(drawn()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(EDITOR_CLAIM_HOLD_MS - 1);
    });
    expect(drawn()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(drawn()).not.toBeNull();
  });

  it("draws nothing, and holds nothing, when the panel is hidden", () => {
    render(
      <EntryFormSidebar mode="edit" detailsOf={detailsOf} partsReading hidden />
    );
    expect(drawn()).toBeNull();
    expect(held()).toBeNull();
    expect(readMock).toHaveBeenCalledWith(undefined);
  });
});
