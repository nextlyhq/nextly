"use client";

/**
 * A job over many entries, on the screen of the feature that started it: how
 * far it is and what it cost, why it paused and how it goes on, and at its end
 * what waits for review and what failed and why. Whoever may steer it cancels
 * and resumes it here.
 *
 * @module admin/client/BulkJob
 */
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  navigateTo,
  Progress,
} from "@nextlyhq/plugin-sdk/admin";
import { useId, useRef, useState, type JSX, type ReactNode } from "react";

import {
  BULK_ROUTES,
  USAGE_PAGE,
  type JobDetail,
  type JobTask,
  type JobView,
} from "../contract";

import {
  cancelWords,
  isLive,
  jobFigures,
  jobSaid,
  noRunnerWords,
  pausedOnBudget,
  type AIBulkWords,
  type JobLook,
} from "./bulk-words";
import { Announcer, Disclosure, Refusal, WarningLine } from "./parts";
import { useAIRead } from "./reads";
import { useBulkJob } from "./use-bulk-job";
import { useSave, type SaveAnswer } from "./use-save";
import { count, usd } from "./words";

const CARD: Readonly<Record<JobLook, string>> = {
  going: "border-border bg-card",
  attention: "border-warning-border bg-warning-surface",
  over: "border-border bg-card",
};

/** The mark beside a job's title; the words carry the meaning. */
const MARKS: Readonly<Record<JobLook, ReactNode>> = {
  going: <path d="M21 12a9 9 0 1 1-6.2-8.6" />,
  attention: (
    <>
      <path d="M6 4h4v16H6z" />
      <path d="M14 4h4v16h-4z" />
    </>
  ),
  over: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
};

function Mark({ look }: { look: JobLook }): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`mt-0.5 h-4 w-4 shrink-0 ${
        look === "going" ? "motion-safe:animate-spin" : ""
      }`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {MARKS[look]}
    </svg>
  );
}

