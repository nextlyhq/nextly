"use client";

/**
 * The questions before a connection, or all of them, are revoked. "Revoke
 * all" counts what it would end when it is asked, and ends exactly that: when
 * something was connected or ended meanwhile, the server refuses, and the
 * question stays open with the new numbers.
 *
 * @module components/features/connected/RevokeDialogs
 */
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@nextlyhq/ui";
import { useEffect, useRef, useState, type JSX, type ReactNode } from "react";

import { useAnswersAfterAMoment } from "@admin/components/features/ai-access/useAnswersAfterAMoment";
import { toast } from "@admin/components/ui/toaster";
import {
  useConnectionsEnding,
  useEndAllConnections,
  useEndConnection,
} from "@admin/hooks/queries/useConnected";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import type {
  Connection,
  ConnectionScope,
  ConnectionSource,
} from "@admin/services/connectedApi";

import {
  CONNECTED_WORDS,
  endingLines,
  nameOf,
  revokeOneLines,
} from "./connected-words";

interface QuestionProps {
  title: string;
  confirm: string;
  /** What it says: nothing to confirm while this is still being read. */
  children: ReactNode;
  error: Error | null;
  /** Reads again what it couldn't say, where that is what failed. */
  onRetry?: (() => void) | undefined;
  busy: boolean;
  ready: boolean;
  onConfirm: () => void;
  onClose: () => void;
  returnFocus: () => void;
}

/** One question with its Cancel and its red confirm. */
function Question({
  title,
  confirm,
  children,
  error,
  onRetry,
  busy,
  ready,
  onConfirm,
  onClose,
  returnFocus,
}: QuestionProps): JSX.Element {
  const mayAnswer = useAnswersAfterAMoment();
  return (
    <AlertDialog
      open
      onOpenChange={open => {
        if (!open && !busy) onClose();
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={event => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="flex flex-col gap-2">{children}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error === null ? null : (
          <p role="alert" className="text-sm text-danger-text">
            {CONNECTED_WORDS.notRevoked}{" "}
            {apiErrorMessage(error, "Try again in a moment.")}
          </p>
        )}
        {onRetry === undefined ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="sm:justify-self-start"
            onClick={onRetry}
          >
            {CONNECTED_WORDS.retry}
          </Button>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>
            {CONNECTED_WORDS.cancel}
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={busy || !ready}
            onClick={() => {
              if (mayAnswer()) onConfirm();
            }}
          >
            {busy ? CONNECTED_WORDS.revoking : confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface AskedProps {
  onClose: () => void;
  returnFocus: () => void;
}

/** Before one connection, with what works through it, is revoked. */
export function RevokeOneDialog({
  connection,
  onClose,
  returnFocus,
}: AskedProps & { connection: Connection }): JSX.Element {
  const end = useEndConnection();
  return (
    <Question
      title={`Revoke ${nameOf(connection)}?`}
      confirm={CONNECTED_WORDS.revoke}
      error={end.error}
      busy={end.isPending}
      ready
      onConfirm={() =>
        end.mutate(connection, {
          onSuccess: message => {
            toast.success(message);
            onClose();
          },
        })
      }
      onClose={onClose}
      returnFocus={returnFocus}
    >
      <p>{revokeOneLines(connection)}</p>
    </Question>
  );
}

/**
 * Before everything, or everything of one's own, is revoked. The question's
 * words, its numbers and what is ended are all of the scope it was opened
 * with. Where the page comes to show another one, it closes: a question is
 * never re-worded under its confirm.
 */
export function RevokeAllDialog({
  sources,
  scope,
  onClose,
  returnFocus,
}: AskedProps & {
  sources: readonly ConnectionSource[];
  /** Whose connections the page shows. */
  scope: ConnectionScope;
}): JSX.Element | null {
  const [of] = useState(scope);
  const ending = useConnectionsEnding(of);
  const end = useEndAllConnections();
  // While an end is on its way its own answer closes the question.
  const outdated = of !== scope && !end.isPending && !end.isSuccess;
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!outdated) return;
    toast.error(CONNECTED_WORDS.scopeChanged);
    close.current();
  }, [outdated]);
  if (outdated) return null;

  // Counted for this question: an answer kept from the one before is not it,
  // nor is one kept because counting again failed.
  const counted = ending.isFetching || ending.isError ? undefined : ending.data;
  const lines = counted === undefined ? [] : endingLines(sources, counted);
  const some = counted !== undefined && counted.ends.length > 0;
  return (
    <Question
      title={
        of === "everybody"
          ? CONNECTED_WORDS.askAllTitle
          : CONNECTED_WORDS.askMineTitle
      }
      confirm={
        of === "everybody"
          ? CONNECTED_WORDS.revokeAll
          : CONNECTED_WORDS.revokeAllMine
      }
      // With no new numbers, why there are none is what there is to say.
      error={ending.error ?? end.error}
      onRetry={ending.isError ? () => void ending.refetch() : undefined}
      busy={end.isPending}
      ready={some}
      onConfirm={() => {
        if (counted === undefined) return;
        end.mutate(
          { of, version: counted.version },
          {
            onSuccess: message => {
              toast.success(message);
              onClose();
            },
          }
        );
      }}
      onClose={onClose}
      returnFocus={returnFocus}
    >
      {ending.isFetching ? (
        <p role="status">{CONNECTED_WORDS.counting}</p>
      ) : (
        <>
          {lines.map(line => (
            <p key={line}>{line}</p>
          ))}
        </>
      )}
    </Question>
  );
}
