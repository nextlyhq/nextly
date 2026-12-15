/**
 * Unpublish and Discard draft name the document they ask about by its title,
 * never by its address: an entry saved with no title has a generated address
 * (`entry-<time>-<random>`) that names nothing, so the question says "this
 * entry" instead.
 */
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";

import { DocumentActionConfirmations } from "../DocumentActionConfirmations";
import type { ActionConfirmation } from "../useDocumentActionBindings";

const confirmation = (open: boolean): ActionConfirmation => ({
  open,
  request: vi.fn(),
  confirm: vi.fn(() => Promise.resolve()),
  dismiss: vi.fn(),
});

const SLUG = "entry-1797311722158-4hehf5";

describe("the document action questions", () => {
  it("never name an untitled entry by its generated address", () => {
    render(
      <DocumentActionConfirmations
        confirmations={{
          unpublish: confirmation(true),
          discardDraft: confirmation(false),
        }}
        entry={{ id: "p1", title: "", slug: SLUG } as never}
      />
    );
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(SLUG))).toBeNull();
  });

  it("name a titled entry by its title", () => {
    render(
      <DocumentActionConfirmations
        confirmations={{
          unpublish: confirmation(true),
          discardDraft: confirmation(false),
        }}
        entry={{ id: "p1", title: "Spring launch", slug: "spring" } as never}
      />
    );
    expect(screen.getAllByText(/Spring launch/).length).toBeGreaterThan(0);
  });
});