/** Why entries failed: a line for each reason, with what those cost. */
function Failures({ job }: { job: JobDetail }): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const region = useId();
  if (job.failures.length === 0) return null;
  return (
    <div className="grid gap-2">
      <Disclosure
        open={open}
        controls={region}
        onToggle={() => setOpen(each => !each)}
      >
        Why {count(job.failed)} failed
      </Disclosure>
      <ul
        id={region}
        hidden={!open}
        className="divide-y divide-border rounded-lg border border-border text-sm"
      >
        {job.failures.map(each => (
          <li
            key={each.code}
            className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 px-3 py-2"
          >
            <span className="min-w-0 break-words text-foreground">
              {each.why} · {count(each.entries)}
            </span>
            <span className="ml-auto tabular-nums text-muted-foreground">
              {each.costMicroUsd === 0 ? "not charged" : usd(each.costMicroUsd)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Asks before a cancel, saying what is kept. */
function CancelDialog({
  job,
  words,
  onCancel,
  onCancelled,
  onClose,
}: {
  job: JobDetail;
  words: AIBulkWords;
  onCancel: () => SaveAnswer;
  /** Called as the dialog lets go of the focus, once the job was cancelled. */
  onCancelled: () => void;
  onClose: () => void;
}): JSX.Element {
  const cancelled = useRef(false);
  const cancel = useSave(() => {
    cancelled.current = true;
    onClose();
  });
  return (
    <Dialog open onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent
        size="sm"
        onCloseAutoFocus={event => {
          // The button that opened it is gone with the state it was for.
          if (!cancelled.current) return;
          event.preventDefault();
          onCancelled();
        }}
      >
        <DialogHeader>
          <DialogTitle>Cancel this job?</DialogTitle>
          <DialogDescription>{cancelWords(job, words)}</DialogDescription>
        </DialogHeader>
        {cancel.refused === null ? null : <Refusal>{cancel.refused}</Refusal>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Keep going
          </Button>
          <Button
            type="button"
            variant="destructive"
            aria-disabled={cancel.saving || undefined}
            onClick={() => void cancel.run(onCancel)}
          >
            {cancel.saving ? "Cancelling…" : "Cancel job"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What a job's card is drawn from. */
export interface JobCardProps {
  readonly job: JobDetail;
  readonly words: AIBulkWords;
  /** Cancels or resumes it: null when that was taken, else why not. */
  readonly onSteer: (verb: "cancel" | "resume") => SaveAnswer;
  /** Opens the feature's own review of what was made; no button without it. */
  readonly onReview?: () => void;
  /** Puts the card of a job that is over away; no button without it. */
  readonly onDismiss?: () => void;
}

/** The card's buttons: those the job's state and the reader's rights leave. */
function Actions({
  job,
  resume,
  onAskCancel,
  onReview,
  onDismiss,
}: Omit<JobCardProps, "words" | "onSteer"> & {
  resume: { saving: boolean; run: () => void };
  onAskCancel: () => void;
}): JSX.Element {
  const stands = job.state === "paused" || job.state === "failed";
  const over = !isLive(job) && !stands;
  const raise = job.managesSettings && pausedOnBudget(job);
  return (
    <div className="flex flex-wrap gap-2">
      {job.maySteer && stands ? (
        <Button
          type="button"
          size="sm"
          aria-disabled={resume.saving || undefined}
          onClick={resume.run}
        >
          {resume.saving ? "Resuming…" : "Resume"}
        </Button>
      ) : null}
      {raise ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => navigateTo(`/admin/settings/ai/${USAGE_PAGE.path}`)}
        >
          Raise budget
        </Button>
      ) : null}
      {job.maySteer && !job.stopping && (isLive(job) || job.state === "paused") ? (
        <Button type="button" variant="outline" size="sm" onClick={onAskCancel}>
          Cancel
        </Button>
      ) : null}
      {onReview !== undefined && !isLive(job) && job.waitingForReview > 0 ? (
        <Button type="button" variant="outline" size="sm" onClick={onReview}>
          Review {count(job.waitingForReview)}{" "}
          {job.waitingForReview === 1 ? "result" : "results"}
        </Button>
      ) : null}
      {onDismiss !== undefined && (over || job.state === "failed") ? (
        <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
          Dismiss
        </Button>
      ) : null}
    </div>
  );
}

/** One job, in the state it is in. */
export function JobCard({
  job,
  words,
  onSteer,
  onReview,
  onDismiss,
}: JobCardProps): JSX.Element {
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [asking, setAsking] = useState(false);
  // The button pressed goes with the state it was for, so the title, which
  // says the new one, takes the focus.
  const toTitle = () => heading.current?.focus();
  const resume = useSave(toTitle);
  const said = jobSaid(job, words);
  const processed = job.done + job.failed;
  return (
    <section
      aria-labelledby={title}
      className={`grid gap-3 rounded-lg border p-4 text-foreground ${CARD[said.look]}`}
    >
      <h2
        id={title}
        ref={heading}
        tabIndex={-1}
        className="flex gap-2 text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Mark look={said.look} />
        <span className="min-w-0 break-words">{said.title}</span>
      </h2>
      <Announcer message={said.title} />
      {said.look === "over" ? null : (
        <Progress
          value={processed}
          max={Math.max(1, job.entries)}
          aria-label={`${count(processed)} of ${count(job.entries)} ${words.many} through`}
        />
      )}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums text-muted-foreground">
        {jobFigures(job).map(({ value, says }) => (
          <li key={says}>
            <span className="font-medium text-foreground">{value}</span> {says}
          </li>
        ))}
      </ul>
      {said.note === null ? null : (
        <p className="min-w-0 break-words text-sm">{said.note}</p>
      )}
      {job.noRunner === null || !isLive(job) ? null : (
        <WarningLine>
          {noRunnerWords(job)}{" "}
          <a
            className="underline"
            href={job.noRunner}
            target="_blank"
            rel="noreferrer"
          >
            How to set it up
          </a>
        </WarningLine>
      )}
      <Failures job={job} />
      {resume.refused === null ? null : <Refusal>{resume.refused}</Refusal>}
      <Actions
        job={job}
        resume={{
          saving: resume.saving,
          run: () => {
            resume.clear();
            void resume.run(() => onSteer("resume"));
          },
        }}
        onAskCancel={() => setAsking(true)}
        onReview={onReview}
        onDismiss={onDismiss}
      />
      {asking ? (
        <CancelDialog
          job={job}
          words={words}
          onCancel={() => onSteer("cancel")}
          onCancelled={toTitle}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </section>
  );
}

/** One job by its id, watched while it moves. */
function WatchedJobCard({
  id,
  ...card
}: { id: string } & Omit<JobCardProps, "job" | "onSteer">): JSX.Element {
  const { job, unread, steer, lookAgain } = useBulkJob(id);
  return (
    <div className="grid gap-2">
      {job === null && unread === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          Reading the job…
        </p>
      ) : null}
      {job === null ? null : <JobCard {...card} job={job} onSteer={steer} />}
      {unread === null ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Refusal>{unread}</Refusal>
          <Button type="button" variant="outline" size="sm" onClick={lookAgain}>
            Look again
          </Button>
        </div>
      )}
    </div>
  );
}

/** Where this browser keeps the last job of a task whose card was put away. */
const dismissedKey = ({ owner, name }: JobTask): string =>
  `nextly-ai-job-dismissed:${owner}/${name}`;

/** The job put away last. A browser that keeps nothing shows the card again. */
function dismissedJob(task: JobTask): string | null {
  try {
    return window.localStorage.getItem(dismissedKey(task));
  } catch {
    return null;
  }
}

function keepDismissed(task: JobTask, id: string): void {
  try {
    window.localStorage.setItem(dismissedKey(task), id);
  } catch {
    // Kept for as long as the page is open, by the panel's own state.
  }
}

/** The job a task's panel shows: the one under way, else the newest. */
function currentJob(jobs: readonly JobView[]): JobView | undefined {
  return (
    jobs.find(job => job.state === "running") ??
    jobs.find(job => isLive(job) || job.state === "paused") ??
    jobs[0]
  );
}

/** @experimental What {@link AIBulkJobPanel} is given. */
export interface AIBulkJobPanelProps {
  readonly task: JobTask;
  readonly words: AIBulkWords;
  /** The job just started here, which `AIBulkConfirm` told of; else the task's own is found. */
  readonly jobId?: string | null;
  /** Opens the feature's own review of what was made. */
  readonly onReview?: () => void;
}

/**
 * @experimental A task's job over many entries, for the screen of the feature
 * that starts it: the one under way, or the newest until it is put away.
 * Nothing is drawn where the reader is shown none.
 */
export function AIBulkJobPanel({
  task,
  words,
  jobId = null,
  onReview,
}: AIBulkJobPanelProps): JSX.Element | null {
  const asked = new URLSearchParams({ owner: task.owner, name: task.name });
  const jobs = useAIRead<{ items: JobView[] }>(
    `${BULK_ROUTES.jobs}?${asked.toString()}`,
    { fresh: true, enabled: jobId === null }
  );
  const [dismissed, setDismissed] = useState(() => dismissedJob(task));
  const id = jobId ?? currentJob(jobs.data?.items ?? [])?.id ?? null;
  if (id === null) {
    return jobs.error === null ? null : (
      <Refusal>This feature’s AI job couldn’t be read.</Refusal>
    );
  }
  if (id === dismissed) return null;
  return (
    <WatchedJobCard
      key={id}
      id={id}
      words={words}
      onReview={onReview}
      onDismiss={() => {
        keepDismissed(task, id);
        setDismissed(id);
      }}
    />
  );
}
