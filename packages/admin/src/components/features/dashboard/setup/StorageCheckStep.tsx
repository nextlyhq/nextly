"use client";

/**
 * "Check image storage" inside the setup card: its Check button on the line, the check's state in
 * the line's hint, and under the hint, where there is something to fix, a panel saying how:
 *
 * - offered: Check, which writes a small file through the storage, reads it back and deletes it
 *   (`PUT /api/dashboard/setup` with `check: "storage"`); a success ticks the step for the site;
 * - checking: "Checking…", and no Skip while it runs; the button keeps focus (`aria-disabled`);
 * - passed: the step is ticked on the card's next read, focus moves to the next open step and
 *   "Image storage works." is said;
 * - failed: what is missing in the hint ("BLOB_READ_WRITE_TOKEN is not set"), or where the check
 *   stopped, said as an alert; a panel with where to add it, Copy name and Storage guide, or, with
 *   nothing to name, what to check and Storage guide; Check again on the line. No value is ever
 *   shown: the server answers with names only;
 * - on Vercel with the project's folder: no check, and a warning that images there are lost on
 *   every deploy, with Storage guide.
 *
 * @module components/features/dashboard/setup/StorageCheckStep
 */

import { Button } from "@nextlyhq/ui";
import { useQueryClient } from "@tanstack/react-query";
import type { SetupStep } from "nextly/config";
import type React from "react";
import { useCallback, useState } from "react";

import { AlertTriangle, Copy, ExternalLink } from "@admin/components/icons";
import { protectedApi } from "@admin/lib/api/protectedApi";
import { cn } from "@admin/lib/utils";

import { STEP_BUTTON, STEP_GHOST_BUTTON } from "./step-buttons";
import { expectChange } from "./useSetupState";

/** The storage guide in the docs. */
export const STORAGE_GUIDE_URL =
  "https://nextlyhq.com/docs/guides/media-storage";

/** The check's step, as the host answers it. */
type StorageStep = Extract<SetupStep, { kind: "storage" }>;

/** Where a failed check stopped, and the variables the storage reads that are not set. */
interface CheckFailure {
  stage: "write" | "read" | "delete";
  missing: string[];
}

/** Where this reader's check stands on the card. */
export type StorageCheck =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "failed"; failure: CheckFailure }
  /** The request itself failed: nothing was learnt of the storage. */
  | { kind: "unsent" };

/** What the card holds of the check: where it stands, how to run it, and what it says. */
export interface StorageCheckState {
  check: StorageCheck;
  run: () => void;
  /** What the card's live region says of the check while it runs. */
  said: string | undefined;
  /** What a failed check says as an alert. */
  alert: string | undefined;
}

/** The route's answer to a check: success, or where it stopped and what is missing. */
interface CheckAnswer {
  item?: {
    check?: { ok: true } | ({ ok: false } & CheckFailure);
  };
}

/**
 * The check, run from the card. A success asks for the card's data again (`refresh`), which
 * answers the step ticked; a failure stays on the line until the next check.
 */
export function useStorageCheck(refresh: () => void): StorageCheckState {
  const queryClient = useQueryClient();
  const [check, setCheck] = useState<StorageCheck>({ kind: "idle" });
  const run = useCallback(() => {
    setCheck({ kind: "checking" });
    protectedApi
      .put<CheckAnswer>("/dashboard/setup", { check: "storage" })
      .then(answer => {
        const outcome = answer?.item?.check;
        if (outcome?.ok === true) {
          // Focus and "Image storage works." follow once the card's next read ticks the step.
          expectChange(queryClient, { kind: "storage", change: "check" });
          setCheck({ kind: "idle" });
          refresh();
          return;
        }
        setCheck(
          outcome === undefined
            ? { kind: "unsent" }
            : {
                kind: "failed",
                failure: { stage: outcome.stage, missing: outcome.missing },
              }
        );
      })
      .catch(() => setCheck({ kind: "unsent" }));
  }, [queryClient, refresh]);
  const hint = storageHint(check);
  return {
    check,
    run,
    said: check.kind === "checking" ? "Checking image storage…" : undefined,
    alert:
      check.kind === "failed" || check.kind === "unsent"
        ? `Check image storage: ${hint?.words ?? ""}`
        : undefined,
  };
}

/** `A`, `A and B`, `A, B and C`. */
function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What a failure says in the line's hint: what is missing, or where the check stopped. */
function failureWords({ stage, missing }: CheckFailure): string {
  if (missing.length > 0) {
    return `${listed(missing)} ${missing.length === 1 ? "is" : "are"} not set`;
  }
  switch (stage) {
    case "write":
      return "Couldn't write a test file";
    case "read":
      return "Couldn't read the test file back";
    case "delete":
      return "Couldn't delete the test file";
  }
}

/** The step's hint while the check runs or after it failed; `undefined` for the step's own words. */
export function storageHint(
  check: StorageCheck
): { words: string; failed: boolean } | undefined {
  switch (check.kind) {
    case "checking":
      return { words: "Checking…", failed: false };
    case "failed":
      return { words: failureWords(check.failure), failed: true };
    case "unsent":
      return { words: "The check could not be run. Try again.", failed: true };
    case "idle":
      return undefined;
  }
}

