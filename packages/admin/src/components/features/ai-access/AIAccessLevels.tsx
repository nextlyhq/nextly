"use client";

/**
 * The four AI access levels to choose from, each with what it lets agents do.
 *
 * @module components/features/ai-access/AIAccessLevels
 */
import { AI_ACCESS_LEVEL_LABELS, AI_ACCESS_LEVELS } from "nextly/ai-contract";
import type { AIAccessLevel } from "nextly/ai-contract";
import { useId, type JSX, type Ref } from "react";

import { AI_ACCESS_LEVEL_LINES } from "./ai-access-words";
import * as AI_ACCESS_WORDS from "./ai-access-words";
import { SettingChoices } from "./SettingChoices";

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
  const footId = useId();
  return (
    <div className="flex flex-col gap-2">
      <SettingChoices
        choices={AI_ACCESS_LEVELS.map(each => ({
          value: each,
          name: AI_ACCESS_LEVEL_LABELS[each],
          line: AI_ACCESS_LEVEL_LINES[each],
          ...(each === "full" ? { radioRef: fullRef } : {}),
        }))}
        value={level}
        saving={saving}
        onChoose={onChoose}
        labelledBy={labelledBy}
        describedBy={[errorId, footId]}
        keys={AI_ACCESS_WORDS.keys}
      />
      <p id={footId} className="text-xs leading-relaxed text-muted-foreground">
        {AI_ACCESS_WORDS.foot}
      </p>
    </div>
  );
}
