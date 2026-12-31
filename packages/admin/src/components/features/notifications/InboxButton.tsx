"use client";

/**
 * The Inbox button at the rail's foot: a tray icon with the person's unread
 * count, named "Inbox", or "Inbox, 3 unread" while items are unread, and the
 * popover it opens. While an alert of a critical kind is open it also carries
 * a red mark, and its name says so ("Inbox, 1 critical alert"), even with
 * nothing unread: reading a critical alert does not make the problem go away.
 *
 * Every admin user has one. The count is the server's: it is read once on a
 * page load, again when the admin's browser tab regains focus and every minute
 * while it is visible, so it agrees on every browser and device. Nothing else
 * is read until the Inbox is opened, and opening it marks nothing read. The
 * popover's own code comes as the pointer or the focus reaches the button.
 *
 * On a phone (narrower than 768px) the Inbox is in the menu drawer, where a
 * popover would open over the drawer it came from; there the button leads to
 * the Inbox page instead, which has room for it.
 *
 * @module components/features/notifications/InboxButton
 */
import { Popover, PopoverContent, PopoverTrigger } from "@nextlyhq/ui";
import { Inbox } from "lucide-react";
import type { JSX } from "react";
import { useId, useState } from "react";

import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useMediaQuery } from "@admin/hooks/useMediaQuery";
import { cn } from "@admin/lib/utils";

import { LazyInboxPopover, preloadInboxPopover } from "./LazyInboxPopover";
import { useUnreadNoticeCounts } from "./useNotices";

export interface InboxButtonProps {
  className?: string;
  /** Where the popover opens from the button: to the right of the rail. */
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
}

export function InboxButton({
  className,
  side = "bottom",
  align = "end",
}: InboxButtonProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const headingId = useId();
  const counts = useUnreadNoticeCounts().data;
  const unread = counts?.total ?? 0;
  const critical = counts?.critical ?? 0;
  // What the badge draws, and what the button's name says: a person using
  // speech input says the drawn count to press it, so the name holds it,
  // outside parentheses, which Label in Name sets aside.
  const shownUnread = unread > 9 ? "9+" : String(unread);
  const name = inboxName(shownUnread, unread, critical);
  // The phone width, below which the admin's menu is a drawer.
  const phone = useMediaQuery(PHONE_QUERY);
  // A popover left open as the window narrows to a phone's width goes with
  // the button that opened it, so widening again never brings it back unasked.
  if (phone && open) setOpen(false);
  const buttonClass = cn(
    "relative flex items-center justify-center h-11 w-11 rounded-md transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary hover-subtle-row group",
    className
  );
  const face = (
    <InboxButtonFace
      unread={unread}
      shownUnread={shownUnread}
      critical={critical}
    />
  );

  if (phone) {
    return (
      <Link
        href={ROUTES.INBOX}
        aria-label={name}
        title="Inbox"
        data-testid="inbox-button"
        className={buttonClass}
      >
        {face}
      </Link>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={name}
          title="Inbox"
          data-testid="inbox-button"
          className={buttonClass}
          onPointerEnter={preloadInboxPopover}
          onFocus={preloadInboxPopover}
        >
          {face}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align={align}
        sideOffset={8}
        className="p-0 w-auto"
        aria-labelledby={headingId}
      >
        <LazyInboxPopover
          headingId={headingId}
          onFollowLink={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Below this width the Inbox is in the menu drawer, and opens its page. */
const PHONE_QUERY = "(max-width: 767px)";

/**
 * What the button draws, whether it opens the popover or the page: the tray,
 * the unread count, and the mark of an open critical alert.
 */
function InboxButtonFace({
  unread,
  shownUnread,
  critical,
}: {
  unread: number;
  shownUnread: string;
  critical: number;
}): JSX.Element {
  return (
    <>
      {/* Muted foreground so the resting icon meets contrast; a faint primary alpha did not. */}
      <Inbox
        aria-hidden="true"
        className="h-5 w-5 text-muted-foreground group-hover:text-foreground transition-colors"
      />
      {/* The count is text, so the badge draws the danger status's text and surface colors swapped: the pair the contrast suite already holds to 4.5:1 in both modes. White on the solid red would be 3.84:1. */}
      {unread > 0 && (
        <span
          data-testid="inbox-badge"
          className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-sm bg-danger-text text-danger-surface text-danger-surface! text-xs font-bold leading-[18px] text-center"
        >
          {shownUnread}
        </span>
      )}
      {/* The red mark of an open critical alert: a shape in the solid
              danger color at the opposite corner, so it reads apart from the
              count and needs no text contrast. The button's name says it. It
              sits in the button's padding, clear of the icon, so it needs no
              ring of the page color to stand apart from it. */}
      {critical > 0 && (
        <span
          aria-hidden="true"
          data-testid="inbox-critical-mark"
          className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-danger-solid"
        />
      )}
    </>
  );
}

/**
 * The button's name: "Inbox", then the unread count as the badge draws it,
 * then the open critical alerts, so a screen reader hears the red mark too.
 */
function inboxName(
  shownUnread: string,
  unread: number,
  critical: number
): string {
  const parts = ["Inbox"];
  if (unread > 0) parts.push(`${shownUnread} unread`);
  if (critical > 0) {
    parts.push(
      critical === 1 ? "1 critical alert" : `${critical} critical alerts`
    );
  }
  return parts.join(", ");
}
