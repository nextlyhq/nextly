// @vitest-environment jsdom
/**
 * The admin's Settings page asks before an in-app move away drops a tab's
 * unsaved change: it wraps the tabs in the admin's own leave guard, dirty
 * while any tab says it holds a draft. It opens on the tab its address names,
 * and the Fonts address moves there, on Fonts.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { useContext, useState, type JSX, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SETTINGS_FONTS_HREF,
  SETTINGS_PAGE_HREF,
} from "../../overview/contract";
import type { SettingsGuard } from "../editor/site-settings/settings-site";

import type { SettingsTab } from "./settings-words";

const dirty: boolean[] = [];
const held: boolean[] = [];
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  LeaveGuard: ({
    isDirty,
    disabled = false,
    children,
  }: {
    isDirty: boolean;
    disabled?: boolean;
    children: ReactNode;
  }): JSX.Element => {
    dirty.push(isDirty);
    held.push(disabled);
    return <>{children}</>;
  },
  usePluginClientConfig: () => undefined,
  usePluginRoute: () => ({
    data: undefined,
    pending: true,
    error: null,
    fetching: false,
    refetch: () => {},
  }),
}));

vi.mock("../editor/design/site-style-breakpoints", () => ({
  useBreakpointWriter: () => async () => undefined,
}));

vi.mock("../page-breadcrumb", () => ({ PageBuilderBreadcrumb: () => null }));

let guard: SettingsGuard | undefined;
// Says which tab is shown, as the tabs do.
let shows: ((tab: SettingsTab) => void) | undefined;
// The tab each render asks the tabs to open on; which tabs a person sees, and
// the one shown when the asked one isn't, is `settings-tabs.test`'s.
const opensOn: (string | undefined)[] = [];
// Says a discard of design changes happened, as the tabs' own controls do.
let discarded: (() => void) | undefined;
// Each mount of the tabs, and of a part drawn afresh on a discard, as the
// Fonts tab is.
let mounts = { tabs: 0, design: 0 };
vi.mock("../editor/site-settings/settings-site", () => ({
  SiteSettingsTabs: function Tabs(props: {
    guard: SettingsGuard;
    initialTab?: string;
    onShown: (tab: SettingsTab) => void;
  }): JSX.Element {
    guard = props.guard;
    shows = props.onShown;
    opensOn.push(props.initialTab);
    discarded = useContext(StyleRevisionContext).rewritten;
    return (
      <>
        <Counted name="tabs" />
        <RemountOnStyleReplay>
          <Counted name="design" />
        </RemountOnStyleReplay>
      </>
    );
  },
}));

/** Counted once per mount: a remount draws a fresh instance. */
function Counted({ name }: { name: "tabs" | "design" }): null {
  useState(() => {
    mounts = { ...mounts, [name]: mounts[name] + 1 };
    return name;
  });
  return null;
}

const { RemountOnStyleReplay, StyleRevisionContext } = await import(
  "../editor/design/site-style-history"
);
const { PageBuilderSettingsPage } = await import("./SettingsPage");
const { FontsPage } = await import("../fonts/FontsPage");

/** The address a saved link to the site's fonts names. */
const FONTS_ADDRESS = "/admin/plugins/nextlyhq-plugin-page-builder/fonts";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("the admin's Settings page", () => {
  it("guards leaving while a tab holds a draft, and stops once none does", () => {
    render(<PageBuilderSettingsPage />);
    expect(dirty.at(-1)).toBe(false);
    act(() => guard?.setEditingGeneral(true));
    expect(dirty.at(-1)).toBe(true);
    act(() => guard?.setEditingCode(true));
    act(() => guard?.setEditingGeneral(false));
    expect(dirty.at(-1)).toBe(true);
    act(() => guard?.setEditingCode(false));
    expect(dirty.at(-1)).toBe(false);
  });

  it("keeps asking while a save is in flight, and guards another tab's draft meanwhile", () => {
    render(<PageBuilderSettingsPage />);
    act(() => guard?.setEditingCode(true));
    act(() => guard?.setEditingGeneral(true));
    act(() => guard?.setSavingGeneral(true));
    act(() => guard?.setEditingGeneral(false));
    // Code's draft is still there, and General's save still running.
    expect(dirty.at(-1)).toBe(true);
    expect(held.at(-1)).toBe(false);
    act(() => guard?.setEditingCode(false));
    // A save alone still asks, rather than letting a move pass unasked.
    expect(dirty.at(-1)).toBe(true);
    act(() => guard?.setSavingGeneral(false));
    expect(dirty.at(-1)).toBe(false);
  });

  it("draws only what shows design values afresh after a discard, so the tabs keep their drafts", () => {
    mounts = { tabs: 0, design: 0 };
    render(<PageBuilderSettingsPage />);
    expect(mounts).toEqual({ tabs: 1, design: 1 });
    act(() => discarded?.());
    expect(mounts).toEqual({ tabs: 1, design: 2 });
  });

  it("asks no tab of its own from its menu item, so the tabs open on General", () => {
    render(<PageBuilderSettingsPage />);
    expect(opensOn.at(-1)).toBeUndefined();
  });

  it("opens on the tab its address names, and asks none for a name that is no tab", () => {
    window.history.replaceState(null, "", `${SETTINGS_PAGE_HREF}?tab=code`);
    render(<PageBuilderSettingsPage />);
    expect(opensOn.at(-1)).toBe("code");
    cleanup();
    window.history.replaceState(null, "", `${SETTINGS_PAGE_HREF}?tab=toString`);
    render(<PageBuilderSettingsPage />);
    expect(opensOn.at(-1)).toBeUndefined();
  });

  it("is where a /fonts link goes, open on Fonts, in that link's place in history", () => {
    window.history.replaceState(null, "", FONTS_ADDRESS);
    const entries = window.history.length;
    render(<FontsPage />);
    expect(window.location.pathname).toBe(SETTINGS_PAGE_HREF);
    // Replaced, not pushed: Back must not return to an address that moves on.
    expect(window.history.length).toBe(entries);
    cleanup();
    render(<PageBuilderSettingsPage />);
    expect(opensOn.at(-1)).toBe("fonts");
  });

  it("says when a change reaches the live site, by the tab shown", () => {
    const SAVED = /Changes apply to the live site when you save them\./;
    const PUBLISHED = /Font changes wait until you publish design changes\./;
    window.history.replaceState(null, "", SETTINGS_FONTS_HREF);
    render(<PageBuilderSettingsPage />);
    // True from the first draw, before the tabs have answered.
    expect(screen.getByText(PUBLISHED)).toBeTruthy();
    act(() => shows?.("general"));
    expect(screen.getByText(SAVED)).toBeTruthy();
    expect(screen.queryByText(PUBLISHED)).toBeNull();
    act(() => shows?.("fonts"));
    expect(screen.getByText(PUBLISHED)).toBeTruthy();
  });
});
