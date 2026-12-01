/**
 * The list's loading rows: what the list draws while its first page loads,
 * and what Media's loading outline draws for someone who keeps the list, so
 * the two waits look the same and nothing changes shape between them. Still,
 * as every loading outline is: nothing pulses while Media waits.
 */

import type { JSX } from "react";

import { DEFAULT_MEDIA_SKELETON_COUNT } from "@admin/constants/media";
import { cn } from "@admin/lib/utils";

export function MediaListLoading({
  className,
}: {
  className?: string;
}): JSX.Element {
  return (
    <div
      className={cn("space-y-2", className)}
      aria-busy="true"
      aria-label="Loading media files"
    >
      {Array.from({ length: DEFAULT_MEDIA_SKELETON_COUNT }).map((_, i) => (
        <div
          key={i}
          className="flex items-center gap-4 p-3 rounded-md border border-border"
        >
          <div className="w-10 h-10 rounded-md bg-muted" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3.5 w-48 bg-muted rounded-sm" />
            <div className="h-3 w-24 bg-muted rounded-sm" />
          </div>
          <div className="h-3 w-16 bg-muted rounded-sm" />
          <div className="h-3 w-20 bg-muted rounded-sm" />
        </div>
      ))}
    </div>
  );
}
