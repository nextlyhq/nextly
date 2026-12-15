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
import { createContext, useMemo, useRef, useState } from "react";

/** Asking Page settings for a tab, and hearing it close. */
export interface SettingsTabRequest {
  /** Opens Page settings at `tab`. */
  readonly ask: (tab: string) => void;
  /** The tab asked for, once: the dialog's first tab when it opens. */
  readonly take: () => string | undefined;
  /**
   * Opens the site's Settings on Screen sizes instead of Page settings: the
   * command search's "Screen sizes".
   */
  readonly askSite: () => void;
  /** Whether the site's Settings was asked for and not taken yet. */
  readonly siteAsked: () => boolean;
  /**
   * Whether the site's Settings was asked for, once: taken as it opens, so a
   * later request opens Page settings again.
   */
  readonly takeSite: () => boolean;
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
  const pendingSite = useRef(false);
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
      askSite: () => {
        pendingSite.current = true;
        openSettings();
      },
      siteAsked: () => pendingSite.current,
      takeSite: () => {
        const asked = pendingSite.current;
        pendingSite.current = false;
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
