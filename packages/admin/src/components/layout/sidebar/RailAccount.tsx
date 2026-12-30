"use client";

/**
 * The foot of the icon rail: plugins' own items placed there, the reader's
 * Inbox (notifications, with the unread count), the Help item and their
 * account menu, in that order, so Help stands directly above the avatar.
 *
 * They lived at the right end of the top bar on every page. At the rail's
 * foot they stay in one place whatever the page, and the bar is left to the
 * page's own breadcrumb and actions. Docs, GitHub and Discord are in Help;
 * the theme is in the account menu.
 */
import type { JSX } from "react";

import { InboxButton } from "@admin/components/features/notifications";
import {
  useBranding,
  useBrandingStatus,
} from "@admin/context/providers/BrandingProvider";
import { useDashboardUser } from "@admin/hooks/useDashboardUser";
import { useLogout } from "@admin/hooks/useLogout";
import { cn } from "@admin/lib/utils";

import {
  computeHiddenHeaderButtons,
  pluginHeaderItems,
  pluginUserMenuItems,
} from "../header/header-visibility";
import { shellAnswersMarker } from "../lib/shell-answers";

import { RailFootGhost } from "./RailColumn";
import { RailFootPluginPlace } from "./RailFootPluginItems";
import { RailHelp } from "./RailHelp";
import { useNextDevOverlay } from "./use-next-dev-overlay";
import { UserProfileDropdown } from "./UserProfileDropdown";

/**
 * Where the Inbox and the account menu are drawn: the rail's foot, the same
 * foot in the phone's drawer, or the top bar's right end while a surface has
 * taken the rail away and kept the bar.
 */
export type AccountPlacement = "rail" | "drawer" | "bar";

export function RailAccount({
  className,
  placement = "rail",
}: {
  className?: string;
  placement?: AccountPlacement;
}): JSX.Element {
  // Only the workspace answer decides what the foot holds: the plugins hide
  // and add its items. Nothing in it reads the reader's permissions, so its
  // first paint never waits on them.
  const { isPending: workspacePending } = useBrandingStatus();
  return (
    <RailAccountItems
      className={className}
      placement={placement}
      settled={!workspacePending}
    />
  );
}

/** The rail's foot, which the phone's drawer draws too. */
const RAIL_LAYOUT = {
  flow: "flex flex-col items-center gap-2",
  side: "right",
  align: "end",
  devSpace: "pb-16",
  testId: "rail-account",
} as const;

/**
 * How the controls sit in each place. In the rail they stack and open to its
 * right, and keep the foot clear below the avatar for Next.js's development
 * badge (bottom-left by default). In the phone's drawer they stack the same
 * way and open above, where the window has the width: beside the drawer it
 * does not, and a menu is never moved back over the side it opens on. In the
 * bar they sit in a row and open downwards, lined up with the bar's right
 * edge, nowhere near the badge.
 */
const ACCOUNT_LAYOUT = {
  rail: RAIL_LAYOUT,
  drawer: { ...RAIL_LAYOUT, side: "top", align: "center" },
  bar: {
    flow: "flex items-center gap-1",
    side: "bottom",
    align: "end",
    devSpace: undefined,
    testId: "bar-account",
  },
} as const satisfies Record<
  AccountPlacement,
  {
    flow: string;
    side: "right" | "top" | "bottom";
    align: "end" | "center";
    devSpace: string | undefined;
    testId: string;
  }
>;

/**
 * The class of the foot's own box in `placement`: its flow, and in the rail
 * the space kept clear for Next.js's development badge (bottom-left), which
 * Next.js draws over the rail's foot while the host runs `next dev`. One
 * answer for the foot and for its outline drawn before the session is
 * confirmed, so the outline's shapes stand exactly where the foot lands.
 */
function useAccountFrameClass(
  placement: AccountPlacement,
  className: string | undefined
): string {
  const devOverlay = useNextDevOverlay();
  const { flow, devSpace } = ACCOUNT_LAYOUT[placement];
  return cn(flow, devOverlay && devSpace, className);
}

