"use client";

/**
 * Opening Page settings at a given tab, and hearing it close: what a fix
 * found in Page settings (a plugin's tab, such as the SEO plugin's) needs.
 *
 * Page settings is drawn afresh each time it opens, so the tab asked for is
 * kept until the dialog takes it as its first tab. Each close is counted,
 * so what depends on the page's settings (the providers' page checks) is
 * asked again once the author leaves them.
 *
 * @module admin/editor/page-settings/settings-tab-request
 */
import type { DocumentDetails } from "@nextlyhq/plugin-sdk/admin";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { SettingsTab } from "../../settings/settings-words";

import { FIELDS_TAB, GENERAL_TAB } from "./settings-tabs";

/** Asking Page settings for a tab, and hearing it close. */
export interface SettingsTabRequest {
  /** Opens Page settings at `tab`. */
  readonly ask: (tab: string) => void;
  /** The tab asked for, once: the dialog's first tab when it opens. */
  readonly take: () => string | undefined;
  /**
   * Opens the site's Settings instead of Page settings, on `tab`: Screen
   * sizes when none is named (the command search's "Screen sizes"), Fonts
   * for a font picker's "Manage fonts…".
   */
  readonly askSite: (tab?: SettingsTab) => void;
  /** The site's Settings tab asked for and not taken yet, if any. */
  readonly siteAsked: () => SettingsTab | undefined;
  /**
   * The control that had focus when the site's Settings was asked for, until
   * the ask is taken: where focus goes back to as it closes.
   */
  readonly siteAskedFrom: () => HTMLElement | null;
  /**
   * The site's Settings tab asked for, once: taken as it opens, so a later
   * request opens Page settings again.
   */
  readonly takeSite: () => SettingsTab | undefined;
  /**
   * Marks the next opening of the editor's Settings as Page settings, whatever
   * opens it: a field "Show me" reveals is on one of its tabs.
   */
  readonly askPage: () => void;
  /** Whether Page settings was asked for and not taken yet. */
  readonly pageAsked: () => boolean;
  /** Whether Page settings was asked for, once: taken as it opens. */
  readonly takePage: () => boolean;
  /** How many times Page settings has closed. */
  readonly closed: number;
  /** Counts a close of Page settings. */
  readonly noteClosed: () => void;
}

/** The editor's request, for Page settings to read; none outside an editor. */
export const SettingsTabRequestContext: React.Context<SettingsTabRequest | null> =
  createContext<SettingsTabRequest | null>(null);

/** The editor's request, opening Page settings through `openSettings`. */
export function useSettingsTabRequestState(
  openSettings: () => void
): SettingsTabRequest {
  const pending = useRef<string | undefined>(undefined);
  const pendingSite = useRef<SettingsTab | undefined>(undefined);
  const pendingSiteFrom = useRef<HTMLElement | null>(null);
  const pendingPage = useRef(false);
  const [closed, setClosed] = useState(0);
  return useMemo(
    () => ({
      ask: tab => {
        pending.current = tab;
        openSettings();
      },
      take: () => {
        const tab = pending.current;
        pending.current = undefined;
        return tab;
      },
      askSite: (tab = "screenSizes") => {
        pendingSite.current = tab;
        // The control asking ("Manage fonts…"), focused as it is pressed.
        const focused = document.activeElement;
        pendingSiteFrom.current =
          focused instanceof HTMLElement ? focused : null;
        openSettings();
      },
      siteAsked: () => pendingSite.current,
      siteAskedFrom: () => pendingSiteFrom.current,
      takeSite: () => {
        const asked = pendingSite.current;
        pendingSite.current = undefined;
        pendingSiteFrom.current = null;
        return asked;
      },
      askPage: () => {
        pendingPage.current = true;
      },
      pageAsked: () => pendingPage.current,
      takePage: () => {
        const asked = pendingPage.current;
        pendingPage.current = false;
        return asked;
      },
      closed,
      noteClosed: () => setClosed(count => count + 1),
    }),
    [openSettings, closed]
  );
}

/**
 * The tab Details opens at for a tab Page settings was asked for: the
 * page's own fields for General and More details, which Details draws first;
 * any other (a plugin's, Code) by its id, as Details has them too.
 */
function detailsTabOf(tab: string | undefined): string | null | undefined {
  if (tab === undefined) return undefined;
  return tab === GENERAL_TAB || tab === FIELDS_TAB ? null : tab;
}

/**
 * Page settings opened on a page that shows its fields in Details: the
 * dialog stays closed, and Details is shown instead, at the tab that was
 * asked for (a check's fix, say). Each door the dialog had (the right
 * panel's, a Pages row's, a check's, "Show me") leads here.
 */
export function OpenInDetails({
  open,
  close,
  details,
}: {
  open: boolean;
  close: () => void;
  details: DocumentDetails;
}): null {
  const request = useContext(SettingsTabRequestContext);
  const latest = useRef({ close, details, request });
  latest.current = { close, details, request };
  useEffect(() => {
    if (!open) return;
    const { close: done, details: shown, request: asked } = latest.current;
    const tab = detailsTabOf(asked?.take());
    done();
    shown.show(true, tab === undefined ? undefined : { tab });
  }, [open]);
  return null;
}
