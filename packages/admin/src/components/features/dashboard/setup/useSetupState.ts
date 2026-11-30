"use client";

/**
 * What the setup card writes for its reader: hidden once it says "You're all
 * set", and a skippable step skipped or restored.
 *
 * Kept on the server per reader (`/api/dashboard/setup`), so it follows them
 * across devices, and never in the layout, whose row means "arranged". Each
 * write asks again for what it changes: the card's own data after a skip, and
 * the layout after a dismissal, whose read then leaves the card
 * out (its `shows` says no). A retirement asks for nothing: the card already
 * says "You're all set", and the next layout read leaves it out.
 *
 * @module components/features/dashboard/setup/useSetupState
 */

import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  SampleRoute,
  SetupStep,
  SkippableSetupStepKind,
} from "nextly/config";
import { useCallback, useEffect, useRef, type RefObject } from "react";

import { DASHBOARD_LAYOUT_KEY } from "@admin/hooks/queries/useDashboardLayout";
import { protectedApi } from "@admin/lib/api/protectedApi";

import { DASHBOARD_SETUP_KEY } from "./useSetupResume";

const SETUP_PATH = "/dashboard/setup";

/** One change, as the route takes it. */
type SetupChange =
  | { dismissed: boolean }
  | { skip: { kind: SkippableSetupStepKind; skipped: boolean } }
  | { retire: SampleRoute };

/** Runs when the write it was handed to fails, so the card can undo what it drew ahead of it. */
type OnFailed = (error: Error) => void;

/** What to do once a write lands, or once it fails. */
interface WriteOutcome {
  onDone?: () => void;
  onFailed?: OnFailed;
}

export interface SetupStateWrite {
  dismiss: () => void;
  setSkipped: (kind: SkippableSetupStepKind, skipped: boolean) => void;
  /**
   * Asks the host to record "You're all set" over the steps this card draws,
   * with what the project's sample-content route said: only the admin can ask
   * it. The host judges the steps again and records only what it finds done.
   * `onDone` runs once it is recorded; `onFailed` when it is not, with why:
   * a 409 when the host finds a step open and records nothing.
   */
  retire: (route: SampleRoute, outcome?: WriteOutcome) => void;
  isWriting: boolean;
  /** The last write that failed, said in words; cleared by the next write. */
  failed: string | undefined;
  /**
   * Forgets the last write's failure, so it is not said: for a write the reader did not make,
   * such as the card's own request to record "You're all set", which the host may refuse.
   */
  clearFailure: () => void;
}

/**
 * The step each admin session last skipped, until focus has moved on from it. Kept outside the
 * card: the card is drawn again once its data is read after the skip, and the card that asked is
 * gone by then.
 */
const skippedLast = new WeakMap<QueryClient, SkippableSetupStepKind>();

/** The first control in `line` that is not its Skip or Restore and can take focus. */
function ownControl(line: Element | null): HTMLElement | null {
  if (line === null) return null;
  for (const control of line.querySelectorAll<HTMLElement>("button, a[href]")) {
    const name = control.getAttribute("aria-label") ?? "";
    if (/^(Skip|Restore):/.test(name)) continue;
    if (control.hasAttribute("disabled")) continue;
    return control;
  }
  return null;
}

/**
 * After a Skip, moves focus to the next open step's own button, or to "You're all set" when none
 * is left: never onto another Skip, so a second Enter cannot skip a second step. Waits until the
 * steps drawn show the skip, and moves focus once.
 */
export function useFocusAfterSkip(
  steps: readonly SetupStep[]
): RefObject<HTMLDivElement | null> {
  const queryClient = useQueryClient();
  const container = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const kind = skippedLast.get(queryClient);
    const root = container.current;
    if (kind === undefined || root === null) return;
    const at = steps.findIndex(step => step.kind === kind);
    if (at === -1 || steps[at]?.status !== "skipped") return;
    skippedLast.delete(queryClient);
    const after = [...steps.slice(at + 1), ...steps.slice(0, at)];
    for (const step of after) {
      if (step.status !== "open") continue;
      const control = ownControl(
        root.querySelector(`[data-setup-step="${step.kind}"]`)
      );
      if (control !== null) {
        control.focus();
        return;
      }
    }
    root.querySelector<HTMLElement>("[data-setup-all-set-title]")?.focus();
  }, [queryClient, steps]);
  return container;
}

/**
 * The card's writes. `refresh` asks for the card's data again: the frame's own
 * retry, which re-runs its `load`.
 */
export function useSetupState(refresh: () => void): SetupStateWrite {
  const queryClient = useQueryClient();
  const mutation = useMutation<unknown, Error, SetupChange>({
    mutationFn: change => protectedApi.put(SETUP_PATH, change),
    onSuccess: (_answer, change) => {
      if ("retire" in change) return;
      if ("dismissed" in change) {
        void queryClient.invalidateQueries({ queryKey: DASHBOARD_LAYOUT_KEY });
        // The header's "Resume setup" is offered from this answer.
        void queryClient.invalidateQueries({ queryKey: DASHBOARD_SETUP_KEY });
        return;
      }
      refresh();
    },
  });
  const { mutate } = mutation;
  // One change, with what to do once it lands or fails.
  const send = useCallback(
    (change: SetupChange, { onDone, onFailed }: WriteOutcome = {}) =>
      mutate(change, {
        ...(onDone === undefined ? {} : { onSuccess: () => onDone() }),
        ...(onFailed === undefined ? {} : { onError: onFailed }),
      }),
    [mutate]
  );
  const dismiss = useCallback(() => mutate({ dismissed: true }), [mutate]);
  const setSkipped = useCallback(
    (kind: SkippableSetupStepKind, skipped: boolean) => {
      if (skipped) skippedLast.set(queryClient, kind);
      mutate({ skip: { kind, skipped } });
    },
    [mutate, queryClient]
  );
  const retire = useCallback(
    (route: SampleRoute, outcome?: WriteOutcome) =>
      send({ retire: route }, outcome),
    [send]
  );
  return {
    dismiss,
    setSkipped,
    retire,
    isWriting: mutation.isPending,
    clearFailure: mutation.reset,
    failed: mutation.isError
      ? "That change could not be saved. Try again."
      : undefined,
  };
}
