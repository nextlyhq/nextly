/**
 * A collapsed panel must not keep its links reachable by keyboard.
 *
 * The panel is hidden with zero width, zero opacity and `pointer-events-none`.
 * None of those removes a subtree from the TAB ORDER, so while an immersive
 * editor suppressed the panel a keyboard user could tab through an invisible
 * menu and be navigated out of the editor by a link they never saw.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ChromeSuppressionProvider,
  useSuppressAdminChrome,
} from "../../ChromeSuppression";

import { SubSidebarPanel } from "../SubSidebarPanel";

vi.mock("../SubSidebarContent", () => ({
  SubSidebarContent: () => <a href="/admin/settings/api-keys">API Keys</a>,
}));

afterEach(cleanup);

/** Suppresses the panel for as long as it is mounted, as the editor does. */
function Suppressor() {
  useSuppressAdminChrome({ layers: ["subSidebar"], canExit: true });
  return null;
}

function renderPanel({
  suppress,
  isMobile = false,
  selectedMain = "settings",
  content = {},
  visibleMenuItemIds = ["dashboard", "settings", "collections", "singles"],
  contentAnswered = true,
  contentTitleHref,
}: {
  suppress: boolean;
  isMobile?: boolean;
  selectedMain?: string;
  /** What the panel's content is handed: here, only which content kinds the reader has. */
  content?: { hasCollectionsSection?: boolean; hasSinglesSection?: boolean };
  /** The rail ids the panel opens for, as the sidebar hands them (`panelSectionIds`). */
  visibleMenuItemIds?: string[];
  /** Whether the answer about the reader's content is in hand. */
  contentAnswered?: boolean;
  /** Where the Content panel's title leads, as the sidebar hands it. */
  contentTitleHref?: string;
}) {
  return render(
    <ChromeSuppressionProvider>
      {suppress ? <Suppressor /> : null}
      <SubSidebarPanel
        isMobile={isMobile}
        selectedMain={selectedMain}
        visibleMenuItemIds={visibleMenuItemIds}
        isFolderTreeVisible={false}
        standaloneLabel=""
        content={content as never}
        contentAnswered={contentAnswered}
        {...(contentTitleHref === undefined ? {} : { contentTitleHref })}
      />
    </ChromeSuppressionProvider>
  );
}

describe("SubSidebarPanel", () => {
  it("holds no focusable link while a surface has suppressed it", () => {
    renderPanel({ suppress: true });

    expect(screen.queryByRole("link", { name: "API Keys" })).toBeNull();
  });

  it("renders the links when nothing suppressed it", () => {
    // The control. Without it, a panel that never rendered its content would
    // pass the test above just as well.
    renderPanel({ suppress: false });

    expect(screen.getByRole("link", { name: "API Keys" })).toBeDefined();
  });
});

/** The panel's width utilities, which decide where the main column beside it starts. */
function widthClasses(): string[] {
  const panel = screen.getByTestId("sub-sidebar");
  return Array.from(panel.classList).filter(name => /^w-/.test(name));
}

