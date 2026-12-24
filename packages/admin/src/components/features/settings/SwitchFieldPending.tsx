"use client";

/**
 * What a settings switch that saves through its own route shows in its field
 * until its setting is read: a line saying it could not be read, or a
 * skeleton a screen reader hears as loading. It carries the field's id either
 * way, so the label points at it. Shared by those switches (Usage data,
 * Email system alerts), so each shows the wait and the failure alike.
 *
 * @module components/features/settings/SwitchFieldPending
 */

import { Skeleton } from "@nextlyhq/ui";
import type { JSX } from "react";

export function SwitchFieldPending({
  id,
  isError,
  unreadable,
  loading,
}: {
  /** The field's id, which its label names. */
  id: string;
  /** Whether the read failed, rather than still being on its way. */
  isError: boolean;
  /** The line shown when the setting could not be read. */
  unreadable: string;
  /** What a screen reader hears while the setting is on its way. */
  loading: string;
}): JSX.Element {
  return isError ? (
    <p id={id} className="text-[12.5px] leading-[18px] text-muted-foreground">
      {unreadable}
    </p>
  ) : (
    // Says it is loading to a screen reader, which skips the skeleton.
    <div id={id} aria-busy="true">
      <span className="sr-only">{loading}</span>
      <Skeleton className="h-6 w-40" />
    </div>
  );
}