/** Whether Skip is withheld from the step: while a check runs, as its outcome is on the way. */
export function storageBusy(check: StorageCheck): boolean {
  return check.kind === "checking";
}

/** The step's button on its line: Check, Checking… or Check again. None where no check can help. */
export function StorageCheckActions({
  step,
  storage,
  label,
}: {
  step: StorageStep;
  storage: StorageCheckState;
  label: string;
}): React.ReactNode {
  if (step.status !== "open" || step.lostOnDeploy) return null;
  const { check, run } = storage;
  const checking = check.kind === "checking";
  const words = checking
    ? "Checking…"
    : check.kind === "idle"
      ? "Check"
      : "Check again";
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={STEP_BUTTON}
      onClick={() => {
        // Kept focusable while the check runs, so focus is not dropped: pressing it then does nothing.
        if (!checking) run();
      }}
      aria-disabled={checking}
      aria-label={`${words}: ${label}`}
    >
      {words}
    </Button>
  );
}

/** A link to the storage guide, opened beside the admin. */
function StorageGuide({ quiet, label }: { quiet: boolean; label: string }) {
  return (
    <Button
      asChild
      variant={quiet ? "ghost" : "outline"}
      size="sm"
      className={cn(quiet ? STEP_GHOST_BUTTON : STEP_BUTTON, "gap-1.5")}
    >
      <a
        href={STORAGE_GUIDE_URL}
        target="_blank"
        rel="noreferrer"
        aria-label={`Storage guide: ${label}`}
      >
        <ExternalLink className="size-3.5" aria-hidden="true" />
        Storage guide
      </a>
    </Button>
  );
}

/** Copies the missing variables' names, never a value: the card is never told one. */
function CopyNames({ names, label }: { names: string[]; label: string }) {
  // "Copied" only once the clipboard took the names; "Couldn't copy" when it refused, and the
  // names stay in the hint to copy by hand.
  const [copied, setCopied] = useState<"no" | "yes" | "refused">("no");
  const words =
    copied === "yes"
      ? "Copied"
      : copied === "refused"
        ? "Couldn't copy"
        : names.length === 1
          ? "Copy name"
          : "Copy names";
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn(STEP_GHOST_BUTTON, "gap-1.5")}
      aria-label={`${words}: ${label}`}
      onClick={() => {
        const clipboard = navigator.clipboard as Clipboard | undefined;
        if (clipboard === undefined) {
          setCopied("refused");
          return;
        }
        clipboard.writeText(names.join("\n")).then(
          () => setCopied("yes"),
          () => setCopied("refused")
        );
      }}
    >
      <Copy className="size-3.5" aria-hidden="true" />
      {words}
    </Button>
  );
}

/** Where to add a missing variable: in the Vercel project for Vercel Blob, else the site's environment. */
function whereToAdd(step: StorageStep, count: number): string {
  const it = count === 1 ? "it" : "them";
  const value = count === 1 ? "Its value is" : "Their values are";
  return step.storage === "Vercel Blob"
    ? `Add ${it} in your Vercel project under Settings → Environment Variables, then redeploy. ${value} never shown here.`
    : `Add ${it} to the site's environment variables, then restart or redeploy the site. ${value} never shown here.`;
}

/** The panel under the step's hint: the fix for a failed check, or the Vercel warning. */
export function StorageCheckPanel({
  step,
  storage,
  label,
}: {
  step: StorageStep;
  storage: StorageCheckState;
  label: string;
}): React.ReactNode {
  if (step.status !== "open") return null;
  const panel =
    "mt-2 grid gap-1.5 rounded-lg border border-border px-3 py-2.5 text-[12.5px] text-muted-foreground";
  if (step.lostOnDeploy) {
    return (
      <div className={panel} data-setup-storage-panel="warning">
        <p className="flex gap-2 font-medium text-foreground">
          <AlertTriangle
            className="mt-0.5 size-3.5 shrink-0 text-warning-text"
            aria-hidden="true"
          />
          On Vercel, images in the project folder are lost on every deploy. Use
          Vercel Blob or another storage that keeps files.
        </p>
        <span className="flex flex-wrap items-center gap-1.5">
          <StorageGuide quiet={false} label={label} />
        </span>
      </div>
    );
  }
  const { check } = storage;
  if (check.kind !== "failed") return null;
  const { missing } = check.failure;
  if (missing.length === 0) {
    return (
      <div className={panel} data-setup-storage-panel="fix">
        <p>
          Check the storage&apos;s keys and access in the site&apos;s settings,
          then check again. The reason is in the server log.
        </p>
        <span className="flex flex-wrap items-center gap-1.5">
          <StorageGuide quiet label={label} />
        </span>
      </div>
    );
  }
  return (
    <div className={panel} data-setup-storage-panel="fix">
      <p>{whereToAdd(step, missing.length)}</p>
      <span className="flex flex-wrap items-center gap-1.5">
        <CopyNames names={missing} label={label} />
        <StorageGuide quiet label={label} />
      </span>
    </div>
  );
}
