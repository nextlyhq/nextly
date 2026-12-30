"use client";

/**
 * The four AI access levels to choose from, each with what it lets agents do.
 *
 * A choice is saved at once and emailed to every owner, so moving through the
 * levels must not choose them: the arrow keys move focus alone, and Space, a
 * click or a tap chooses. A radio group's arrow keys usually choose as they
 * move, which on the way from Off to Drafts would save Read only first.
 *
 * @module components/features/ai-access/AIAccessLevels
 */
import { RadioGroup, RadioGroupItem } from "@nextlyhq/ui";
import { AI_ACCESS_LEVEL_LABELS, AI_ACCESS_LEVELS } from "nextly/ai-contract";
import type { AIAccessLevel } from "nextly/ai-contract";
import { useId, type JSX, type KeyboardEvent, type Ref } from "react";

import { AI_ACCESS_LEVEL_LINES } from "./ai-access-words";
import * as AI_ACCESS_WORDS from "./ai-access-words";

/** How far each arrow key moves, as a radio group's do. */
const MOVES: Readonly<Record<string, 1 | -1>> = {
  ArrowDown: 1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
};

/**
 * Moves focus to the next or previous level, round the ends. Taken in the
 * capture phase and stopped there, so the group's own handling, which would
 * choose the level it moves to, never sees the key.
 */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const move = MOVES[event.key];
  if (move === undefined || event.altKey || event.ctrlKey || event.metaKey) {
    return;
  }
  const radios = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'),
  ];
  const at = radios.findIndex(radio => radio === document.activeElement);
  if (at === -1) return;
  event.preventDefault();
  event.stopPropagation();
  radios[(at + move + radios.length) % radios.length]?.focus();
}

export interface AIAccessLevelsProps {
  /** The level shown as chosen. */
  level: AIAccessLevel;
  /** A change is being saved: the levels keep focus and take no choice. */
  saving: boolean;
  onChoose: (level: AIAccessLevel) => void;
  /** The id of the group's visible label. */
  labelledBy: string;
  /** The id of what a refused change says, while one is shown. */
  errorId?: string;
  /** Full's radio, which focus returns to from the question it opens. */
  fullRef: Ref<HTMLButtonElement>;
}

export function AIAccessLevels({
  level,
  saving,
  onChoose,
  labelledBy,
  errorId,
  fullRef,
}: AIAccessLevelsProps): JSX.Element {
  const ids = useId();
  const keysId = `${ids}-keys`;
  const footId = `${ids}-foot`;
  return (
    <div className="flex flex-col gap-2">
      <RadioGroup
        value={level}
        onValueChange={value => {
          const next = AI_ACCESS_LEVELS.find(each => each === value);
          if (next !== undefined) onChoose(next);
        }}
        onKeyDownCapture={moveFocus}
        aria-labelledby={labelledBy}
        aria-describedby={[errorId, footId, keysId].filter(Boolean).join(" ")}
        aria-busy={saving}
      >
        {AI_ACCESS_LEVELS.map(each => (
          <label
            key={each}
            htmlFor={`${ids}-${each}`}
            className="grid cursor-pointer grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-2.5 gap-y-0.5 rounded-lg border border-border px-3 py-2.5 transition-colors hover:bg-accent/40 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:ring-1 has-[[data-state=checked]]:ring-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
          >
            <RadioGroupItem
              ref={each === "full" ? fullRef : undefined}
              id={`${ids}-${each}`}
              value={each}
              className="mt-0.5"
              aria-labelledby={`${ids}-${each}-name`}
              aria-describedby={`${ids}-${each}-line`}
            />
            <span
              id={`${ids}-${each}-name`}
              className="text-sm font-medium text-foreground"
            >
              {AI_ACCESS_LEVEL_LABELS[each]}
            </span>
            <span
              id={`${ids}-${each}-line`}
              className="col-start-2 text-xs leading-relaxed text-muted-foreground"
            >
              {AI_ACCESS_LEVEL_LINES[each]}
            </span>
          </label>
        ))}
      </RadioGroup>
      <p id={keysId} className="sr-only">
        {AI_ACCESS_WORDS.keys}
      </p>
      <p id={footId} className="text-xs leading-relaxed text-muted-foreground">
        {AI_ACCESS_WORDS.foot}
      </p>
    </div>
  );
}
