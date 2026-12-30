"use client";

/**
 * The question before a job over many entries: how many there are, how many
 * cost nothing, what the rest is estimated to cost and which budgets that
 * uses. The estimate is asked for as the dialog opens, with nothing sent to a
 * model, and only Start begins the job, once, however often it is pressed.
 *
 * @module admin/client/BulkConfirm
 */
import {
  apiErrorMessage,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useId, useState, type JSX } from "react";

import {
  AI_PACKAGE,
  BULK_ROUTES,
  type JobDetail,
  type JobEstimate,
  type JobTarget,
  type JobTask,
} from "../contract";

import {
  budgetRows,
  estimateRows,
  needsPrice,
  overBudgetLine,
  things,
  type AIBulkWords,
  type EstimateRow,
} from "./bulk-words";
import { Refusal, WarningLine } from "./parts";
import { useSave } from "./use-save";
import { refusalOf } from "./writes";

/** @experimental What {@link AIBulkConfirm} is given. */
export interface AIBulkConfirmProps {
  readonly task: JobTask;
  readonly target: JobTarget;
  /** The entries to run it over, by id: at most 1,000. */
  readonly entries: readonly string[];
  readonly words: AIBulkWords;
  /** Told the job's id once it has started; the dialog closes itself. */
  readonly onStarted: (jobId: string) => void;
  readonly onClose: () => void;
}

/** What a job is asked to do, as its routes take it. */
type Asked = Pick<AIBulkConfirmProps, "task" | "target" | "entries">;

/** The estimate of a job, asked for once, and again on `again`. */
function useEstimate(asked: Asked): {
  estimate: JobEstimate | null;
  refused: string | null;
  again: () => void;
} {
  const [estimate, setEstimate] = useState<JobEstimate | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const over = new AbortController();
    writePluginRoute<JobEstimate>({
      plugin: AI_PACKAGE,
      path: BULK_ROUTES.estimate,
      body: asked,
      signal: over.signal,
    })
      .then(answer => {
        if (!over.signal.aborted) setEstimate(answer ?? null);
      })
      .catch((error: unknown) => {
        if (over.signal.aborted) return;
        setRefused(apiErrorMessage(error, "It couldn’t be estimated."));
      });
    return () => over.abort();
  }, [asked, round]);
  const again = () => {
    setEstimate(null);
    setRefused(null);
    setRound(each => each + 1);
  };
  return { estimate, refused, again };
}

/** Lines of a name and a value, the value under or beside its name as there is room. */
function Rows({ rows }: { rows: readonly EstimateRow[] }): JSX.Element {
  return (
    <dl className="divide-y divide-border rounded-lg border border-border text-sm">
      {rows.map(({ label, value, note, strong }) => (
        <div
          key={label}
          className={`flex flex-wrap justify-between gap-x-3 gap-y-0.5 px-3 py-2 ${
            strong ? "font-semibold" : ""
          }`}
        >
          <dt className="min-w-0 break-words text-foreground">{label}</dt>
          <dd className="ml-auto text-right tabular-nums text-foreground">
            {value}
            {note === undefined ? null : (
              <span className="font-normal text-muted-foreground">
                {" "}
                · {note}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The estimate, once it is here: what the job does and costs, and the budgets it uses. */
function Estimate({
  estimate,
  words,
}: {
  estimate: JobEstimate;
  words: AIBulkWords;
}): JSX.Element {
  const budgets = useId();
  const over = overBudgetLine(estimate, words);
  return (
    <>
      <Rows rows={estimateRows(estimate, words)} />
      <div role="group" aria-labelledby={budgets} className="grid gap-2">
        <p id={budgets} className="text-sm font-medium text-foreground">
          Budgets it uses
        </p>
        <Rows rows={budgetRows(estimate.budgets, words)} />
      </div>
      {over === null ? null : <WarningLine>{over}</WarningLine>}
      {needsPrice(estimate) ? (
        <WarningLine>
          A budget applies, so the model needs a price before this can start.
          Whoever manages the AI settings can give it one.
        </WarningLine>
      ) : null}
      <p className="text-sm text-muted-foreground">
        It runs in the background in small batches. If a budget runs out, it
        pauses. Cancel keeps what’s finished. A result takes the place of a
        suggestion already waiting for the same field, whoever it was made for.
      </p>
    </>
  );
}

/**
 * @experimental The question a feature's button opens before it starts one of
 * its AI tasks over many entries.
 */
export function AIBulkConfirm({
  task,
  target,
  entries,
  words,
  onStarted,
  onClose,
}: AIBulkConfirmProps): JSX.Element {
  // As they were when the dialog opened: what is shown is what is started.
  const [asked] = useState<Asked>({ task, target, entries });
  const { estimate, refused, again } = useEstimate(asked);
  const start = useSave(onClose);
  const blocked = estimate === null || needsPrice(estimate);
  const send = async (): Promise<string | null> => {
    try {
      const answer = await writePluginRoute<{ item: JobDetail }>({
        plugin: AI_PACKAGE,
        path: BULK_ROUTES.jobs,
        body: { ...asked, confirm: estimate?.confirm },
      });
      if (answer !== undefined) onStarted(answer.item.id);
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };
  const estimateAgain = () => {
    start.clear();
    again();
  };
  const count = new Set(asked.entries).size;
  return (
    <Dialog open onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>
            {words.ask} for {things(words, count)}?
          </DialogTitle>
          <DialogDescription>
            Results wait for review as suggestions. Nothing is published.
          </DialogDescription>
        </DialogHeader>
        {estimate === null && refused === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            Working out what it costs…
          </p>
        ) : null}
        {estimate === null ? null : (
          <Estimate estimate={estimate} words={words} />
        )}
        {refused === null && start.refused === null ? null : (
          <div className="grid justify-items-start gap-2">
            <Refusal>{refused ?? start.refused}</Refusal>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={estimateAgain}
            >
              Estimate again
            </Button>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            aria-disabled={blocked || start.saving || undefined}
            onClick={() => {
              if (!blocked) void start.run(send);
            }}
          >
            {start.saving ? "Starting…" : "Start"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
