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
  SetupStepKind,
  SkippableSetupStepKind,
} from "nextly/config";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import { DASHBOARD_LAYOUT_KEY } from "@admin/hooks/queries/useDashboardLayout";
import { protectedApi } from "@admin/lib/api/protectedApi";

import { stepLabel } from "./step-presentation";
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
 * What a change the reader made is waiting to be shown as: the step it was made to, and whether it
 * was skipped, restored or checked. Kept per admin session, outside the card: the card is drawn
 * again once its data is read after the change, and the card that made it is gone by then.
 */
interface PendingChange {
  kind: SetupStepKind;
  change: "skip" | "restore" | "check";
}

const pendingChanges = new WeakMap<QueryClient, PendingChange>();

/** Records a change to show once the card's next data shows it. */
export function expectChange(
  queryClient: QueryClient,
  change: PendingChange
): void {
  pendingChanges.set(queryClient, change);
}

/**
 * Forgets `change`, which failed, so a later read moves no focus over it. Only that change: a
 * newer one recorded since, such as a storage check that passed meanwhile, keeps its focus and
 * its words.
 */
function forgetChange(queryClient: QueryClient, change: PendingChange): void {
  if (pendingChanges.get(queryClient) === change) {
    pendingChanges.delete(queryClient);
  }
}

/** The first control in `line` that is not its Skip or Restore and can take focus. */
function ownControl(line: Element | null): HTMLElement | null {
  if (line === null) return null;
  for (const control of line.querySelectorAll<HTMLElement>("button, a[href]")) {
    const name = control.getAttribute("aria-label") ?? "";
    if (/^(Skip|Restore):/.test(name)) continue;
    if (
      control.hasAttribute("disabled") ||
      control.getAttribute("aria-disabled") === "true"
    ) {
      continue;
    }
    return control;
  }
  return null;
}

/** The control in `line` named `word` ("Skip" or "Restore"). */
function namedControl(line: Element | null, word: string): HTMLElement | null {
  return (
    line?.querySelector<HTMLElement>(`button[aria-label^="${word}:"]`) ?? null
  );
}

/**
 * Whether the steps drawn now show `pending` as done. A step gone from a known answer shows any
 * change: it landed, and what is drawn will not bring the step back to show it otherwise.
 */
function shows(step: SetupStep | undefined, pending: PendingChange): boolean {
  if (step === undefined) return true;
  switch (pending.change) {
    case "skip":
      return step.status === "skipped";
    case "restore":
      return step.status === "open";
    case "check":
      return step.status === "done";
  }
}

/**
 * What focus and the card's live region are given once a change shows. `awaitsAllSet`: focus
 * belongs on "You're all set", which is not drawn yet (it is drawn once the host records it), so
 * the change is kept for the "You're all set" view to move focus and say it when it mounts.
 */
interface Shown {
  focus: HTMLElement | null;
  announce: string;
  awaitsAllSet?: true;
}

/** The next open step after `at`, round from the start, with its own control. */
function nextOpen(
  root: HTMLElement,
  steps: readonly SetupStep[],
  at: number
): { step: SetupStep; control: HTMLElement } | undefined {
  const after = [...steps.slice(at + 1), ...steps.slice(0, Math.max(at, 0))];
  for (const step of after) {
    if (step.status !== "open") continue;
    const control = ownControl(
      root.querySelector(`[data-setup-step="${step.kind}"]`)
    );
    if (control !== null) return { step, control };
  }
  return undefined;
}

/**
 * Where focus goes after a Restore: the restored step's own button; or, when the step is gone
 * from this read (its last Single removed, say), the first open step still drawn, or "You're
 * all set".
 */
function restoredFocus(
  root: HTMLElement,
  steps: readonly SetupStep[],
  line: Element | null,
  allSet: HTMLElement | null
): HTMLElement | null {
  if (line === null) return nextOpen(root, steps, -1)?.control ?? allSet;
  return ownControl(line) ?? namedControl(line, "Skip");
}

/** Where focus goes and what is said, once `pending` shows in `steps`. */
function shownChange(
  root: HTMLElement,
  steps: readonly SetupStep[],
  pending: PendingChange
): Shown {
  const at = steps.findIndex(step => step.kind === pending.kind);
  // Named by its kind: the step may be gone from the read that shows the change.
  const label = stepLabel(pending.kind);
  const line = root.querySelector(`[data-setup-step="${pending.kind}"]`);
  const allSet = root.querySelector<HTMLElement>("[data-setup-all-set-title]");
  if (pending.change === "restore") {
    return {
      focus: restoredFocus(root, steps, line, allSet),
      announce: `${label} restored.`,
    };
  }
  const said =
    pending.change === "skip" ? `${label} skipped.` : "Image storage works.";
  // "Pick a style" has no button of its own: focus stays on its line, on its Restore.
  if (pending.change === "skip" && pending.kind === "style") {
    return { focus: namedControl(line, "Restore") ?? allSet, announce: said };
  }
  const next = nextOpen(root, steps, at);
  if (next === undefined) {
    return allSet === null
      ? { focus: null, announce: said, awaitsAllSet: true }
      : { focus: allSet, announce: said };
  }
  const nextLabel = stepLabel(next.step.kind);
  return { focus: next.control, announce: `${said} Next: ${nextLabel}.` };
}

/**
 * Once the steps drawn show the reader's last change, moves focus and says it, once:
 * - after a Skip, or a storage check that passed, to the next open step's own button, or to
 *   "You're all set" when none is left: never onto another Skip, so a second Enter cannot skip a
 *   second step ("Pick a style", with no button of its own, keeps focus on its Restore);
 * - after a Restore, to the restored step's own button, or, when the step is gone from the
 *   read, to the first open step still drawn.
 *
 * Answers the ref the card's root takes, and the words its live region says.
 */
export function useFocusAfterChange(steps: readonly SetupStep[] | undefined): {
  container: RefObject<HTMLDivElement | null>;
  announcement: string;
} {
  const queryClient = useQueryClient();
  const container = useRef<HTMLDivElement | null>(null);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    const pending = pendingChanges.get(queryClient);
    const root = container.current;
    // Steps not known yet show nothing, gone or not: the change waits for a known answer.
    if (pending === undefined || root === null || steps === undefined) return;
    if (
      !shows(
        steps.find(step => step.kind === pending.kind),
        pending
      )
    )
      return;
    const { focus, announce, awaitsAllSet } = shownChange(root, steps, pending);
    // Kept until "You're all set" is drawn: its own view runs this hook as it mounts.
    if (awaitsAllSet) return;
    pendingChanges.delete(queryClient);
    focus?.focus();
    // Said after the card is drawn, so the live region already exists when its words change.
    setAnnouncement(announce);
  }, [queryClient, steps]);
  return { container, announcement };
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
      const change: PendingChange = {
        kind,
        change: skipped ? "skip" : "restore",
      };
      expectChange(queryClient, change);
      mutate(
        { skip: { kind, skipped } },
        // A skip or restore that failed shows nothing: no focus moves over it on a later read.
        { onError: () => forgetChange(queryClient, change) }
      );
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
