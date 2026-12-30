"use client";

/**
 * For a question whose confirm can't be taken back: for a moment after it
 * opens, the confirm answers nothing and no press of the mouse moves the
 * focus. So neither a key held down nor the second click of a double click on
 * the control that opened it can confirm what was not read, or leave the next
 * key press to the confirm.
 *
 * @module components/features/ai-access/useAnswersAfterAMoment
 */
import { useEffect, useRef } from "react";

/** Longer than the second click of a double click takes to follow the first. */
export const CONFIRM_ANSWERS_AFTER_MS = 600;

/** Whether the question, open since its first render, may be confirmed now. */
export function useAnswersAfterAMoment(): () => boolean {
  const answers = useRef(false);
  useEffect(() => {
    // Wherever the second click lands, on the dialog or beside it.
    const keepFocus = (event: MouseEvent): void => event.preventDefault();
    const letFocusMove = (): void =>
      document.removeEventListener("mousedown", keepFocus, true);
    document.addEventListener("mousedown", keepFocus, true);
    const timer = setTimeout(() => {
      answers.current = true;
      letFocusMove();
    }, CONFIRM_ANSWERS_AFTER_MS);
    return () => {
      clearTimeout(timer);
      letFocusMove();
    };
  }, []);
  return () => answers.current;
}
