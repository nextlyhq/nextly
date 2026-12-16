"use client";

/**
 * What both screens showing the "Share anonymous usage data" switch say:
 * the first-admin screen and Settings › General › Usage data use the same
 * label, line, docs link and lock sentence, so the two cannot drift apart.
 *
 * @module components/features/usage-data/usage-data-words
 */

import type { JSX } from "react";

import type { UsageDataLock } from "@admin/lib/auth/setup-status";
import { cn } from "@admin/lib/utils";

/** The switch's label on both screens. */
export const USAGE_DATA_LABEL = "Share anonymous usage data";

/** What is sent, and what never is. */
export const USAGE_DATA_LINE =
  "Counts like how many collections you have, never your content, users or emails.";

/** The docs section listing everything a running site sends. */
const USAGE_DATA_DOCS_URL =
  "https://nextlyhq.com/docs/telemetry#a-running-nextly-site";

/**
 * "What we collect", opening the docs in a new tab so a half-filled form or
 * the settings page stays where it was. `className` sets the underline's
 * offset, which the two screens draw differently.
 */
export function WhatWeCollectLink({
  className,
}: {
  className?: string;
}): JSX.Element {
  return (
    <a
      href={USAGE_DATA_DOCS_URL}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "whitespace-nowrap text-foreground underline hover:decoration-2",
        className
      )}
    >
      What we collect
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** "Off because `<variable>` is set on the server." */
export function UsageLockSentence({
  lockedBy,
}: {
  lockedBy: UsageDataLock;
}): JSX.Element {
  return (
    <>
      Off because{" "}
      <code className="font-mono text-xs text-foreground [overflow-wrap:anywhere]">
        {lockedBy}
      </code>{" "}
      is set on the server.
    </>
  );
}
