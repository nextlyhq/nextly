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
import {
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";

import {
  BULK_ROUTES,
  USAGE_PAGE,
  type JobDetail,
  type JobTask,
  type JobView,
} from "../contract";

import {
  cancelWords,
  failureCost,
  isLive,
  isStalled,
  jobFigures,
  jobSaid,
  newPriceWords,
  noRunnerWords,
  pausedOnBudget,
  type AIBulkWords,
  type JobLook,
} from "./bulk-words";
import { Announcer, Disclosure, Refusal, WarningLine } from "./parts";
import { useAIRead } from "./reads";
import { useBulkJob } from "./use-bulk-job";
import { useSave, type SaveAnswer } from "./use-save";
import { count } from "./words";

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
              {failureCost(each)}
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

/** Whether the job stands until somebody resumes it, and the reader may. */
function mayResume(job: JobDetail): boolean {
  return (
    job.maySteer &&
    (isStalled(job) || job.state === "paused" || job.state === "failed")
  );
}

/**
 * Whether there is something left to cancel, and the reader may: no second
 * time while the job stops, unless what ran it is gone.
 */
function mayCancel(job: JobDetail): boolean {
  return (
    job.maySteer &&
    (isStalled(job) || !job.stopping) &&
    (isLive(job) || job.state === "paused")
  );
}

/** Whether the job came to an end, a failure too, so that its card may be put away. */
function mayPutAway(job: JobDetail): boolean {
  return !isLive(job) && job.state !== "paused";
}

/** A press of the resume button, and whether one is under way. */
interface Resuming {
  readonly saving: boolean;
  readonly run: () => void;
}

/** Resumes the job, naming a new price where that is what it agrees to. */
function ResumeButton({
  newPrice,
  resume,
}: Pick<JobDetail, "newPrice"> & { resume: Resuming }): JSX.Element {
  const goOn = newPrice === null ? "Resume" : "Resume at the new price";
  return (
    <Button
      type="button"
      size="sm"
      aria-disabled={resume.saving || undefined}
      onClick={resume.run}
    >
      {resume.saving ? "Resuming…" : goOn}
    </Button>
  );
}

/** Leads to where the budget a job paused on is raised. */
function RaiseBudgetButton(): JSX.Element {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => navigateTo(`/admin/settings/ai/${USAGE_PAGE.path}`)}
    >
      Raise budget
    </Button>
  );
}

/** Opens the review of what the job made, once it stands and some of it waits. */
function ReviewButton({
  job,
  onReview,
}: {
  job: JobDetail;
  onReview: () => void;
}): JSX.Element | null {
  if (isLive(job) || job.waitingForReview === 0) return null;
  return (
    <Button type="button" variant="outline" size="sm" onClick={onReview}>
      Review {count(job.waitingForReview)}{" "}
      {job.waitingForReview === 1 ? "result" : "results"}
    </Button>
  );
}

