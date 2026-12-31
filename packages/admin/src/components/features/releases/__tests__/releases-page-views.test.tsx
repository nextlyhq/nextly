/**
 * The Releases page's three views of one set of releases.
 *
 * "Hide single documents" is turned on in the List's toolbar, and it holds
 * for the Calendar and the Board as well: the page keeps the switch, so it
 * outlives the List being swapped for another view and back. The views
 * stand in as small fakes here, each saying what it was handed; what each
 * view does with the filter is tested beside it.
 *
 * The time zone is the same: one choice, kept by the page and handed to each
 * view, so a zone chosen above the List is the zone the Calendar and the
 * Board are read in. The fakes draw the real zone control with what they
 * were handed, so the zone named on screen is the one the view would use.
 *
 * @module components/features/releases/__tests__/releases-page-views.test
 */
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { render, screen } from "@admin/__tests__/utils";
import type { ReleaseKind } from "@admin/types/releases";

import type { ReleaseZoneChoice } from "../release-calendar-zones";

vi.mock(
  "@admin/components/features/releases/release-timezone",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("@admin/components/features/releases/release-timezone")
    >()),
    readerZone: () => "Asia/Karachi",
  })
);

vi.mock("@admin/components/features/releases/ReleaseList", async () => {
  const { ReleaseCalendarZoneControl } = await import(
    "@admin/components/features/releases/ReleaseCalendarZoneControl"
  );
  return {
    ReleaseBodyOutline: () => null,
    ReleaseList: ({
      hideSingles,
      onHideSinglesChange,
      zoneChoice,
    }: {
      hideSingles: boolean;
      onHideSinglesChange: (next: boolean) => void;
      zoneChoice: ReleaseZoneChoice;
    }) => (
      <>
        <ReleaseCalendarZoneControl
          zone={zoneChoice.zone}
          readerZone={zoneChoice.reader}
          scheduledZones={["Europe/Berlin"]}
          at={new Date("2026-11-30T12:00:00.000Z")}
          onChange={zoneChoice.onChange}
        />
        <label>
          <input
            type="checkbox"
            checked={hideSingles}
            onChange={event => onHideSinglesChange(event.target.checked)}
          />
          Hide single documents
        </label>
      </>
    ),
  };
});
vi.mock("@admin/components/features/releases/ReleaseBoard", async () => {
  const { ReleaseCalendarZoneControl } = await import(
    "@admin/components/features/releases/ReleaseCalendarZoneControl"
  );
  return {
    ReleaseBoard: ({
      kind,
      zoneChoice,
    }: {
      kind?: ReleaseKind;
      zoneChoice: ReleaseZoneChoice;
    }) => (
      <>
        <ReleaseCalendarZoneControl
          zone={zoneChoice.zone}
          readerZone={zoneChoice.reader}
          scheduledZones={[]}
          at={new Date("2026-11-30T12:00:00.000Z")}
          onChange={zoneChoice.onChange}
        />
        <p>Board of {kind ?? "every"} kind</p>
      </>
    ),
  };
});
vi.mock("@admin/components/features/releases/ReleaseCalendar", async () => {
  const { ReleaseCalendarZoneControl } = await import(
    "@admin/components/features/releases/ReleaseCalendarZoneControl"
  );
  return {
    ReleaseCalendar: ({
      kind,
      zoneChoice,
    }: {
      kind?: ReleaseKind;
      zoneChoice: ReleaseZoneChoice;
    }) => (
      <>
        <ReleaseCalendarZoneControl
          zone={zoneChoice.zone}
          readerZone={zoneChoice.reader}
          scheduledZones={[]}
          at={new Date("2026-11-30T12:00:00.000Z")}
          onChange={zoneChoice.onChange}
        />
        <p>Calendar of {kind ?? "every"} kind</p>
      </>
    ),
  };
});
vi.mock("@admin/components/features/releases/ReleaseAttentionStrip", () => ({
  ReleaseAttentionStrip: () => null,
  useAttentionStripKnown: () => true,
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => false }));

import ReleasesPage from "@admin/pages/dashboard/releases";

const view = (name: "List" | "Calendar" | "Board") =>
  userEvent.click(
    screen.getByRole("button", { name: new RegExp(`^${name}$`, "i") })
  );

/** The zone control's trigger, by the zone it names. */
const zoneTrigger = () => screen.getByRole("button", { name: /^Times in/ });

describe("the Releases page's views", () => {
  it("carries 'Hide single documents' from the List to the Calendar and the Board, and back", async () => {
    render(<ReleasesPage />);

    await view("Board");
    expect(screen.getByText("Board of every kind")).toBeInTheDocument();

    await view("List");
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Hide single documents" })
    );
    await view("Calendar");
    expect(screen.getByText("Calendar of release kind")).toBeInTheDocument();
    await view("Board");
    expect(screen.getByText("Board of release kind")).toBeInTheDocument();

    // Back on the List, the switch is still on, so turning it off is where
    // it was turned on.
    await view("List");
    const toggle = screen.getByRole("checkbox", {
      name: "Hide single documents",
    });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await view("Board");
    expect(screen.getByText("Board of every kind")).toBeInTheDocument();
  });

  it("starts every view in the reader's own zone, and keeps a zone chosen on the List through the Calendar and the Board", async () => {
    render(<ReleasesPage />);
    expect(zoneTrigger()).toHaveAccessibleName(
      /^Times in Asia\/Karachi \(your time zone\)/
    );

    await userEvent.click(zoneTrigger());
    await userEvent.type(
      await screen.findByPlaceholderText("Search time zones"),
      "Berlin"
    );
    await userEvent.click(
      await screen.findByRole("option", { name: /Europe\/Berlin/ })
    );
    expect(zoneTrigger()).toHaveAccessibleName(/^Times in Europe\/Berlin/);

    await view("Calendar");
    expect(screen.getByText("Calendar of every kind")).toBeInTheDocument();
    expect(zoneTrigger()).toHaveAccessibleName(/^Times in Europe\/Berlin/);
    expect(zoneTrigger()).not.toHaveAccessibleName(/your time zone/);

    await view("Board");
    expect(screen.getByText("Board of every kind")).toBeInTheDocument();
    expect(zoneTrigger()).toHaveAccessibleName(/^Times in Europe\/Berlin/);

    await view("List");
    expect(zoneTrigger()).toHaveAccessibleName(/^Times in Europe\/Berlin/);
  });
});
