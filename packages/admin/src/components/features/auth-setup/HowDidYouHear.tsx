"use client";

/**
 * "How did you hear about Nextly?" on the first-admin screen, under the
 * usage data switch: ten answers drawn as chips, none chosen, optional. A
 * chip is a radio, so the answers read as one choice to a screen reader and
 * arrow keys move between them; choosing the chosen one again, or "Clear
 * answer", leaves it unanswered. The screen shows it only while usage data
 * is shared, since its answer goes only with the first-admin usage event.
 *
 * @module components/features/auth-setup/HowDidYouHear
 */

import { useRef, type JSX } from "react";

/**
 * The answers, each with the value the server's usage-data catalog spells it
 * as. The server validates the value against that catalog and refuses the
 * whole setup over one it does not list, so the two lists are held together
 * by this screen's test.
 */
const HEARD_FROM_ANSWERS = [
  { value: "search", label: "Search" },
  { value: "friend", label: "A friend" },
  { value: "youtube", label: "YouTube" },
  { value: "x", label: "X" },
  { value: "reddit", label: "Reddit" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "github", label: "GitHub" },
  { value: "hacker_news", label: "Hacker News" },
  { value: "ai_assistant", label: "An AI assistant suggested it" },
  { value: "other", label: "Other" },
] as const;

export type HeardFromAnswer = (typeof HEARD_FROM_ANSWERS)[number]["value"];

export function HowDidYouHear({
  answer,
  onAnswerChange,
}: {
  answer: HeardFromAnswer | null;
  onAnswerChange: (answer: HeardFromAnswer | null) => void;
}): JSX.Element {
  const firstAnswer = useRef<HTMLInputElement>(null);
  return (
    <fieldset className="m-0 grid min-w-0 gap-3 border-0 p-0">
      <legend className="mb-3 p-0 text-sm font-medium leading-5 text-foreground">
        How did you hear about Nextly?{" "}
        <span className="font-normal text-muted-foreground">(optional)</span>
      </legend>
      <div className="flex flex-wrap gap-2">
        {HEARD_FROM_ANSWERS.map(({ value, label }, index) => (
          <label key={value} className="group relative inline-flex">
            <input
              ref={index === 0 ? firstAnswer : undefined}
              type="radio"
              name="heardFrom"
              value={value}
              checked={answer === value}
              // A click on the chosen chip unchooses it: a radio alone cannot
              // be unchecked, and the question is optional. `onChange` does
              // not fire for a radio already checked, so the click decides.
              onClick={() => {
                if (answer === value) onAnswerChange(null);
              }}
              onChange={() => onAnswerChange(value)}
              className="peer absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0"
            />
            <span className="inline-flex h-9 items-center whitespace-nowrap rounded-[7px] border border-control-border bg-card px-3 text-[13px] font-medium text-foreground transition-colors duration-150 group-hover:bg-primary/5 peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-focus-visible:[outline-style:solid]">
              {label}
            </span>
          </label>
        ))}
      </div>
      {answer === null ? null : (
        <button
          type="button"
          // Focus goes back to the first answer, where the keyboard can
          // choose again, rather than to the page once the link is gone.
          onClick={() => {
            onAnswerChange(null);
            firstAnswer.current?.focus();
          }}
          className="justify-self-start border-0 bg-transparent p-0 text-[12.5px] text-muted-foreground underline underline-offset-[3px]"
        >
          Clear answer
        </button>
      )}
    </fieldset>
  );
}