/**
 * The rail's foot before the reader is known: the Inbox's, Help's and the
 * avatar's shapes, in the foot's own box, so the real foot replaces them in
 * place.
 */
export function RailAccountOutline({
  className,
}: {
  className?: string;
}): JSX.Element {
  return (
    <div
      className={useAccountFrameClass("rail", className)}
      data-testid="rail-account-outline"
    >
      <RailFootGhost />
    </div>
  );
}

function RailAccountItems({
  className,
  placement,
  settled,
}: {
  className?: string;
  placement: AccountPlacement;
  /**
   * The workspace answer is in. Until then nothing is drawn, so neither the
   * Inbox, Help nor the avatar arrives after the rest and moves the foot.
   */
  settled: boolean;
}): JSX.Element {
  const { user } = useDashboardUser();
  const logout = useLogout();
  const branding = useBranding();
  const hidden = computeHiddenHeaderButtons(branding?.plugins);
  const inboxOffered = !hidden.has("notifications");
  const pluginItems = pluginUserMenuItems(branding?.plugins);
  const { flow, side, align, testId } = ACCOUNT_LAYOUT[placement];
  const inRail = placement !== "bar";
  const footItemsShown = railFootItemsShown(
    placement,
    settled,
    branding?.plugins
  );
  const frameClass = useAccountFrameClass(
    placement,
    // The space above the foot is the items' box's while it shows; the gap
    // under it is the foot's own gap between items. The account's box is
    // held to the bottom, so its margin moves nothing.
    cn(className, footItemsShown && "mt-0")
  );

  const account = (
    <div
      className={frameClass}
      data-testid={testId}
      data-shell-answers={shellAnswersMarker(settled)}
    >
      {/* In the rail, the Inbox's, Help's and the avatar's shapes hold the
          foot until they can be drawn, so the rail never reads as missing
          them. */}
      {!settled && inRail ? <RailFootGhost /> : null}
      <div hidden={!settled} className={settled ? flow : undefined}>
        {/* Plugins' own items in the bar, before the Inbox. */}
        {!inRail && <RailFootPluginPlace />}
        {inboxOffered && <InboxButton side={side} align={align} />}
        <RailHelp
          hidden={hidden}
          pluginItems={pluginItems}
          side={side}
          align={align}
        />
        <UserProfileDropdown
          user={user}
          onLogout={() => {
            void logout();
          }}
          pluginItems={pluginItems}
          side={side}
          align={align}
        />
      </div>
    </div>
  );
  return inRail ? (
    <>
      <RailFootPluginBox shown={footItemsShown} />
      {account}
    </>
  ) : (
    account
  );
}

/**
 * Whether the rail's box for plugins' foot items shows: in the rail, once the
 * answers are in, and only where a plugin places an item there.
 *
 * The items get a box of their own above the account's because the rail's
 * foot is held to the window's bottom: an item added inside the account's box
 * grew that box upwards, its top moving by an item's height as the answers
 * arrived, which the browser records as the shell moving, though the Inbox and
 * the avatar stayed where their shapes stood. A box of its own appears whole
 * instead, and the account's box keeps the size and the place its outline drew.
 */
function railFootItemsShown(
  placement: AccountPlacement,
  settled: boolean,
  plugins: Parameters<typeof pluginHeaderItems>[0]
): boolean {
  return (
    placement !== "bar" &&
    settled &&
    pluginHeaderItems(plugins, "rail-foot").length > 0
  );
}

/**
 * Plugins' own items at the rail's foot, above the Inbox. Kept mounted while
 * hidden, so an item that only registers what a page needs runs before the
 * answers are in.
 */
function RailFootPluginBox({ shown }: { shown: boolean }): JSX.Element {
  return (
    <div
      hidden={!shown}
      data-testid="rail-foot-plugin-box"
      className={
        shown ? cn(ACCOUNT_LAYOUT.rail.flow, "mt-4 mb-2 shrink-0") : undefined
      }
    >
      <RailFootPluginPlace />
    </div>
  );
}
