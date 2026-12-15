// @vitest-environment jsdom
/**
 * The admin's Settings page asks before an in-app move away drops a tab's
 * unsaved change: it wraps the tabs in the admin's own leave guard, dirty
 * while any tab says it holds a draft. The Fonts page is the same page, open
 * on Fonts.
 */
import { act, cleanup, render } from "@testing-library/react";
import type { JSX, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SettingsGuard } from "../editor/site-settings/settings-site";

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
// The tab each render asks the tabs to open on; which tabs a person sees, and
// the one shown when the asked one isn't, is `settings-tabs.test`'s.
const opensOn: (string | undefined)[] = [];
vi.mock("../editor/site-settings/settings-site", () => ({
  SiteSettingsTabs: (props: {
    guard: SettingsGuard;
    initialTab?: string;
  }): null => {
    guard = props.guard;
    opensOn.push(props.initialTab);
    return null;
  },
}));

const { PageBuilderSettingsPage } = await import("./SettingsPage");
const { FontsPage } = await import("../fonts/FontsPage");

afterEach(cleanup);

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

  it("asks no tab of its own from its menu item, so the tabs open on General", () => {
    render(<PageBuilderSettingsPage />);
    expect(opensOn.at(-1)).toBeUndefined();
  });

  it("opens on Fonts from the Fonts menu item and a /fonts link", () => {
    render(<FontsPage />);
    expect(opensOn.at(-1)).toBe("fonts");
  });
});
