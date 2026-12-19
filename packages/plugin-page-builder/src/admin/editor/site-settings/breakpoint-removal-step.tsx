"use client";

/**
 * The breakpoint removal's steps, drawn in Settings' Site tab in place of the
 * breakpoint list (`RemovalStepPanel`: checking, confirm, removing, refused)
 * or above it (`RemovalStatusRow`: resumed, done, left). Inline rather than a
 * dialog over Settings, so there is never a modal on a modal.
 *
 * Every sentence comes from `breakpoint-removal-flow`; this draws them.
 *
 * @module admin/editor/site-settings/breakpoint-removal-step
 * @experimental
 */
import type { BreakpointSet } from "@nextlyhq/blocks-engine";
import { SCREEN_SIZE_WORDS } from "@nextlyhq/builder";
import { describeScreenSize, screenSizeUpTo } from "@nextlyhq/builder/shell";
import { Button } from "@nextlyhq/ui";
import { Check, Loader2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, type JSX, type Ref } from "react";

import { DESTRUCTIVE_CONFIRM_CLASS } from "../../destructive-confirm";

import {
  checkingWords,
  confirmWords,
  doneWords,
  leftWords,
  removingWords,
  resumedWords,
  type RemovalNote,
} from "./breakpoint-removal-flow";
import type { BreakpointRemoval } from "./use-breakpoint-removal";
import {
  WAITING_DESIGN_CHANGES_WORDS,
  WaitingDesignChanges,
} from "./waiting-design-changes";

/** A note, its lead in the foreground. */
function Note({ note }: { note: RemovalNote }): JSX.Element {
  return (
    <p className="nx-pb-bp-step__note">
      <strong className="nx-pb-bp-step__note-lead">{note.lead}</strong>{" "}
      {note.rest}
    </p>
  );
}

/**
 * The buttons under a step, at its right. `held` keeps them at the bottom of
 * the tab as it scrolls, for a confirmation longer than Settings is tall, so
 * the choice it asks for, and `note` beside it, are never scrolled out of
 * sight. Held at the tab's very edge, over its bottom padding, so nothing
 * shows beneath them.
 */
export function Actions({
  children,
  held = false,
  note,
}: {
  children: JSX.Element | JSX.Element[];
  held?: boolean;
  note?: string;
}): JSX.Element {
  return (
    <div
      className={
        held
          ? "nx-pb-bp-step__actions nx-pb-bp-step__actions--held"
          : "nx-pb-bp-step__actions"
      }
    >
      {note === undefined ? null : (
        <p className="nx-pb-bp-step__actions-note">{note}</p>
      )}
      {children}
    </div>
  );
}

/**
 * The rows the author's save keeps, with the ones they took out struck
 * through: from the list they began with, so a size someone else added since
 * is never shown as one they remove.
 */
