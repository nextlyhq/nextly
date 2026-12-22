"use client";

import type { ReactNode } from "react";

import { HostedSettingsTrail } from "@admin/components/features/settings/SettingsLayout";

import { PluginPageHost } from "./index";

export interface HostedSettingsPageHostProps {
  /** Component path resolved via the registry. */
  componentPath: string;
  params?: Record<string, string | string[]>;
  searchParams?: Record<string, string | string[] | undefined>;
  /** The heading of the page's Settings group, as the menu draws it. */
  group: string;
  /** The page's label, as the Settings menu lists it. */
  label: string;
}

/**
 * A page a plugin hosts in Settings: drawn by the plugin page host, under the
 * trail Settings, then its group, then its label, which the host draws as a
 * core settings page's layout draws its own. The trail goes to the top bar,
 * where every page's trail is, so the page draws its title and content only.
 */
export function HostedSettingsPageHost({
  group,
  label,
  ...host
}: HostedSettingsPageHostProps): ReactNode {
  return (
    <>
      <HostedSettingsTrail group={group} label={label} />
      <PluginPageHost {...host} />
    </>
  );
}
