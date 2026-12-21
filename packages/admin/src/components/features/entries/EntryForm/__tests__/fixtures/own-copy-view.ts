/**
 * How a view that keeps its own copy hands unsaved work back as it closes,
 * the way the page builder does.
 */
import { useLayoutEffect, useRef } from "react";

export function useCommitOnUnmount(unsaved: boolean, commit: () => void): void {
  const latest = useRef({ unsaved, commit });
  latest.current = { unsaved, commit };
  useLayoutEffect(
    () => () => {
      if (latest.current.unsaved) latest.current.commit();
    },
    []
  );
}
