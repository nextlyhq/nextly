"use client";

/**
 * Settings › AI › Access, "What agents may do": the site's AI access level,
 * and under it, for whoever manages AI access, who may connect AI apps, on a
 * site they can connect to. Where they can't any more, that setting is hidden
 * and the choice stored stays, in force again once they can.
 *
 * Someone who manages AI access chooses among the four levels, each saved at
 * once, Full after a question. Anyone else who may use the admin sees the
 * level and what it lets agents do. The level shown is always one the server
 * answered: until it has, and when it can't be read, the section says so
 * rather than showing a level.
 *
 * @module components/features/ai-access/AIAccessSection
 */
import { Button, FieldRow, FormSection } from "@nextlyhq/ui";
import { AI_ACCESS_LEVEL_LABELS, type AIAccessLevel } from "nextly/ai-contract";
import { useId, useRef, useState, type JSX } from "react";

import { ConnectedSection } from "@admin/components/features/connected/ConnectedSection";
import { AI_TURNED_OFF_LINE } from "@admin/components/layout/sidebar/lib/settings-nav";
import { toast } from "@admin/components/ui/toaster";
import {
  useAIAccess,
  useChangeAIAccess,
} from "@admin/hooks/queries/useAIAccess";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { apiErrorMessage, isApiError } from "@admin/lib/api/parseApiError";

import { AI_ACCESS_LEVEL_LINES } from "./ai-access-words";
import * as AI_ACCESS_WORDS from "./ai-access-words";
import { AIAccessLevels } from "./AIAccessLevels";
import { FullAccessDialog } from "./FullAccessDialog";
import { WhoMayConnect } from "./WhoMayConnect";

/** The permission that changes the level, as the server asks it. */
const MANAGE_AI_ACCESS = "manage-ai-access";

/** What the page says in place of the level while AI is turned off. */
export function AITurnedOff(): JSX.Element {
  return <p className="text-sm text-muted-foreground">{AI_TURNED_OFF_LINE}</p>;
}

export function AIAccessSection(): JSX.Element {
  const access = useAIAccess();
  const { hasPermission, isLoading } = useCurrentUserPermissions();
  const labelId = useId();

  if (access.isError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3">
        <p className="text-sm text-destructive">{AI_ACCESS_WORDS.loadFailed}</p>
        <Button
          type="button"
          variant="outline"
          onClick={() => void access.refetch()}
        >
          {AI_ACCESS_WORDS.retry}
        </Button>
      </div>
    );
  }
  if (access.data === undefined || isLoading) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {AI_ACCESS_WORDS.loading}
      </p>
    );
  }
  if (access.data.turnedOff) return <AITurnedOff />;

  const { level, aiAppsCanConnect } = access.data;
  const manages = hasPermission(MANAGE_AI_ACCESS);
  return (
    <div className="flex flex-col gap-8">
      <FormSection label={AI_ACCESS_WORDS.section}>
        <FieldRow
          aside={
            <>
              <span
                id={labelId}
                className="text-sm font-semibold text-foreground"
              >
                {AI_ACCESS_WORDS.label}
              </span>
              <span className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                {AI_ACCESS_WORDS.scope}
                {manages ? ` ${AI_ACCESS_WORDS.told}` : ""}
              </span>
            </>
          }
        >
          {manages ? (
            <LevelControl level={level} labelledBy={labelId} />
          ) : (
            <LevelShown level={level} />
          )}
        </FieldRow>
        {manages && aiAppsCanConnect === true ? <WhoMayConnect /> : null}
      </FormSection>
      <ConnectedSection accessOff={level === "off"} />
    </div>
  );
}

/** The level for a reader who may not change it. */
function LevelShown({ level }: { level: AIAccessLevel }): JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm font-medium text-foreground">
        {AI_ACCESS_LEVEL_LABELS[level]}
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {AI_ACCESS_LEVEL_LINES[level]}
      </p>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {AI_ACCESS_WORDS.readOnly}
      </p>
    </div>
  );
}

/** Whether the server itself turned the change down, rather than its answer being lost. */
const wasRefused = (error: Error): boolean =>
  isApiError(error) && error.status < 500;

/**
 * What became of the last change. The setting has been read again by then, so
 * a level other than the one it was changed from means a change was made:
 * somebody else's where the server says so, and either theirs or this one
 * where its answer was lost, so the page names the level and claims neither.
 */
function refusalOf(
  error: Error,
  from: AIAccessLevel,
  level: AIAccessLevel
): string {
  if (level !== from) {
    if (!wasRefused(error)) return AI_ACCESS_WORDS.unconfirmed(level);
    if (isApiError(error) && error.status === 409) {
      return AI_ACCESS_WORDS.overtaken(level);
    }
  }
  return `${AI_ACCESS_WORDS.notSaved} ${apiErrorMessage(error, "Try again in a moment.")}`;
}

/** The levels, saved as they are chosen, and what a refused change says. */
function LevelControl({
  level,
  labelledBy,
}: {
  level: AIAccessLevel;
  labelledBy: string;
}): JSX.Element {
  const change = useChangeAIAccess();
  // The level Full was chosen at, while it is asked about. The level may be
  // read again behind the question, and the answer is about this one.
  const [fullFrom, setFullFrom] = useState<AIAccessLevel | null>(null);
  // Held from the choice itself: the mutation says it is pending only on the
  // next render, by when a second click could have sent a second change.
  const saving = useRef(false);
  const full = useRef<HTMLButtonElement>(null);
  const errorId = useId();

  function save(from: AIAccessLevel, to: AIAccessLevel): void {
    if (saving.current) return;
    saving.current = true;
    change.mutate(
      { from, to },
      {
        onSuccess: () =>
          toast.success(AI_ACCESS_WORDS.saved(to), {
            description: AI_ACCESS_WORDS.savedMore(from),
          }),
        onSettled: () => {
          saving.current = false;
        },
      }
    );
  }

  function choose(to: AIAccessLevel): void {
    if (saving.current || to === level) return;
    if (to === "full") setFullFrom(level);
    else save(level, to);
  }

  return (
    <div className="flex flex-col gap-2">
      <AIAccessLevels
        // Shown as asked while the change is on its way.
        level={change.isPending ? change.variables.to : level}
        saving={change.isPending}
        onChoose={choose}
        labelledBy={labelledBy}
        errorId={change.isError ? errorId : undefined}
        fullRef={full}
      />
      {change.isError ? (
        <p id={errorId} role="alert" className="text-xs text-danger-text">
          {refusalOf(change.error, change.variables.from, level)}
        </p>
      ) : null}
      {fullFrom !== null ? (
        <FullAccessDialog
          onConfirm={() => {
            setFullFrom(null);
            save(fullFrom, "full");
          }}
          onClose={() => setFullFrom(null)}
          returnFocus={() => full.current?.focus()}
        />
      ) : null}
    </div>
  );
}
