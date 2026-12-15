// @vitest-environment jsdom
/**
 * The admin's Settings page asks before an in-app move away drops a tab's
 * unsaved change: it wraps the tabs in the admin's own leave guard, dirty
 * while any tab says it holds a draft.
 */
import { act, cleanup, render } from "@testing-library/react";
import type { JSX, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SettingsGuard } from "../editor/site-settings/settings-site";

const dirty: boolean[] = [];
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  LeaveGuard: ({
    isDirty,
    children,
  }: {
    isDirty: boolean;
    children: ReactNode;
  }): JSX.Element => {
    dirty.push(isDirty);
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
vi.mock("../editor/site-settings/settings-site", () => ({
  SiteSettingsTabs: (props: { guard: SettingsGuard }): null => {
    guard = props.guard;
    return null;
  },
}));

const { PageBuilderSettingsPage } = await import("./SettingsPage");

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
});
