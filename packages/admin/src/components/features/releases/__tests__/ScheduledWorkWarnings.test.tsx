/**
 * The scheduled-work warnings on a scheduled document and on Releases, for
 * each kind of reader, through the real read with only the network answered.
 *
 * The property that separates a correct warning from a plausible broken one
 * is WHO is told WHAT: someone who can fix it sees when the queue last ran,
 * Run now and the setup guide; a release reader and a reader of only the
 * document see the same words with "Ask an administrator to fix it." and
 * none of those; and the question asked of the server is the one the reader
 * may ask, so a reader of only the document names it and nobody else does.
 * A warning that showed for an unscheduled document, or stayed after a read
 * said "none", would pass a test that only looked for the words.
 *
 * @module components/features/releases/__tests__/ScheduledWorkWarnings.test
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  createTestQueryClient,
  render,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";

import {
  ScheduledWorkDocumentStrip,
  ScheduledWorkReleasesStrip,
  ScheduledWorkScheduleNote,
} from "../ScheduledWorkWarnings";

const { fetcher, grants } = vi.hoisted(() => ({
  fetcher: vi.fn(),
  grants: { held: new Set<string>() },
}));

vi.mock("@admin/lib/api/fetcher", () => ({
  fetcher: (path: string, init?: RequestInit, isProtected?: boolean) =>
    fetcher(path, init, isProtected),
}));
vi.mock("@admin/hooks/useCan", () => ({
  useCan: (slug: string) => grants.held.has(slug),
}));
// The capabilities as the product derives them from the same grants, so a
// role holding only `create-content-releases` reads releases as it does.
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => {
  const real =
    await importOriginal<
      typeof import("@admin/hooks/useCurrentUserPermissions")
    >();
  return {
    ...real,
    useCurrentUserPermissions: () => ({
      capabilities: real.buildCapabilities([...grants.held], false, undefined),
    }),
  };
});

const NOW = new Date("2026-12-07T11:40:00.000Z");
const DOC = {
  scopeKind: "collection" as const,
  scopeSlug: "menu-items",
  entryId: "e1",
};

const FIXER = ["manage-background-jobs", "read-content-releases"];
const RELEASE_READER = ["read-content-releases"];

function answering(answer: () => unknown): void {
  fetcher.mockImplementation(async (path: string) => {
    if (path.startsWith("/scheduled-work")) return answer();
    throw new Error(`unexpected request ${path}`);
  });
}

/** The read's paths, in the order they were asked. */
const asked = () =>
  fetcher.mock.calls
    .map(([path]) => String(path))
    .filter(path => path.startsWith("/scheduled-work"));

/** Lets the reads that were started answer and draw. */
async function settle(): Promise<void> {
  await act(async () => {});
  await act(async () => {});
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fetcher.mockReset();
  grants.held = new Set();
});
afterEach(() => vi.useRealTimers());

const strip = () => screen.queryByTestId("scheduled-work-document-strip");

