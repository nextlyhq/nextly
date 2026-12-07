"use client";

/**
 * The one way both schedule dialogs ask for a moment: a date, a time, the
 * zone they are read in, and two quick choices, "Tomorrow 09:00" and
 * "Monday 09:00".
 *
 * The date and time are wall-clock values on the zone's clock, held apart
 * because an editor thinks "Friday, 9am, Berlin" as three answers. They are
 * handed up joined, as `YYYY-MM-DDTHH:mm`, only once both are filled; until
 * then the moment is empty, never half a time. A quick choice fills both,
 * and both stay editable.
 *
 * The zone is chosen from a searchable list with its offset, never typed,
 * so the only zones on offer are ones a schedule can be kept in.
 *
 * @module components/features/releases/ScheduleMomentField
 */
import type { JSX } from "react";
import { useId, useState } from "react";

import { Button, Input, Label } from "@admin/components/ui";

import { wallTimeIn } from "./release-timezone";
import { ReleaseZonePicker } from "./ReleaseZonePicker";
import {
  SCHEDULE_QUICK_CHOICES,
  quickChoiceWall,
} from "./schedule-quick-choices";

/** A wall time's date and time parts, empty where it has none. */
function wallParts(wall: string): { date: string; time: string } {
  const [date = "", time = ""] = wall.split("T");
  return { date, time: time.slice(0, 5) };
}

export interface ScheduleMomentFieldProps {
  /** The chosen moment as `YYYY-MM-DDTHH:mm`, or "" while either part is empty. */
  wall: string;
  onWallChange: (wall: string) => void;
  /** The zone the date and time are read in. */
  zone: string;
  onZoneChange: (zone: string) => void;
  /** The reader's own zone, offered first in the list. */
  readerZone: string;
  /** The instant the moment resolves to, for the zones' offsets. */
  instant: string | null;
  /** The time now, for the zones' offsets and the earliest date offered. */
  now: number;
  /**
   * Whether days already gone are greyed out in the date picker. Only where
   * a past time is refused: a browser will not submit a form whose date is
   * before its `min`.
   */
  futureOnly?: boolean;
  /** What is wrong with the moment, in words, or `null`. */
  problem: string | null;
  /** Whether the date takes focus when the dialog opens. */
  autoFocus?: boolean;
}

export function ScheduleMomentField({
  wall,
  onWallChange,
  zone,
  onZoneChange,
  readerZone,
  instant,
  now,
  problem,
  futureOnly,
  autoFocus,
}: ScheduleMomentFieldProps): JSX.Element {
  const ids = useId();
  const problemId = `${ids}-problem`;
  const zoneHelpId = `${ids}-zone-help`;
  // The parts as typed, kept here because a half-filled moment is handed up
  // as empty. Taken afresh from `wall` when it changes from outside, as when
  // a dialog opens again on its first answer.
  const [parts, setParts] = useState(() => wallParts(wall));
  const [shown, setShown] = useState(wall);
  if (wall !== shown) {
    setShown(wall);
    setParts(wallParts(wall));
  }
  const change = (next: { date: string; time: string }) => {
    setParts(next);
    const joined = next.date && next.time ? `${next.date}T${next.time}` : "";
    setShown(joined);
    onWallChange(joined);
  };
  const invalid = problem !== null || undefined;
  return (
    <div className="flex flex-col gap-4">
      <div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-3">
            <div className="flex min-w-[10rem] flex-1 flex-col gap-2">
              <Label htmlFor={`${ids}-date`}>Date</Label>
              <Input
                id={`${ids}-date`}
                type="date"
                value={parts.date}
                // The browser's own picker greys out the days already gone on
                // the zone's calendar.
                min={
                  futureOnly
                    ? wallTimeIn(new Date(now), zone).slice(0, 10)
                    : undefined
                }
                autoFocus={autoFocus}
                onChange={event =>
                  change({ ...parts, date: event.target.value })
                }
                aria-invalid={invalid}
                aria-describedby={problemId}
              />
            </div>
            <div className="flex min-w-[8rem] flex-1 flex-col gap-2">
              <Label htmlFor={`${ids}-time`}>Time</Label>
              <Input
                id={`${ids}-time`}
                type="time"
                value={parts.time}
                onChange={event =>
                  change({ ...parts, time: event.target.value })
                }
                aria-invalid={invalid}
                aria-describedby={problemId}
              />
            </div>
          </div>
          <div
            role="group"
            aria-label="Quick choices"
            className="flex flex-wrap gap-2"
          >
            {SCHEDULE_QUICK_CHOICES.map(({ choice, label }) => (
              <Button
                key={choice}
                type="button"
                variant="outline"
                size="sm"
                // The day is read at the click, not at the last draw: a
                // choice made just past midnight means the new day's
                // tomorrow and Monday.
                onClick={() =>
                  change(wallParts(quickChoiceWall(choice, Date.now(), zone)))
                }
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        {/* Mounted, and not hidden, before it has anything to say, so the
            first problem is announced: a region that appears with its text
            is not reliably read. Empty, it takes no room. */}
        <p
          id={problemId}
          role="status"
          className="mt-2 text-sm text-destructive empty:mt-0"
        >
          {problem ?? ""}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label id={`${ids}-zone-label`} htmlFor={`${ids}-zone`}>
          Time zone
        </Label>
        <ReleaseZonePicker
          id={`${ids}-zone`}
          labelId={`${ids}-zone-label`}
          zone={zone}
          readerZone={readerZone}
          at={instant === null ? new Date(now) : new Date(instant)}
          onChange={onZoneChange}
          describedBy={zoneHelpId}
        />
        <p id={zoneHelpId} className="text-sm text-muted-foreground">
          {
            "The date and time above are read in this zone and kept in it, so a clock change doesn't move them."
          }
        </p>
      </div>
    </div>
  );
}
