"use client";

/**
 * One connection in the list: its name, whose it is and since when, what it
 * may do, when it was last used, and Revoke for whoever may end it. What
 * works through it stands indented under it.
 *
 * @module components/features/connected/ConnectionRow
 */
import { Button } from "@nextlyhq/ui";
import type { JSX } from "react";

import { useAdminDateFormatter } from "@admin/hooks/useAdminDateFormatter";
import { useContentNames } from "@admin/hooks/useContentNames";
import { calendarDayBefore, displayCalendarDay } from "@admin/lib/dates/format";
import type { Connection } from "@admin/services/connectedApi";

import { madeLine, mayOf, nameOf } from "./connected-words";
import * as CONNECTED_WORDS from "./connected-words";

/** "Used today, 11:20", "Used yesterday" or "Used 24 Dec 2026". */
function useUsedLine(): (iso: string) => string {
  const { formatDate } = useAdminDateFormatter();
  return iso => {
    const day = displayCalendarDay(iso);
    const today = displayCalendarDay(new Date());
    if (day !== null && day === today) {
      const time = formatDate(iso, { hour: "2-digit", minute: "2-digit" });
      return `Used today, ${time}`;
    }
    if (today !== null && day === calendarDayBefore(today)) {
      return "Used yesterday";
    }
    return `Used ${formatDate(iso, { year: "numeric", month: "short", day: "numeric" })}`;
  };
}

export interface ConnectionRowProps {
  connection: Connection;
  /** Whether the list holds everybody's, so each row says whose it is. */
  everybody: boolean;
  onRevoke: (connection: Connection) => void;
}

export function ConnectionRow({
  connection,
  everybody,
  onRevoke,
}: ConnectionRowProps): JSX.Element {
  return (
    <li>
      <Line
        connection={connection}
        everybody={everybody}
        onRevoke={onRevoke}
        through={false}
      />
      {connection.through === undefined ||
      connection.through.length === 0 ? null : (
        <ul>
          {connection.through.map(each => (
            <li key={each.id}>
              <Line
                connection={each}
                everybody={everybody}
                onRevoke={onRevoke}
                through
              />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Line({
  connection,
  everybody,
  onRevoke,
  through,
}: ConnectionRowProps & { through: boolean }): JSX.Element {
  const { formatDate } = useAdminDateFormatter();
  const used = useUsedLine();
  const contentName = useContentNames();
  const name = nameOf(connection);
  const may = mayOf(connection, slug => {
    const collection = contentName("collection", slug);
    return collection === slug ? contentName("single", slug) : collection;
  });
  const day = formatDate(connection.madeAt, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  // Where the columns stand under each other, all are indented; beside each
  // other, the name alone, so every row's columns stay in line.
  const under = through ? "max-md:pl-5" : "";
  return (
    <div
      className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 border-t border-border px-4 py-3 md:grid-cols-[minmax(0,5fr)_minmax(0,3fr)_minmax(0,2fr)_5.5rem] ${through ? "bg-muted/30" : ""}`}
    >
      <div className={`min-w-0 ${through ? "pl-5" : ""}`}>
        <p className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">
          {name}
        </p>
        <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          {through
            ? CONNECTED_WORDS.through
            : madeLine(connection, { everybody, day })}
        </p>
      </div>
      <div className={`col-start-1 min-w-0 md:col-start-2 ${under}`}>
        <p className="text-sm text-foreground [overflow-wrap:anywhere]">
          {may.what}
        </p>
        {may.where === null ? null : (
          <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {may.where}
          </p>
        )}
      </div>
      <p className="col-start-1 text-xs text-muted-foreground md:col-start-3">
        {connection.lastUsedAt !== null
          ? used(connection.lastUsedAt)
          : through
            ? // No use of a pass is kept, so nothing is said of one.
              null
            : CONNECTED_WORDS.unused}
      </p>
      <div className="col-start-2 row-span-3 row-start-1 justify-self-end md:col-start-4 md:row-span-1">
        {connection.canEnd ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-danger-text"
            aria-label={`${CONNECTED_WORDS.revoke} ${name}`}
            onClick={() => onRevoke(connection)}
          >
            {CONNECTED_WORDS.revoke}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