function CheckedRows({
  from,
  next,
}: {
  from: BreakpointSet;
  next: BreakpointSet;
}): JSX.Element {
  const kept = new Set(
    [...next.viewport, ...next.container].map(def => def.id)
  );
  // Every authored row: the viewport's base has no width and is not one,
  // while the container axis may hold one unbounded definition of its own.
  const rows = [
    ...from.viewport.filter(def => def.maxWidth !== undefined),
    ...from.container,
  ];
  return (
    <ul className="nx-pb-bp-step__sizes">
      {rows.map(def => {
        const dropped = !kept.has(def.id);
        return (
          <li
            key={def.id}
            className={
              dropped
                ? "nx-pb-bp-step__size nx-pb-bp-step__size--removed"
                : "nx-pb-bp-step__size"
            }
          >
            <span className="nx-pb-bp-step__name">{def.label}</span>
            {/* The rest of the size's one description after its name, as
                the list and the device buttons say it. */}
            <span className="nx-pb-bp-step__muted">
              {describeScreenSize(
                def.label,
                def.maxWidth === undefined
                  ? SCREEN_SIZE_WORDS.everyWidth
                  : screenSizeUpTo(def.maxWidth)
              ).slice(def.label.length)}
            </span>
            {dropped ? <span className="nx-sr-only">(removed)</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The step that takes the breakpoint list's place: checking, confirm,
 * removing or refused. Nothing for any other.
 */
export function RemovalStepPanel(props: StepProps): JSX.Element {
  // Focus moves to each step as it takes the editor's place: the button that
  // led to it is hidden with the editor, and focus would otherwise fall back
  // to the page, losing a keyboard author's place.
  const holder = useRef<HTMLDivElement>(null);
  const kind = props.removal.step.kind;
  useEffect(() => {
    holder.current?.focus();
  }, [kind]);
  return (
    <div ref={holder} tabIndex={-1} className="nx-pb-bp-step__focus">
      <StepBody {...props} />
    </div>
  );
}

/** What a step is drawn from. */
interface StepProps {
  removal: BreakpointRemoval;
  /** What the base breakpoint is called on the device buttons. */
  baseLabel: string;
  /** Close Settings: the removal carries on without it. */
  onClose: () => void;
}

/** The step itself, by its kind. */
function StepBody({
  removal,
  baseLabel,
  onClose,
}: StepProps): JSX.Element | null {
  const { step } = removal;
  if (step.kind === "checking") {
    return (
      <div className="nx-pb-bp-step" data-breakpoint-removal="checking">
        <CheckedRows from={step.from} next={step.next} />
        <p role="status" className="nx-pb-bp-step__checking">
          <Loader2
            className="nx-pb-setting__icon nx-pb-setting__icon--working"
            aria-hidden="true"
          />
          {checkingWords(step.labels)}
        </p>
        <Actions>
          <Button
            type="button"
            variant="outline"
            // Not once the save it found nothing stored for is out.
            disabled={step.sending === true}
            onClick={removal.back}
          >
            Cancel
          </Button>
          <Button type="button" disabled>
            {SCREEN_SIZE_WORDS.save}
          </Button>
        </Actions>
      </div>
    );
  }
  if (step.kind === "confirm") {
    // What the pages show instead is read from the list the site would store,
    // which holds what someone else saved since; a `null` is the code's.
    const stored = step.dryRun.breakpoints ?? step.next;
    const words = confirmWords(step.dryRun, step.from, stored, baseLabel);
    return (
      <div className="nx-pb-bp-step" data-breakpoint-removal="confirm">
        <section
          aria-labelledby="breakpoint-removal-title"
          className="nx-pb-bp-step__box nx-pb-bp-step__box--wide"
        >
          <h4 id="breakpoint-removal-title" className="nx-pb-bp-step__title">
            {words.title}
          </h4>
          <p className="nx-pb-setting__note">{words.intro}</p>
          {words.removed.map(removed => (
            <div key={removed.id} className="nx-pb-bp-step__removed">
              {words.removed.length > 1 ? (
                <h5 className="nx-pb-bp-step__subtitle">{removed.label}</h5>
              ) : null}
              <dl className="nx-pb-bp-step__counts">
                {removed.rows.map(row => (
                  <div key={row.label} className="nx-pb-bp-step__count">
                    <dt className="nx-pb-bp-step__muted">{row.label}</dt>
                    <dd className="nx-pb-bp-step__number">
                      {row.count}
                      {row.drafts === undefined ? null : (
                        <span className="nx-pb-bp-step__muted">
                          {" "}
                          · {row.drafts} with drafts
                        </span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {removed.totals === null ? null : (
                <p className="nx-pb-setting__note">{removed.totals}</p>
              )}
              {removed.notes.map(note => (
                <Note key={note.lead} note={note} />
              ))}
            </div>
          ))}
          {words.notes.map(note => (
            <Note key={note.lead} note={note} />
          ))}
        </section>
        <Actions held note={words.undo}>
          <Button
            type="button"
            variant="outline"
            disabled={step.sending}
            onClick={removal.back}
          >
            Back
          </Button>
          <Button
            type="button"
            variant="destructive"
            // The deeper red the page builder's destructive confirmations share.
            className={DESTRUCTIVE_CONFIRM_CLASS}
            disabled={step.sending}
            onClick={removal.remove}
          >
            {step.sending ? "Removing…" : words.confirm}
          </Button>
        </Actions>
      </div>
    );
  }
  if (step.kind === "removing") {
    return (
      <WorkingStep
        attrs={{ "data-breakpoint-removal": "removing" }}
        titleId="breakpoint-removal-title"
        words={removingWords(step.labels)}
        busy="Removing…"
        onClose={onClose}
      />
    );
  }
  if (step.kind === "refused") {
    return (
      <RefusedStep
        attrs={{ "data-breakpoint-removal": "refused" }}
        titleId="breakpoint-removal-title"
        title="Nothing was removed"
        message={step.message}
        // Refused while shared style changes wait for Publish: they are
        // named here, to publish or discard, and then saved again.
        remedy={
          <WaitingDesignChanges
            again={WAITING_DESIGN_CHANGES_WORDS.saveAgain}
            onDone={removal.back}
          />
        }
      >
        <Button type="button" variant="outline" onClick={removal.cancelRefused}>
          Cancel
        </Button>
        <Button type="button" onClick={removal.reload}>
          Reload screen sizes
        </Button>
      </RefusedStep>
    );
  }
  return null;
}

/** The data attribute a step is found by: its flow, and its state. */
type StepAttrs = Readonly<Record<`data-${string}`, string>>;

/**
 * A step that works while the person waits: its title, what it is doing, an
 * indeterminate bar (the route reports finished or not, not a total), and
 * Close beside a busy button. `titleRef` takes focus as it appears.
 */
export function WorkingStep({
  attrs,
  titleId,
  titleRef,
  words,
  busy,
  onClose,
}: {
  attrs: StepAttrs;
  titleId: string;
  titleRef?: Ref<HTMLHeadingElement>;
  words: {
    readonly title: string;
    readonly body: string;
    readonly hint: string;
  };
  busy: string;
  onClose: () => void;
}): JSX.Element {
  return (
    <div className="nx-pb-bp-step" {...attrs}>
      <section aria-labelledby={titleId} className="nx-pb-bp-step__box">
        <h4
          ref={titleRef}
          tabIndex={titleRef === undefined ? undefined : -1}
          id={titleId}
          className="nx-pb-bp-step__title"
        >
          {words.title}
        </h4>
        <p className="nx-pb-setting__note">{words.body}</p>
        <div
          role="progressbar"
          aria-label={words.title}
          className="nx-pb-bp-step__progress"
        >
          <div className="nx-pb-bp-step__progress-bar" />
        </div>
        <p className="nx-pb-setting__note">{words.hint}</p>
      </section>
      <Actions>
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
        <Button type="button" disabled>
          {busy}
        </Button>
      </Actions>
    </div>
  );
}

/**
 * A refused step: its title in the destructive colour, why, what the author
 * can do about it there (`remedy`), and its buttons.
 */
export function RefusedStep({
  attrs,
  titleId,
  titleRef,
  title,
  message,
  remedy,
  children,
}: {
  attrs: StepAttrs;
  titleId: string;
  titleRef?: Ref<HTMLHeadingElement>;
  title: string;
  message: string;
  remedy?: JSX.Element;
  children: JSX.Element | JSX.Element[];
}): JSX.Element {
  return (
    <div className="nx-pb-bp-step" {...attrs}>
      <section
        role="alert"
        aria-labelledby={titleId}
        className="nx-pb-bp-step__box"
      >
        <h4
          ref={titleRef}
          tabIndex={titleRef === undefined ? undefined : -1}
          id={titleId}
          className="nx-pb-bp-step__title nx-pb-bp-step__title--refused"
        >
          {title}
        </h4>
        <p className="nx-pb-setting__note">{message}</p>
        {remedy}
      </section>
      <Actions>{children}</Actions>
    </div>
  );
}

/**
 * A status row above the breakpoint list: resumed, done or left. A finished
 * removal that can still be undone says until when, with Undo beside it.
 */
export function RemovalStatusRow({
  removal,
  offer,
}: {
  removal: BreakpointRemoval;
  /** The undo this row's removal can still have, when it can. */
  offer?: { readonly hint: string; readonly undo: () => void };
}): JSX.Element | null {
  const { step } = removal;
  const row =
    step.kind === "resumed"
      ? { icon: "going" as const, words: resumedWords(step.labels) }
      : step.kind === "done"
        ? { icon: "done" as const, words: doneWords(step.labels, step.counted) }
        : step.kind === "left"
          ? { icon: "left" as const, words: leftWords(step.status) }
          : null;
  if (row === null) return null;
  return (
    <div
      role="status"
      data-breakpoint-removal={step.kind}
      className="nx-pb-bp-step__status"
    >
      {row.icon === "going" ? (
        <Loader2
          className="nx-pb-setting__icon nx-pb-setting__icon--fixed nx-pb-setting__icon--working nx-pb-setting__icon--muted nx-pb-bp-step__status-icon"
          aria-hidden="true"
        />
      ) : row.icon === "done" ? (
        <Check
          className="nx-pb-setting__icon nx-pb-setting__icon--fixed nx-pb-setting__icon--success nx-pb-bp-step__status-icon"
          aria-hidden="true"
        />
      ) : (
        <TriangleAlert
          className="nx-pb-setting__icon nx-pb-setting__icon--fixed nx-pb-bp-step__status-icon nx-pb-bp-step__status-icon--left"
          aria-hidden="true"
        />
      )}
      <div className="nx-pb-bp-step__status-words">
        <p className="nx-pb-bp-step__name">{row.words.title}</p>
        <p className="nx-pb-bp-step__muted">
          {offer === undefined
            ? row.words.hint
            : `${row.words.hint} ${offer.hint}`}
        </p>
      </div>
      {offer === undefined ? null : (
        <Button type="button" variant="outline" size="sm" onClick={offer.undo}>
          Undo
        </Button>
      )}
    </div>
  );
}
