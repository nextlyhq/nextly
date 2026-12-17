/**
 * The document's share popover for a view inside its editor: offered, and
 * opened from the view's own control, exactly where the editor hands it the
 * document a link names; the anchor alone, and nothing offered, elsewhere.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@admin/__tests__/utils";

const api = vi.hoisted(() => ({
  mint: vi.fn(),
  list: vi.fn(),
  revoke: vi.fn(),
  revokeDocument: vi.fn(),
}));
vi.mock("@admin/services/previewLinkApi", () => ({ previewLinkApi: api }));

import { EntryFormContextProvider } from "../../EntryForm/EntryFormContext";
import {
  DocumentSharePreview,
  useCanSharePreview,
} from "../DocumentSharePreview";

const DOCUMENT = { collection: "pages", entryId: "p1" };

let canShare: boolean | undefined;
function Probe(): null {
  canShare = useCanSharePreview();
  return null;
}

function drawn(share: typeof DOCUMENT | undefined, open = true) {
  return render(
    <EntryFormContextProvider
      collectionSlug="pages"
      entryId="p1"
      {...(share === undefined ? {} : { share })}
    >
      <Probe />
      <DocumentSharePreview open={open} onOpenChange={vi.fn()}>
        <button type="button">Preview options</button>
      </DocumentSharePreview>
    </EntryFormContextProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  canShare = undefined;
  api.list.mockResolvedValue({ items: [], total: 0 });
});

describe("DocumentSharePreview", () => {
  it("opens the share popover for the editor's document, listing its links", async () => {
    drawn(DOCUMENT);
    expect(canShare).toBe(true);
    expect(
      await screen.findByRole("dialog", { name: "Share a preview" })
    ).toBeTruthy();
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    expect(api.list.mock.calls[0]?.[0]).toEqual(DOCUMENT);
  });

  it("draws the anchor alone, and offers nothing, where nothing may be shared", () => {
    drawn(undefined);
    expect(canShare).toBe(false);
    expect(
      screen.getByRole("button", { name: "Preview options" })
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
