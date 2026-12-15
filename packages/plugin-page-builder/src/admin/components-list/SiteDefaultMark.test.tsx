// @vitest-environment jsdom
/**
 * The Components list marks the site's default header and default footer
 * "Site default", beside each one's name, and nothing else: not another
 * header, not a site whose part is None, and nothing while the site's choice
 * can't be read.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SitePartsRead } from "../../library-contract";

let partsRead: { data: SitePartsRead | undefined } = { data: undefined };
vi.mock("../settings/site-parts-client", () => ({
  useSiteParts: () => partsRead,
}));

const { SiteDefaultMark } = await import("./SiteDefaultMark");

function site(
  header: SitePartsRead["header"],
  footer: SitePartsRead["footer"]
): { data: SitePartsRead } {
  return { data: { header, footer, options: { header: [], footer: [] } } };
}

afterEach(cleanup);

describe("the Site default mark on the Components list", () => {
  it("marks the site's default header and default footer", () => {
    partsRead = site(
      { kind: "component", id: "h1" },
      { kind: "component", id: "f1" }
    );
    render(<SiteDefaultMark row={{ id: "h1", title: "Site header" }} />);
    expect(screen.getByText("Site default")).toBeTruthy();
    cleanup();
    render(<SiteDefaultMark row={{ id: "f1", title: "Site footer" }} />);
    expect(screen.getByText("Site default")).toBeTruthy();
  });

  it("marks no other component", () => {
    partsRead = site(
      { kind: "component", id: "h1" },
      { kind: "component", id: "f1" }
    );
    render(<SiteDefaultMark row={{ id: "h2", title: "Promo header" }} />);
    expect(screen.queryByText("Site default")).toBeNull();
  });

  it("marks nothing for a part the site set to None or never chose", () => {
    partsRead = site({ kind: "none" }, null);
    render(<SiteDefaultMark row={{ id: "none", title: "Header" }} />);
    expect(screen.queryByText("Site default")).toBeNull();
  });

  it("marks nothing while the site's choice can't be read", () => {
    partsRead = { data: undefined };
    render(<SiteDefaultMark row={{ id: "h1", title: "Site header" }} />);
    expect(screen.queryByText("Site default")).toBeNull();
  });
});
