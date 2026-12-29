"use client";

/**
 * The Inbox's popover, with its code fetched apart from the button's.
 *
 * The button is on every page of the admin, and what the popover draws is
 * seen only once a person opens it. The code is asked for as the pointer or
 * the keyboard's focus reaches the button (`preloadInboxPopover`), so it is
 * usually there by the time the popover opens. Until it is, the popover is
 * drawn as it is while its counts are read: headed, and loading. A fetch that
 * failed is said in its place, with a way to try again.
 *
 * @module components/features/notifications/LazyInboxPopover
 */
import type { ComponentProps, JSX } from "react";

import { ModuleLoadFailure } from "@admin/components/shared/module-load-failure";
import { useRetryableModule } from "@admin/hooks/useRetryableModule";
import { retryableModule } from "@admin/lib/retryable-module";

import type { InboxPopover } from "./InboxPopover";

const popoverModule = retryableModule(() =>
  import("./InboxPopover").then(m => m.InboxPopover)
);

/** Fetch the popover's code ahead of its opening. */
export const preloadInboxPopover = popoverModule.preload;

export function LazyInboxPopover(
  props: ComponentProps<typeof InboxPopover>
): JSX.Element {
  const { state, attempt, retry } = useRetryableModule(
    popoverModule,
    "The Inbox's code"
  );
  if (state.status === "ok") {
    const Popover = state.value;
    return <Popover {...props} />;
  }
  return (
    <div className="w-96 max-w-[calc(100vw-5rem)] px-4 py-3">
      <h2 id={props.headingId} className="pb-2 text-sm font-semibold">
        Inbox
      </h2>
      {state.status === "error" ? (
        <ModuleLoadFailure
          message="Your Inbox could not be loaded."
          exhausted={attempt > 0}
          onRetry={retry}
        />
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          Loading…
        </p>
      )}
    </div>
  );
}
