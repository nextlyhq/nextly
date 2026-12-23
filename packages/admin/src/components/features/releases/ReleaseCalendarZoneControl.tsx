"use client";

/**
 * The Releases time-zone control: the zone the List, the Calendar and the
 * Board read their times in. On the calendar it also decides the day a
 * release is on, which day is today, and the "+N more" counts.
 *
 * Compact, and named on screen rather than only applied: two colleagues
 * comparing the page need to see they are reading the same grid. A searchable
 * list rather than a native select of four hundred zones, grouped so the
 * zones that matter are at the top: the reader's own, then the ones the
 * releases on screen were scheduled in.
 *
 * @module components/features/releases/ReleaseCalendarZoneControl
 */
import type { JSX } from "react";
import { useMemo, useState } from "react";

import { ChevronDown, Globe } from "@admin/components/icons";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@admin/components/ui";

import {
  calendarZoneGroups,
  supportedZones,
  zoneDisplayName,
  zoneOffsetLabel,
} from "./release-calendar-zones";
import { ReleaseZoneList } from "./ReleaseZoneList";

export function ReleaseCalendarZoneControl({
  zone,
  readerZone,
  scheduledZones,
  at,
  onChange,
}: {
  /** The zone the view's times are read in. */
  zone: string;
  /** The reader's own zone, offered first. */
  readerZone: string;
  /** The zones the releases on screen were scheduled in. */
  scheduledZones: readonly string[];
  /** The instant offsets are read at: a day of the month shown. */
  at: Date;
  onChange: (zone: string) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const groups = useMemo(
    () =>
      calendarZoneGroups({
        reader: readerZone,
        current: zone,
        scheduled: scheduledZones,
        supported: supportedZones(),
      }),
    [readerZone, zone, scheduledZones]
  );
  const offset = zoneOffsetLabel(zone, at);
  const isReaderZone = zone === readerZone;
  // The trigger's name is its visible text, so a speech user can say what
  // they see. Whether it is their own zone is added for a screen reader
  // only: on the calendar a sighted reader has the grid's note saying so,
  // and in every view the zone's name is on the trigger.

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="max-w-full gap-2 font-normal"
        >
          <Globe
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          {/* The spaces between the parts are text of their own: a name
            worked out from inline parts joins them as written, and "Times
            inAsia/Karachi" or "zoneGMT+5" is what a screen reader or a speech
            user would otherwise get. The "your time zone" note is drawn off
            screen, and a browser reads such a part with a space either side,
            so it is worded to read the same with one: in brackets, after a
            space of its own, as the calendar's note says it. */}
          <span className="truncate">
            <span className="text-muted-foreground">Times in</span>{" "}
            <span className="font-medium text-foreground">
              {zoneDisplayName(zone)}
            </span>
            {isReaderZone ? (
              <>
                {" "}
                <span className="sr-only">(your time zone)</span>
              </>
            ) : null}
          </span>{" "}
          {offset ? (
            <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
              {offset}
            </span>
          ) : null}
          <ChevronDown
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[22rem] max-w-[calc(100vw-2rem)] p-0"
      >
        {/* Drawn only while open: one formatter per zone is a few hundred
          of them, which the closed control has no reason to pay for. */}
        <ReleaseZoneList
          groups={groups}
          zone={zone}
          at={at}
          onSelect={choice => {
            onChange(choice);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
