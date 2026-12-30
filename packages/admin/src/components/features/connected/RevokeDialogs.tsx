"use client";

/**
 * The questions before a connection, or all of them, are revoked. "Revoke
 * all" counts what it would end when it is asked, and ends exactly that: when
 * something was connected or ended meanwhile, the server refuses, and the
 * question stays open with the new numbers.
 *
 * @module components/features/connected/RevokeDialogs
 */
import { Button } from "@nextlyhq/ui";
import { useEffect, useRef, useState, type JSX } from "react";

import { useAnswersAfterAMoment } from "@admin/components/features/ai-access/useAnswersAfterAMoment";
import { ConfirmQuestion } from "@admin/components/shared/confirm-question";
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

import { endingLines, nameOf, revokeOneLines } from "./connected-words";
import * as CONNECTED_WORDS from "./connected-words";

interface AskedProps {
  onClose: () => void;
  returnFocus: () => void;
}

/** Why nothing was revoked, or undefined where nothing was refused. */
const refusal = (error: Error | null): string | undefined =>
  error === null
    ? undefined
    : `${CONNECTED_WORDS.notRevoked} ${apiErrorMessage(error, "Try again in a moment.")}`;

/** Before one connection, with what works through it, is revoked. */
export function RevokeOneDialog({
  connection,
  ...asked
}: AskedProps & { connection: Connection }): JSX.Element {
  const end = useEndConnection();
  const mayAnswer = useAnswersAfterAMoment();
  return (
    <ConfirmQuestion
      {...asked}
      title={`Revoke ${nameOf(connection)}?`}
      confirm={CONNECTED_WORDS.revoke}
      confirming={CONNECTED_WORDS.revoking}
      variant="destructive"
      error={refusal(end.error)}
      busy={end.isPending}
      onConfirm={() => {
        if (mayAnswer()) end.mutate(connection, revoked(asked.onClose));
      }}
    >
      {revokeOneLines(connection)}
    </ConfirmQuestion>
  );
}

/** Says what the server ended, and closes the question. */
const revoked = (
  onClose: () => void
): { onSuccess: (message: string) => void } => ({
  onSuccess: message => {
    toast.success(message);
    onClose();
  },
});

/** Closes a question the page has moved on from, and says why. */
const useClosesOnceOutdated = (
  outdated: boolean,
  onClose: () => void
): void => {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!outdated) return;
    toast.error(CONNECTED_WORDS.scopeChanged);
    close.current();
  }, [outdated]);
};

/**
 * Before everything, or everything of one's own, is revoked. The question's
 * words, its numbers and what is ended are all of the scope it was opened
 * with. Where the page comes to show another one, it closes: a question is
 * never re-worded under its confirm.
 */
export function RevokeAllDialog({
  sources,
  scope,
  ...asked
}: AskedProps & {
  sources: readonly ConnectionSource[];
  /** Whose connections the page shows. */
  scope: ConnectionScope;
}): JSX.Element | null {
  const [of] = useState(scope);
  const ending = useConnectionsEnding(of);
  const end = useEndAllConnections();
  const mayAnswer = useAnswersAfterAMoment();
  // While an end is on its way its own answer closes the question.
  const outdated = of !== scope && !end.isPending && !end.isSuccess;
  useClosesOnceOutdated(outdated, asked.onClose);
  if (outdated) return null;

  // Counted for this question: an answer kept from the one before is not it,
  // nor is one kept because counting again failed.
  const counted = ending.isFetching || ending.isError ? undefined : ending.data;
  const [title, confirm] =
    of === "everybody"
      ? [CONNECTED_WORDS.askAllTitle, CONNECTED_WORDS.revokeAll]
      : [CONNECTED_WORDS.askMineTitle, CONNECTED_WORDS.revokeAllMine];
  return (
    <ConfirmQuestion
      {...asked}
      title={title}
      bodyClassName="flex flex-col gap-2"
      confirm={confirm}
      confirming={CONNECTED_WORDS.revoking}
      variant="destructive"
      // With no new numbers, why there are none is what there is to say.
      error={refusal(ending.error ?? end.error)}
      after={
        ending.isError ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="sm:justify-self-start"
            onClick={() => void ending.refetch()}
          >
            {CONNECTED_WORDS.retry}
          </Button>
        ) : null
      }
      busy={end.isPending}
      ready={counted !== undefined && counted.ends.length > 0}
      onConfirm={() => {
        if (counted !== undefined && mayAnswer()) {
          end.mutate({ of, version: counted.version }, revoked(asked.onClose));
        }
      }}
    >
      {ending.isFetching ? (
        <p role="status">{CONNECTED_WORDS.counting}</p>
      ) : (
        counted !== undefined &&
        endingLines(sources, counted).map(line => <p key={line}>{line}</p>)
      )}
    </ConfirmQuestion>
  );
}
