"use client";

/**
 * The queue's bar, as it is designed: the language being written and the
 * one it is written from, the filters with each one's count, and the place
 * kept for "Suggest all missing".
 *
 * The counts are the server's, from the first page of the run, counted over
 * the texts the reader may read. Where the server stopped counting short (a
 * cap on the documents it reads, or a source it could not read), a count is a
 * floor and is shown as one ("500+"); where the answer carries none, no
 * number is shown rather than one that was not counted.
 *
 * @module components/features/translations/queue/QueueBar
 */

import type { QueueCounts } from "nextly/translation-queue-states";
import type { JSX } from "react";

import type { TranslationLanguage } from "@admin/components/features/translations/page/TranslationFieldRow";
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@admin/components/ui";

import { countShown } from "./queue-counts";
import { QUEUE_WORK_LABELS, type QueueWork } from "./queue-params";
import { SuggestAllPlace } from "./QueueContext";

interface QueueBarProps {
  /** The languages the queue translates into, in the site's order. */
  languages: readonly TranslationLanguage[];
  /** The language being written. */
  active: string | undefined;
  /** The name of the language every text is translated from. */
  sourceLabel: string;
  work: QueueWork;
  /** The first page's counts; undefined where the answer carries none. */
  counts: QueueCounts | undefined;
  onLanguage: (code: string) => void;
  onWork: (work: QueueWork) => void;
}

export function QueueBar({
  languages,
  active,
  sourceLabel,
  work,
  counts,
  onLanguage,
  onWork,
}: QueueBarProps): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Translating
        </span>
        <Select value={active} onValueChange={onLanguage}>
          <SelectTrigger aria-label="Language" className="h-8 w-auto gap-2">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {languages.map(language => (
              <SelectItem key={language.code} value={language.code}>
                {language.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">
          from {sourceLabel}
        </span>
      </div>
      <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
        {QUEUE_WORK_LABELS.map(({ value, label }) => {
          const count =
            counts === undefined
              ? undefined
              : countShown(counts[value], counts.exact);
          return (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={value === work ? "default" : "outline"}
              aria-pressed={value === work}
              onClick={() => onWork(value)}
            >
              {label}
              {count === undefined ? null : (
                <>
                  {" "}
                  {/* Shown as the number ("500+" for a floor) and said in
                      words where they differ, so a screen reader never hears a
                      total that was not counted, and the name it hears still
                      holds the words on the button. */}
                  {count.text === count.spoken ? (
                    <span className="tabular-nums">{count.text}</span>
                  ) : (
                    <>
                      <span aria-hidden="true" className="tabular-nums">
                        {count.text}
                      </span>
                      <span className="sr-only">{count.spoken}</span>
                    </>
                  )}
                </>
              )}
            </Button>
          );
        })}
      </div>
      <SuggestAllPlace />
    </div>
  );
}