describe("SubSidebarPanel's track on the wide layout", () => {
  it("takes width on a section with a panel and none on a page without one", () => {
    // The separating property: the main column starts where this box ends.
    // A page with a panel holds its track; the dashboard, which owns none,
    // draws no empty column beside the rail.
    renderPanel({ suppress: false, selectedMain: "settings" });
    expect(widthClasses()).toEqual(["w-64"]);
    cleanup();
    renderPanel({ suppress: false, selectedMain: "dashboard" });
    expect(widthClasses()).toEqual(["w-0"]);
  });

  it("holds no track on a content page where the reader may open nothing", () => {
    // The page saying there is no content they can open starts at the rail's
    // edge: no empty column beside it.
    // As the sidebar hands it: neither content section is the reader's, so
    // neither is among the ids the panel opens for.
    renderPanel({
      suppress: false,
      selectedMain: "collections",
      content: { hasCollectionsSection: false, hasSinglesSection: false },
      visibleMenuItemIds: ["dashboard", "settings"],
    });
    expect(widthClasses()).toEqual(["w-0"]);
    cleanup();
    // The control: with something to open, the same page holds its track.
    renderPanel({
      suppress: false,
      selectedMain: "collections",
      content: { hasCollectionsSection: true, hasSinglesSection: false },
    });
    expect(widthClasses()).toEqual(["w-64"]);
  });

  it("keeps the track while the answer about content is one kept for another language", () => {
    // That answer grants nothing, which reads as a reader with no content.
    renderPanel({
      suppress: false,
      selectedMain: "collections",
      content: { hasCollectionsSection: false, hasSinglesSection: false },
      visibleMenuItemIds: ["dashboard", "settings"],
      contentAnswered: false,
    });
    expect(widthClasses()).toEqual(["w-64"]);
  });

  it("holds nothing in the track while the selection owns no panel", () => {
    renderPanel({ suppress: false, selectedMain: "dashboard" });
    const panel = screen.getByTestId("sub-sidebar");

    // No links, and not the selection's name as a title over an empty panel.
    expect(screen.queryByRole("link")).toBeNull();
    expect(panel).not.toHaveTextContent(/dashboard/i);
    // An empty landmark is noise to assistive technology, so the held track
    // is out of the accessibility tree until it holds a panel.
    expect(panel).toHaveAttribute("aria-hidden", "true");
  });

  it("exposes the panel once the selection owns one", () => {
    // The control for the case above: the same element, holding a panel, is
    // in the accessibility tree with its links.
    renderPanel({ suppress: false, selectedMain: "settings" });

    expect(screen.getByTestId("sub-sidebar")).not.toHaveAttribute(
      "aria-hidden"
    );
    expect(screen.getByRole("link", { name: "API Keys" })).toBeDefined();
  });

  it("gives the width back while a surface has suppressed the panel", () => {
    // An immersive editor asks for the panel to go to have its width.
    renderPanel({ suppress: true, selectedMain: "settings" });

    expect(widthClasses()).toEqual(["w-0"]);
  });
});

describe("SubSidebarPanel on the narrow layout", () => {
  it("has width only while open, as the overlay it is there", () => {
    renderPanel({ suppress: false, isMobile: true, selectedMain: "dashboard" });
    expect(widthClasses()).toEqual(["w-0"]);
    cleanup();

    renderPanel({ suppress: false, isMobile: true, selectedMain: "settings" });
    expect(widthClasses()).toEqual(["w-64"]);
  });
});

describe("SubSidebarPanel's title", () => {
  it("goes to Content's own address from the Content panel, from either kind, which leads where Content lands", () => {
    renderPanel({ suppress: false, selectedMain: "collections" });
    expect(screen.getByRole("link", { name: "Content" })).toHaveAttribute(
      "href",
      "/admin/content"
    );
    cleanup();

    renderPanel({ suppress: false, selectedMain: "singles" });
    expect(screen.getByRole("link", { name: "Content" })).toHaveAttribute(
      "href",
      "/admin/content"
    );
  });

  it("goes where the sidebar says from a Single's page, which names the Single being left", () => {
    renderPanel({
      suppress: false,
      selectedMain: "singles",
      contentTitleHref: "/admin/content?leaving=homepage",
    });
    expect(screen.getByRole("link", { name: "Content" })).toHaveAttribute(
      "href",
      "/admin/content?leaving=homepage"
    );
  });

  it("only names the other panels", () => {
    // The control: the title is a link because it is Content's, not because
    // every title became one.
    renderPanel({ suppress: false, selectedMain: "settings" });
    expect(screen.getByText("settings")).not.toHaveAttribute("href");
    expect(screen.getAllByRole("link").map(link => link.textContent)).toEqual([
      "API Keys",
    ]);
  });
});
