"use client";

/**
 * The host of a page a plugin hosts in Settings, with its code fetched as the
 * page opens.
 *
 * Fetched apart from the router rather than imported by it: the host's trail
 * asks where the rail's Settings entry lands this reader, and that question
 * reads the reader's grants, which read the router. Imported statically, the
 * router would import itself. The wait is said at once; a failed fetch is said
 * in its place with a way to try again.
 *
 * @module components/shared/plugin-page-host/lazy-hosted-settings-page-host
 */

import type { JSX } from "react";

import { ModuleLoadFailure } from "@admin/components/shared/module-load-failure";
import { useRetryableModule } from "@admin/hooks/useRetryableModule";
import { retryableModule } from "@admin/lib/retryable-module";

import type { HostedSettingsPageHostProps } from "./hosted-settings-page-host";

const hostModule = retryableModule(() =>
  import("./hosted-settings-page-host").then(m => m.HostedSettingsPageHost)
);

export function LazyHostedSettingsPageHost(
  props: HostedSettingsPageHostProps
): JSX.Element {
  const { state, attempt, retry } = useRetryableModule(
    hostModule,
    "The settings page host's code"
  );
  if (state.status === "ok") {
    const HostedSettingsPageHost = state.value;
    return <HostedSettingsPageHost {...props} />;
  }
  if (state.status === "error") {
    return (
      <ModuleLoadFailure
        message="This settings page could not be loaded."
        exhausted={attempt > 0}
        onRetry={retry}
      />
    );
  }
  return (
    <div role="status" className="min-h-64 w-full">
      <span className="sr-only">Loading</span>
    </div>
  );
}
