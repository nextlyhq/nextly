"use client";

import { Button } from "@nextlyhq/ui";
import type { ReactNode } from "react";

import { useT } from "@admin/lib/i18n/I18nProvider";

import { ErrorBoundary } from "../error-boundary";
import { useAddressPath } from "../error-boundary/address";

interface PluginComponentBoundaryProps {
  /** The component path being rendered (shown in the fallback for diagnosis). */
  componentPath: string;
  children: ReactNode;
  /** Optional custom fallback; defaults to a compact, identifiable message. */
  fallback?: ReactNode;
  /** Told when the component throws, for a host that draws the failure itself. */
  onError?: () => void;
}

/**
 * The fallback drawn when none is given: which component failed, and Try
 * again, which draws it afresh. The failure stays shown until then, so a
 * component that throws is never mounted again behind the author's back,
 * with whatever it held lost.
 */
function PluginComponentFailed({
  componentPath,
  reset,
}: {
  componentPath: string;
  reset: () => void;
}): ReactNode {
  const t = useT();
  return (
    <div
      role="alert"
      className="rounded-md border border-danger-border bg-danger-surface p-3 text-sm"
    >
      <p className="font-medium text-danger-text">
        This plugin component failed to load.
      </p>
      <code className="mt-1 block text-xs text-foreground">
        {componentPath}
      </code>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-2"
        onClick={reset}
      >
        {t("nextly.errors.section.retry")}
      </Button>
    </div>
  );
}

/**
 * Wraps a plugin-contributed admin component in an error boundary.
 *
 * A throwing plugin component is contained to a small, identifiable fallback
 * instead of white-screening the surrounding admin page. Use via `PluginSlot`,
 * which resolves the component and wraps it here. Another component in the
 * same place, or another address (one entry's view, then the next entry's,
 * drawn by the same screen), clears the failure; nothing else does but
 * Try again.
 */
export function PluginComponentBoundary({
  componentPath,
  children,
  fallback,
  onError,
}: PluginComponentBoundaryProps): ReactNode {
  const address = useAddressPath();
  return (
    <ErrorBoundary
      {...(onError === undefined ? {} : { onError: () => onError() })}
      resetKeys={[componentPath, address]}
      fallback={({ reset }) =>
        fallback ?? (
          <PluginComponentFailed componentPath={componentPath} reset={reset} />
        )
      }
    >
      {children}
    </ErrorBoundary>
  );
}
