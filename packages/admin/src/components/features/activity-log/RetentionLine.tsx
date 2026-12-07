"use client";

import type { JSX } from "react";

import { Clock } from "@admin/components/icons";

import type { ActivityLogRetention } from "./activity-log-types";

/** The docs section on how long the log keeps its rows, and how to change it. */
export const RETENTION_DOCS_URL =
  "https://nextlyhq.com/docs/audit-log#retention";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A window in words: "90 days", "1 day", "36 hours", "kept forever". */
export function windowWords(maxAgeMs: number | false): string {
  if (maxAgeMs === false) return "kept forever";
  const plural = (n: number, unit: string) =>
    `${n.toLocaleString("en-GB")} ${unit}${n === 1 ? "" : "s"}`;
  if (maxAgeMs % DAY_MS === 0) return plural(maxAgeMs / DAY_MS, "day");
  if (maxAgeMs % HOUR_MS === 0) return plural(maxAgeMs / HOUR_MS, "hour");
  return plural(Math.max(1, Math.round(maxAgeMs / 60_000)), "minute");
}

/**
 * How long each record's rows are kept, as the site's configuration sets
 * them, with the way to change it. Nothing on the page changes them.
 *
 * Without the windows (a server that does not send them), it says only that
 * the configuration sets them, rather than naming the defaults, which the
 * configuration may have changed.
 */
export function RetentionLine({
  retention,
}: {
  retention: ActivityLogRetention | undefined;
}): JSX.Element {
  const windows = retention
    ? [
        ["Activity", windowWords(retention.activityMaxAgeMs)],
        ["Sign-ins and security", windowWords(retention.securityMaxAgeMs)],
        ["Agents’ reads", windowWords(retention.agentReadsMaxAgeMs)],
      ]
    : [];
  return (
    <p className="flex items-start gap-2 text-[12.5px] leading-[18px] text-muted-foreground">
      <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>
        {windows.length > 0 ? (
          <>
            Kept for:{" "}
            {windows.map(([label, words], index) => (
              <span key={label}>
                {index > 0 ? " · " : ""}
                <span className="font-medium text-foreground">
                  {label}: {words}
                </span>
              </span>
            ))}{" "}
            · Set in your configuration.{" "}
          </>
        ) : (
          <>How long rows are kept is set in your configuration. </>
        )}
        <a
          href={RETENTION_DOCS_URL}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 hover:text-foreground"
        >
          How to change it
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </span>
    </p>
  );
}
