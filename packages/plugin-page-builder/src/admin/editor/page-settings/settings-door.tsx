"use client";

/**
 * Which Settings the shell's one dialog is: the site's Settings for the left
 * bar's gear and for an ask for it, on the tab asked for (the command
 * search's "Screen sizes", a font picker's "Manage fonts…"); Page settings for
 * the editor's own requests (the right panel's way to the fields it doesn't
 * draw, a Pages row's "Settings", a page check's fix) and for a field
 * "Show me" reveals.
 *
 * Decided as the dialog opens and kept while it closes, so it closes as what
 * it was. An ask made while it is already open moves it to what was asked.
 * Page settings stays mounted, closed, while the site's Settings shows, so
 * what it registers (the "Show me" a refused save offers) is never lost.
 *
 * @module admin/editor/page-settings/settings-door
 */
import type { BuilderShellProps } from "@nextlyhq/builder/shell";
import {
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import type { SettingsTab } from "../../settings/settings-words";

import {
  SettingsTabRequestContext,
  type SettingsTabRequest,
} from "./settings-tab-request";

/** What the shell hands its Settings dialog. */
export type SettingsDialogState = Parameters<
  NonNullable<BuilderShellProps["renderSettings"]>
>[0];

/** Design's "Manage fonts…", by the mark focus returns to it by. */
const MANAGE_FONTS = "[data-fonts-manage]";

/** The dialog's two parts: Page settings, or the site's on a tab. */
type Door = SettingsTab | "page";

/** What an opening shows, from what opened it and what was asked. */
function doorFor(
  openedBy: SettingsDialogState["openedBy"],
  request: SettingsTabRequest | null
): Door {
  if (request?.pageAsked() === true) return "page";
  const site = request?.siteAsked();
  if (site !== undefined) return site;
  return openedBy === "rail" ? "general" : "page";
}

/** The control that asked for the site's Settings, where one did. */
function siteAskedFrom(request: SettingsTabRequest | null): HTMLElement | null {
  return request?.siteAsked() === undefined ? null : request.siteAskedFrom();
}

/**
 * The control that asked, as it is on the screen now: itself, or Design's
 * "Manage fonts…" where Design was drawn afresh meanwhile, as it is after a
 * font is given another job in Settings. None once it is gone for good.
 */
function askerNow(asker: HTMLElement | null): HTMLElement | null {
  if (asker === null || asker.isConnected) return asker;
  return asker.matches(MANAGE_FONTS)
    ? asker.ownerDocument.querySelector<HTMLElement>(MANAGE_FONTS)
    : null;
}

/** What an ask made while the dialog is open moves it to, if anything. */
function askedWhileOpen(
  door: Door,
  request: SettingsTabRequest | null
): Door | null {
  if (door !== "page" && request?.pageAsked() === true) return "page";
  const site = door === "page" ? request?.siteAsked() : undefined;
  return site ?? null;
}

export function SettingsDoor({
  dialog,
  page,
  site,
}: {
  dialog: SettingsDialogState;
  /** Page settings, open or not. */
  page: (open: boolean) => ReactNode;
  /**
   * The site's Settings, on the tab it opens on, and where it hands focus
   * back as it closes.
   */
  site: (
    initialTab: SettingsTab,
    returnFocus: () => HTMLElement | null
  ) => ReactNode;
}): ReactNode {
  const request = useContext(SettingsTabRequestContext);
  const [door, setDoor] = useState<Door>("page");
  const [wasOpen, setWasOpen] = useState(false);
  // The control that asked for the site's Settings this time ("Manage
  // fonts…"), which focus goes back to; none where the gear opened it.
  const [askedFrom, setAskedFrom] = useState<HTMLElement | null>(null);
  // Decided while drawing, so the first frame is the right one; the asks are
  // only peeked here, and taken once the dialog shows them.
  if (dialog.open !== wasOpen) {
    setWasOpen(dialog.open);
    if (dialog.open) {
      setDoor(doorFor(dialog.openedBy, request));
      setAskedFrom(siteAskedFrom(request));
    }
  } else if (dialog.open) {
    const moved = askedWhileOpen(door, request);
    if (moved !== null) {
      setDoor(moved);
      setAskedFrom(siteAskedFrom(request));
    }
  }
  // Back to what asked while it is still on the screen; otherwise where the
  // shell sends it (the button that opened Settings, or the gear).
  const { returnFocus } = dialog;
  const returnSiteFocus = useCallback(
    () => askerNow(askedFrom) ?? returnFocus(),
    [askedFrom, returnFocus]
  );
  useEffect(() => {
    if (!dialog.open) return;
    request?.takeSite();
    request?.takePage();
  }, [dialog.open, door, request]);
  return (
    <>
      {page(door === "page" && dialog.open)}
      {door === "page" ? null : site(door, returnSiteFocus)}
    </>
  );
}
