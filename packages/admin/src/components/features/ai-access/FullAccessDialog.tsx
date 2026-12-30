"use client";

/**
 * Asked before AI access is set to Full, the one level that lets agents
 * change what is live. Focus opens on Cancel, and the confirm answers only
 * after a moment (`useAnswersAfterAMoment`).
 *
 * @module components/features/ai-access/FullAccessDialog
 */
import type { JSX } from "react";

import {
  ConfirmQuestion,
  type ConfirmQuestionProps,
} from "@admin/components/shared/confirm-question";

import * as AI_ACCESS_WORDS from "./ai-access-words";
import { useAnswersAfterAMoment } from "./useAnswersAfterAMoment";

export function FullAccessDialog({
  onConfirm,
  ...asked
}: Pick<
  ConfirmQuestionProps,
  "onConfirm" | "onClose" | "returnFocus"
>): JSX.Element {
  const mayAnswer = useAnswersAfterAMoment();
  return (
    <ConfirmQuestion
      {...asked}
      title={AI_ACCESS_WORDS.fullTitle}
      confirm={AI_ACCESS_WORDS.fullConfirm}
      onConfirm={() => {
        if (mayAnswer()) onConfirm();
      }}
    >
      {AI_ACCESS_WORDS.fullBody}
    </ConfirmQuestion>
  );
}
