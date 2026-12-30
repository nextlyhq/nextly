"use client";

/**
 * Code fetched for an answer of the held route, drawn once it arrives: the
 * held banner's view, fetched once the site is held, and the environment
 * mark's, fetched for any answer. Both are kept out of the shell every page
 * shares, which holds only the question.
 *
 * A fetch that fails is said in the console (`useRetryableModule`) and tried
 * again with each new count of the answer, once per count, never in a loop
 * of its own; until it arrives nothing is drawn.
 *
 * @module components/features/environments/LoadedWithAnswer
 */

import type React from "react";
import { useEffect, useRef } from "react";

import { useRetryableModule } from "@admin/hooks/useRetryableModule";
import type { RetryableModule } from "@admin/lib/retryable-module";

/** `children` drawn with the module's value, once it has arrived. */
export function LoadedWithAnswer<T>({
  module,
  what,
  countedAt,
  waiting = null,
  children,
}: {
  module: RetryableModule<T>;
  /** What failed, as the console says it: "The held banner's code". */
  what: string;
  /** When the answer was last counted (`dataUpdatedAt`). */
  countedAt: number;
  /** Drawn while the module is on its way, and not once fetching it failed. */
  waiting?: React.ReactNode;
  children: (value: T) => React.ReactNode;
}): React.ReactNode {
  const { state, retry } = useRetryableModule(module, what);
  const triedAt = useRef(countedAt);
  useEffect(() => {
    if (state.status !== "error" || triedAt.current === countedAt) return;
    triedAt.current = countedAt;
    retry();
  }, [state.status, countedAt, retry]);
  if (state.status === "ok") return children(state.value);
  return state.status === "loading" ? waiting : null;
}
