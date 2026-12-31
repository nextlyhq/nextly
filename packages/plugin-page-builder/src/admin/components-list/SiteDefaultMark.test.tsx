// @vitest-environment jsdom
/**
 * The Components list marks the site's default header and default footer
 * "Site default", beside each one's name, and nothing else: not another
 * header, not a site whose part is None, and nothing while the site's choice
 * can't be read.
 *
 * The mark reads the defaults every reader of components may read
 * (`/site/parts/defaults`), not Settings' own read, which asks the site
 * permission.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SiteDefaultsRead } from "../../library-lists-contract";

let defaultsRead: { data: SiteDefaultsRead | undefined } = { data: undefined };
vi.mock("./site-defaults-client", () => ({
  useSiteDefaults: () => defaultsRead,
}));
// Settings' read is never asked: a reader without the site permission
// would be refused it.
vi.mock("../settings/site-parts-client", () => ({
  useSiteParts: () => {
    throw new Error("the mark reads the site's defaults, not Settings");
  },
}));

const { SiteDefaultMark } = await import("./SiteDefaultMark");

afterEach(cleanup);

describe("the Site default mark on the Components list", () => {
  it("marks the site's default header and default footer", () => {
    defaultsRead = { data: { header: "h1", footer: "f1" } };
    render(<SiteDefaultMark row={{ id: "h1", title: "Site header" }} />);
    expect(screen.getByText("Site default")).toBeTruthy();
    cleanup();
    render(<SiteDefaultMark row={{ id: "f1", title: "Site footer" }} />);
    expect(screen.getByText("Site default")).toBeTruthy();
  });

  it("marks no other component", () => {
    defaultsRead = { data: { header: "h1", footer: "f1" } };
    render(<SiteDefaultMark row={{ id: "h2", title: "Promo header" }} />);
    expect(screen.queryByText("Site default")).toBeNull();
  });

  it("marks nothing for a part the site set to None or never chose", () => {
    defaultsRead = { data: { header: null, footer: null } };
    render(<SiteDefaultMark row={{ id: "null", title: "Header" }} />);
    expect(screen.queryByText("Site default")).toBeNull();
  });

  it("marks nothing while the site's choice can't be read", () => {
    defaultsRead = { data: undefined };
    render(<SiteDefaultMark row={{ id: "h1", title: "Site header" }} />);
    expect(screen.queryByText("Site default")).toBeNull();
  });
});
