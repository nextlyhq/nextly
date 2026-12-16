/**
 * The invite panel shows a link the new person can open.
 *
 * A site with no address set hands back the link as a path alone. The panel
 * completes it with the address the admin is open on, its own origin, never
 * one a request could name, and says which setting gives links an address.
 * A full link from the server is shown as it came, with no notice.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InviteLinkPanel } from "./invite-link-panel";

const PATH = "/admin/accept-invite?token=sample-token";
const FULL = "https://cms.example.com/admin/accept-invite?token=sample-token";
const NOTICE =
  /Set NEXT_PUBLIC_APP_URL so invite links and emails carry your site's address/;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function panel(link: string) {
  return render(
    <InviteLinkPanel
      userName="Ada"
      link={link}
      expiresAt="2027-01-01T00:00:00.000Z"
      onCreateAnother={() => {}}
      onDone={() => {}}
    />
  );
}

describe("InviteLinkPanel", () => {
  it("completes a path-only link with the admin's own origin, and says to set the address", () => {
    panel(PATH);

    expect(
      screen.getByText(`${window.location.origin}${PATH}`)
    ).toBeInTheDocument();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  it("copies the completed link, not the path", () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    panel(PATH);

    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}${PATH}`);
  });

  it("shows a full link as it came, with no address notice", () => {
    panel(FULL);

    expect(screen.getByText(FULL)).toBeInTheDocument();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});