describe("on a scheduled document", () => {
  it("tells someone who can fix it when the queue last ran, with Run now and the setup guide", async () => {
    grants.held = new Set(FIXER);
    answering(() => ({
      access: "manage",
      level: "late",
      lastPassStartedAt: "2026-12-07T10:58:00.000Z",
      missedReleases: 0,
    }));
    render(<ScheduledWorkDocumentStrip document={DOC} scheduledHere />);

    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()).toHaveAttribute("role", "status");
    expect(strip()).toHaveTextContent(
      "Scheduled publishing isn’t running; this won’t go out on time."
    );
    expect(strip()).toHaveTextContent("Last ran 42 minutes ago.");
    expect(strip()).not.toHaveTextContent("Ask an administrator");
    const own = within(strip() as HTMLElement);
    expect(own.getByRole("button", { name: "Run now" })).toBeInTheDocument();
    expect(own.getByRole("link", { name: /^Setup guide/ })).toBeInTheDocument();
    // Nothing else to press: it can't be closed while it lasts.
    expect(own.getAllByRole("button")).toHaveLength(1);
    // Asked about the site, never naming the document.
    expect(asked()).toEqual(["/scheduled-work"]);
  });

  it("asks a release reader to tell an administrator, with nothing operational", async () => {
    grants.held = new Set(RELEASE_READER);
    answering(() => ({ access: "releases", level: "not-running" }));
    render(<ScheduledWorkDocumentStrip document={DOC} scheduledHere />);

    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()).toHaveTextContent(
      "Scheduled publishing isn’t running; this won’t go out on time.Ask an administrator to fix it."
    );
    expect(strip()).not.toHaveTextContent("Last ran");
    expect(within(strip() as HTMLElement).queryByRole("button")).toBeNull();
    expect(within(strip() as HTMLElement).queryByRole("link")).toBeNull();
  });

  it("gives a reader of only the document that document's warning, asking about it by name", async () => {
    answering(() => ({ access: "document", document: DOC, delayed: true }));
    render(<ScheduledWorkDocumentStrip document={DOC} scheduledHere={false} />);

    await waitFor(() => expect(strip()).not.toBeNull());
    expect(asked()).toEqual([
      "/scheduled-work?scopeKind=collection&scopeSlug=menu-items&entryId=e1",
    ]);
    expect(strip()).toHaveTextContent(
      "Scheduled publishing isn’t running; this won’t go out on time.Ask an administrator to fix it."
    );
    expect(strip()).not.toHaveTextContent("Last ran");
    expect(within(strip() as HTMLElement).queryByRole("button")).toBeNull();
    expect(within(strip() as HTMLElement).queryByRole("link")).toBeNull();
  });

  it("says nothing to that reader when the document is not held up", async () => {
    answering(() => ({ access: "document", document: DOC, delayed: false }));
    render(<ScheduledWorkDocumentStrip document={DOC} scheduledHere={false} />);
    await waitFor(() => expect(asked()).toHaveLength(1));
    await settle();
    expect(strip()).toBeNull();
  });

  it("neither asks nor warns on a document no scheduled release holds, for a reader who may ask about the site", async () => {
    grants.held = new Set(FIXER);
    answering(() => ({
      access: "manage",
      level: "late",
      lastPassStartedAt: null,
      missedReleases: 0,
    }));
    render(<ScheduledWorkDocumentStrip document={DOC} scheduledHere={false} />);
    await settle();
    expect(asked()).toEqual([]);
    expect(strip()).toBeNull();
  });

  it("goes away by itself when a later read finds scheduled work running", async () => {
    grants.held = new Set(RELEASE_READER);
    let level = "late";
    answering(() => ({ access: "releases", level }));
    const queryClient = createTestQueryClient();
    render(<ScheduledWorkDocumentStrip document={DOC} scheduledHere />, {
      queryClient,
    });
    await waitFor(() => expect(strip()).not.toBeNull());

    level = "none";
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ["scheduled-work"] })
    );
    await waitFor(() => expect(strip()).toBeNull());
  });
});

describe("on Releases", () => {
  const releasesStrip = () =>
    screen.queryByRole("status", {
      name: "Scheduled publishing isn’t running; releases won’t go out on time",
    });

  it("tells someone who can fix it what was missed and when the queue last ran, with Run now", async () => {
    grants.held = new Set(FIXER);
    answering(() => ({
      access: "manage",
      level: "not-running",
      lastPassStartedAt: "2026-12-07T08:40:00.000Z",
      missedReleases: 1,
    }));
    render(<ScheduledWorkReleasesStrip />);

    await waitFor(() => expect(releasesStrip()).not.toBeNull());
    expect(releasesStrip()).toHaveTextContent(
      /1 scheduled release hasn’t gone out\. Last ran 3 hours ago, at \d\d:\d\d( [AP]M)?\./
    );
    const own = within(releasesStrip() as HTMLElement);
    expect(own.getByRole("button", { name: "Run now" })).toBeInTheDocument();
    expect(own.getByRole("link", { name: /^Setup guide/ })).toBeInTheDocument();
  });

  it("asks an editor to tell an administrator, with nothing operational", async () => {
    grants.held = new Set(RELEASE_READER);
    answering(() => ({ access: "releases", level: "not-running" }));
    render(<ScheduledWorkReleasesStrip />);

    await waitFor(() => expect(releasesStrip()).not.toBeNull());
    expect(releasesStrip()).toHaveTextContent(
      "Ask an administrator to fix it."
    );
    expect(releasesStrip()).not.toHaveTextContent("Last ran");
    expect(
      within(releasesStrip() as HTMLElement).queryByRole("button")
    ).toBeNull();
  });

  it("shows nothing while the read reports nothing, as it does under next dev", async () => {
    grants.held = new Set(FIXER);
    answering(() => ({
      access: "manage",
      level: "none",
      lastPassStartedAt: null,
      missedReleases: 0,
    }));
    render(<ScheduledWorkReleasesStrip />);
    await waitFor(() => expect(asked()).toHaveLength(1));
    await settle();
    expect(screen.queryByTestId("scheduled-work-releases-strip")).toBeNull();
  });

  it("asks nothing of someone who may read neither releases nor jobs", async () => {
    render(<ScheduledWorkReleasesStrip />);
    await settle();
    expect(asked()).toEqual([]);
    expect(screen.queryByTestId("scheduled-work-releases-strip")).toBeNull();
  });
});

