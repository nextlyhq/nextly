"use client";

import { Button } from "@nextlyhq/ui";
import { Component, type ErrorInfo, type ReactNode } from "react";

import { useT } from "@admin/lib/i18n/I18nProvider";

/** What a fallback drawn as a function is handed: the error, and the way back. */
export interface ErrorBoundaryFallbackProps {
  error: Error;
  /** Clears the error and draws the children again. */
  reset: () => void;
}

export interface ErrorBoundaryProps {
  children: ReactNode;
  /**
   * What is drawn in the children's place once one throws: a node, or a
   * function handed the error and `reset`, for a fallback with a way back.
   * The function is called, not rendered as a component, so a fallback
   * component that uses hooks is returned as an element from it:
   * `fallback={props => <PageErrorFallback {...props} />}`.
   */
  fallback?: ReactNode | ((props: ErrorBoundaryFallbackProps) => ReactNode);
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
  /**
   * Values whose change clears the error, compared one by one with
   * `Object.is`: the address of the screen, say, so moving to another screen
   * draws it rather than the last one's error.
   */
  resetKeys?: readonly unknown[];
  /** Told when the error is cleared, by `reset` or a reset key. */
  onReset?: () => void;
}

export interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/** Whether any reset key changed between two renders. */
function resetKeysChanged(
  previous: readonly unknown[] = [],
  next: readonly unknown[] = []
): boolean {
  return (
    previous.length !== next.length ||
    previous.some((key, index) => !Object.is(key, next[index]))
  );
}

/** The fallback drawn when none is given: what happened, and Try again. */
function DefaultErrorFallback({
  error,
  reset,
}: ErrorBoundaryFallbackProps): ReactNode {
  const t = useT();
  return (
    <div className="flex items-center justify-center p-4">
      <div
        role="alert"
        className="rounded-lg  border border-danger-border bg-danger-surface p-4"
      >
        <h2 className="mb-2 text-lg font-semibold text-danger-text">
          Something went wrong
        </h2>
        <p className="text-sm text-foreground">
          An error occurred while rendering this component.
        </p>
        {process.env.NODE_ENV === "development" && (
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-medium text-foreground">
              Error details
            </summary>
            <pre className="mt-2 overflow-auto rounded-md border border-danger-border bg-card p-2 text-xs text-foreground">
              {error.toString()}
            </pre>
          </details>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={reset}
        >
          {t("nextly.errors.section.retry")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Error Boundary Component
 *
 * Catches JavaScript errors anywhere in the child component tree and displays
 * a fallback UI instead of crashing the entire application.
 *
 * ## Features
 *
 * - Catches errors during rendering, in lifecycle methods, and in constructors
 * - Displays a fallback UI when an error occurs
 * - Optional error callback for logging or reporting
 * - Recovery only when asked: `reset` from a fallback drawn as a function
 *   (the default fallback's Try again), or a change of a `resetKeys` value.
 *   A parent drawing again does NOT clear the error: every render of a parent
 *   makes new `children`, so clearing on that mounted a child that throws
 *   afresh on the parent's next render, losing all its state, which reads to
 *   the person using it as the screen starting over.
 *
 * ## Usage
 *
 * ```tsx
 * <ErrorBoundary fallback={<ErrorFallback />}>
 *   <ComponentThatMightError />
 * </ErrorBoundary>
 * ```
 *
 * ## Note
 *
 * Error boundaries do NOT catch errors for:
 * - Event handlers (use try-catch instead)
 * - Asynchronous code (setTimeout, requestAnimationFrame callbacks)
 * - Server-side rendering
 * - Errors thrown in the error boundary itself
 *
 * @see https://react.dev/reference/react/Component#catching-rendering-errors-with-an-error-boundary
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    // Update state so the next render will show the fallback UI
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    // Log error to console in development
    if (process.env.NODE_ENV === "development") {
      console.error("ErrorBoundary caught an error:", error, errorInfo);
    }

    // Call optional error handler for logging/reporting
    this.props.onError?.(error, errorInfo);
  }

  componentDidUpdate(
    prevProps: ErrorBoundaryProps,
    prevState: ErrorBoundaryState
  ): void {
    // Only an error already shown is cleared by a key: keys that change in the
    // render that threw describe the screen that threw.
    if (
      prevState.hasError &&
      this.state.hasError &&
      resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.reset();
    }
  }

  /** Clear the error and draw the children again. */
  reset = (): void => {
    this.props.onReset?.();
    this.setState({ hasError: false, error: null });
  };

  render(): ReactNode {
    if (this.state.hasError) {
      // Something thrown that is not an Error (`throw null`) is still an error.
      const error = this.state.error ?? new Error("Unknown error");
      const { fallback } = this.props;
      if (typeof fallback === "function") {
        return fallback({ error, reset: this.reset });
      }
      if (fallback) return fallback;
      return <DefaultErrorFallback error={error} reset={this.reset} />;
    }

    return this.props.children;
  }
}