/** The card's buttons: those the job's state and the reader's rights leave. */
function Actions({
  job,
  resume,
  onAskCancel,
  onReview,
  onDismiss,
}: Omit<JobCardProps, "words" | "onSteer"> & {
  resume: Resuming;
  onAskCancel: () => void;
}): JSX.Element {
  return (
    <div className="flex flex-wrap gap-2">
      {mayResume(job) ? (
        <ResumeButton newPrice={job.newPrice} resume={resume} />
      ) : null}
      {job.managesSettings && pausedOnBudget(job) ? (
        <RaiseBudgetButton />
      ) : null}
      {mayCancel(job) ? (
        <Button type="button" variant="outline" size="sm" onClick={onAskCancel}>
          Cancel
        </Button>
      ) : null}
      {onReview === undefined ? null : (
        <ReviewButton job={job} onReview={onReview} />
      )}
      {onDismiss !== undefined && mayPutAway(job) ? (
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
  const newPrice = newPriceWords(job);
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
      {newPrice === null ? null : <p className="text-sm">{newPrice}</p>}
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
  moves,
  onMoved,
  ...card
}: {
  id: string;
  /** Whether a look moves it along: not one that waits behind another. */
  moves: boolean;
  /** Told when the job is first seen, and when it comes to another state or its turn. */
  onMoved: () => void;
} & Omit<JobCardProps, "job" | "onSteer">): JSX.Element {
  const { job, unread, steer, lookAgain } = useBulkJob(id, moves);
  const told = useRef(onMoved);
  useEffect(() => {
    told.current = onMoved;
  });
  const stands = job === null ? null : `${job.state}:${job.waitsForTurn}`;
  useEffect(() => {
    if (stands !== null) told.current();
  }, [stands]);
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

/** Where this browser keeps the jobs of a task whose cards were put away. */
const dismissedKey = ({ owner, name }: JobTask): string =>
  `nextly-ai-jobs-dismissed:${owner}/${name}`;

/** The jobs put away, by id. A browser that keeps nothing shows them again. */
function dismissedJobs(task: JobTask): readonly string[] {
  try {
    const kept: unknown = JSON.parse(
      window.localStorage.getItem(dismissedKey(task)) ?? "[]"
    );
    return Array.isArray(kept)
      ? kept.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function keepDismissed(task: JobTask, ids: readonly string[]): void {
  try {
    window.localStorage.setItem(dismissedKey(task), JSON.stringify(ids));
  } catch {
    // Kept for as long as the page is open, by the panel's own state.
  }
}

/** Whether a job is still to come to its end: it moves, or waits for somebody. */
const isOpen = (job: JobView): boolean => isLive(job) || job.state === "paused";

/**
 * Of `jobs`, those not over, the one the others wait for first: the first
 * started that doesn't wait, a paused one too, then the rest as they started.
 * Where nothing runs the site's background work, the first is the one to move
 * along: a job behind it can't.
 */
function openJobs(jobs: readonly JobView[]): readonly JobView[] {
  const open = jobs
    .filter(isOpen)
    .sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
  const ahead = open.find(job => !job.waitsForTurn);
  return ahead === undefined
    ? open
    : [ahead, ...open.filter(job => job !== ahead)];
}

/**
 * The jobs a panel draws, by id: every one that isn't over, with one just
 * started that the list doesn't have yet, until it is put away; then those that stopped before their
 * end, and the newest that ended where none is left to go on, each until it is
 * put away.
 */
function jobsDrawn(
  jobs: readonly JobView[],
  started: string | null,
  dismissed: readonly string[]
): readonly string[] {
  const open = openJobs(jobs).map(job => job.id);
  if (
    started !== null &&
    !dismissed.includes(started) &&
    !jobs.some(job => job.id === started)
  ) {
    open.push(started);
  }
  const ended = jobs.filter(
    (job, at) =>
      job.state === "failed" || (at === 0 && open.length === 0 && !isOpen(job))
  );
  return [
    ...open,
    ...ended.map(job => job.id).filter(id => !dismissed.includes(id)),
  ];
}

/** @experimental What {@link AIBulkJobPanel} is given. */
export interface AIBulkJobPanelProps {
  readonly task: JobTask;
  readonly words: AIBulkWords;
  /** The job just started here, which `AIBulkConfirm` told of: drawn at once, before the task's jobs are read again. */
  readonly jobId?: string | null;
  /** Opens the feature's own review of what was made. */
  readonly onReview?: () => void;
}

/**
 * @experimental A task's job over many entries, for the screen of the feature
 * that starts it: every one under way, waiting or paused, the one the others
 * wait for first, and each that stopped before its end until it is put away.
 * With none left to go on, the newest that ended is drawn. Nothing is where the
 * reader is shown none.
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
    { fresh: true }
  );
  const [dismissed, setDismissed] = useState(() => dismissedJobs(task));
  const listed = jobs.data?.items ?? [];
  const ahead = openJobs(listed)[0]?.id;
  const drawn = jobsDrawn(listed, jobId, dismissed);
  if (drawn.length === 0) {
    return jobs.error === null ? null : (
      <Refusal>This feature’s AI job couldn’t be read.</Refusal>
    );
  }
  return (
    <div className="grid gap-4">
      {drawn.map(id => (
        <WatchedJobCard
          key={id}
          id={id}
          words={words}
          moves={ahead === undefined || id === ahead}
          // Which job is ahead changes as one ends or takes its turn.
          onMoved={jobs.refetch}
          onReview={onReview}
          onDismiss={() => {
            // One no longer listed isn't drawn, so it needn't be kept.
            const kept = dismissed.filter(each =>
              listed.some(job => job.id === each)
            );
            keepDismissed(task, [...kept, id]);
            setDismissed([...kept, id]);
          }}
        />
      ))}
    </div>
  );
}