describe("on a release's own page", () => {
  const releaseStrip = () =>
    screen.queryByTestId("scheduled-work-release-strip");

  it("tells someone who can fix it when the queue last ran, with Run now, and no site-wide count", async () => {
    grants.held = new Set(FIXER);
    answering(() => ({
      access: "manage",
      level: "not-running",
      lastPassStartedAt: null,
      missedReleases: 2,
    }));
    render(<ScheduledWorkReleasesStrip release={{ state: "scheduled" }} />);

    await waitFor(() => expect(releaseStrip()).not.toBeNull());
    expect(
      screen.getByRole("status", {
        name: "Scheduled publishing isn’t running; this release won’t go out on time",
      })
    ).toBe(releaseStrip());
    expect(releaseStrip()).toHaveTextContent("Never ran.");
    expect(releaseStrip()).not.toHaveTextContent("haven’t gone out");
    expect(
      within(releaseStrip() as HTMLElement).getByRole("button", {
        name: "Run now",
      })
    ).toBeInTheDocument();
  });

  it("asks an editor to tell an administrator", async () => {
    grants.held = new Set(RELEASE_READER);
    answering(() => ({ access: "releases", level: "late" }));
    render(<ScheduledWorkReleasesStrip release={{ state: "scheduled" }} />);
    await waitFor(() => expect(releaseStrip()).not.toBeNull());
    expect(releaseStrip()).toHaveTextContent("Ask an administrator to fix it.");
    expect(
      within(releaseStrip() as HTMLElement).queryByRole("button")
    ).toBeNull();
  });

  it("neither asks nor warns on a release that stopped, or one not scheduled", async () => {
    grants.held = new Set(FIXER);
    answering(() => ({
      access: "manage",
      level: "late",
      lastPassStartedAt: null,
      missedReleases: 0,
    }));
    const { unmount } = render(
      <ScheduledWorkReleasesStrip release={{ state: "blocked" }} />
    );
    await settle();
    unmount();
    render(<ScheduledWorkReleasesStrip release={{ state: "draft" }} />);
    await settle();
    expect(asked()).toEqual([]);
    expect(releaseStrip()).toBeNull();
  });
});

describe("a role that may create releases but holds no read grant", () => {
  it("reads releases, as the server lets it, so Releases, a release's page and both schedule dialogs warn it", async () => {
    // Creating or publishing a release implies reading releases, on the
    // server and in the admin's capabilities; the read grant itself is absent.
    grants.held = new Set(["create-content-releases"]);
    answering(() => ({ access: "releases", level: "late" }));
    render(
      <>
        <ScheduledWorkReleasesStrip />
        <ScheduledWorkReleasesStrip release={{ state: "scheduled" }} />
        {/* The one line both schedule dialogs draw. */}
        <ScheduledWorkScheduleNote />
      </>
    );

    await waitFor(() =>
      expect(
        screen.queryByTestId("scheduled-work-releases-strip")
      ).not.toBeNull()
    );
    for (const id of [
      "scheduled-work-releases-strip",
      "scheduled-work-release-strip",
      "scheduled-work-schedule-note",
    ]) {
      expect(screen.getByTestId(id)).toHaveTextContent(
        "Ask an administrator to fix it."
      );
    }
    // Asked about the whole site, as a release reader asks.
    expect(new Set(asked())).toEqual(new Set(["/scheduled-work"]));
  });
});
