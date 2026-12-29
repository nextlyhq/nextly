"use client";

/**
 * The bar and the card the approval page is drawn in (@experimental), in a
 * module of its own so a plugin's page drawn in them, through
 * `@nextlyhq/plugin-sdk/admin`, loads none of the approval page's code.
 */
import { Avatar, AvatarFallback } from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";

import { ThemeAwareLogo } from "@admin/components/shared/ThemeAwareLogo";
import { ROUTES } from "@admin/constants/routes";
import { useAppName } from "@admin/context/providers/BrandingProvider";
import { useDashboardUser } from "@admin/hooks/useDashboardUser";
import { useLogout } from "@admin/hooks/useLogout";

/** A person's initials, for their avatar: "Sara Malik" → "SM". */
function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(word => word.charAt(0).toUpperCase())
    .join("");
}

/** "Not Sara?": signs this person out and opens `opens` for the next one. */
function NotThisPerson({
  name,
  opens,
}: {
  name: string | null;
  opens: string;
}): JSX.Element {
  const logout = useLogout();
  const first = name?.trim().split(/\s+/)[0];
  return (
    <button
      type="button"
      onClick={() => void logout({ opens })}
      // A long name is cut at under half the bar, so on a phone the site's name
      // keeps the rest; the whole of it is still what the button is called.
      className="max-w-[45%] cursor-pointer truncate rounded-sm text-[13px] text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {first ? `Not ${first}?` : "Not you?"}
    </button>
  );
}

/** The page's own bar: the site's mark, its name, and who is signed in. */
function ApprovalBar({
  site,
  name,
  signedInAs,
  nextPersonOpens,
}: {
  site: string;
  name: string | null;
  signedInAs: string | null;
  nextPersonOpens: string | undefined;
}): JSX.Element {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border bg-background px-5">
      {/* The way back to the admin, since this page draws none of its
          navigation. */}
      <a
        href={ROUTES.DASHBOARD}
        className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <ThemeAwareLogo
          boxed
          alt="Go to the admin"
          className="size-[26px] rounded-[5px]"
        />
      </a>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
        {site}
      </span>
      {signedInAs === null || nextPersonOpens === undefined ? null : (
        <NotThisPerson name={name} opens={nextPersonOpens} />
      )}
      {signedInAs === null ? null : (
        <Avatar
          size="sm"
          className="text-foreground"
          role="img"
          aria-label={`Signed in as ${signedInAs}`}
        >
          <AvatarFallback
            className="bg-transparent text-xs font-semibold"
            aria-hidden="true"
          >
            {initialsOf(signedInAs)}
          </AvatarFallback>
        </Avatar>
      )}
    </header>
  );
}

export interface ApprovalFrameProps {
  /**
   * What the card holds, the page's own `h1` first; or a function that draws
   * it, told the site's name, and the display name of who is signed in: null
   * where they have none, and until it is known.
   */
  children:
    | ReactNode
    | ((bar: { site: string; personName: string | null }) => ReactNode);
  /**
   * A path of this site, inside the admin, to open for another person. Given
   * one, the bar asks "Not Sara?" beside who is signed in, which signs them out
   * and opens it; anything but such a path opens the sign-in page. For a page
   * opened from a link that was meant for whoever is at the browser.
   */
  nextPersonOpens?: string;
}

/**
 * The frame of a page drawn on its own to ask one thing: a bar with the
 * site's mark, which leads back to the admin, its name and who is signed in,
 * and one card centred under it. It draws the page's `main`, so it is for a
 * page outside the admin's frame alone (a route whose `frame` is `"solo"`).
 *
 * @experimental
 */
export function ApprovalFrame({
  children,
  nextPersonOpens,
}: ApprovalFrameProps): JSX.Element {
  const site = useAppName();
  const { user } = useDashboardUser();
  const name = user?.name || null;
  const signedInAs = name ?? (user?.email || null);
  return (
    <div className="admin-page-container flex min-h-full flex-col">
      <ApprovalBar
        site={site}
        name={name}
        signedInAs={signedInAs}
        nextPersonOpens={nextPersonOpens}
      />
      <main className="flex flex-1 items-start justify-center px-4 pt-5 pb-8 sm:pt-10 sm:pb-12">
        <div className="grid w-full max-w-[460px] content-start gap-4 rounded-xl border border-border bg-card p-5 text-card-foreground sm:p-6">
          {typeof children === "function"
            ? children({ site, personName: name })
            : children}
        </div>
      </main>
    </div>
  );
}
