/**
 * What stands in the place of something not read yet: that it is loading, or
 * why it couldn't be, with a way to ask again. While it is asked again the
 * button stays, says so, and keeps the focus.
 *
 * @module admin/status/Unread
 */
import { Button } from "@nextlyhq/plugin-sdk/admin";
import {
  useEffect,
  useRef,
  useState,
  type JSX,
  type RefObject,
} from "react";

import * as words from "./words";

/**
 * Asks again for what couldn't be read, and once it is there puts the focus on
 * `target`: the button that asked goes as it comes.
 */
export function useRetry(
  data: unknown,
  refetch: () => void,
  target: RefObject<HTMLElement | null>
): () => void {
  const isRetried = useRef(false);
  useEffect(() => {
    if (data === undefined || !isRetried.current) return;
    isRetried.current = false;
    target.current?.focus();
  }, [data, target]);
  return () => {
    isRetried.current = true;
    refetch();
  };
}

export function Unread({
  error,
  why,
  onRetry,
  className = "",
}: {
  /** Why it couldn't be read; null while it is being asked for. */
  error: Error | null;
  /** That, in words. */
  why: (error: Error) => string;
  onRetry: () => void;
  className?: string;
}): JSX.Element {
  // The admin forgets a failure as it asks again, and the button would go with it.
  const [retried, setRetried] = useState<Error | null>(null);
  const shown = error ?? retried;
  if (shown === null) {
    return (
      <p
        role="status"
        className={`text-sm text-muted-foreground ${className}`}
      >
        {words.LOADING}
      </p>
    );
  }
  const isAsking = error === null;
  return (
    <div className={`grid justify-items-start gap-3 ${className}`}>
      <p role="alert" className="text-sm text-danger-text">
        {why(shown)}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-disabled={isAsking || undefined}
        aria-busy={isAsking}
        onClick={() => {
          if (isAsking) return;
          setRetried(shown);
          onRetry();
        }}
      >
        {isAsking ? words.TRYING_AGAIN : words.TRY_AGAIN}
      </Button>
    </div>
  );
}
