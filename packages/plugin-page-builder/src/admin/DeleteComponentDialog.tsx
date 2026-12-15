"use client";

/**
 * The Delete component dialog: where a component is used, the delete of one
 * nothing uses, the delete while it runs, and how it ended. Opened to show
 * where a component is used (`intent: "where-used"`), it lists the same and
 * offers no delete.
 *
 * A component is deleted only while nothing uses it. A used one is refused
 * with where it is used, and nothing on those pages changes: the author
 * removes it from them first.
 *
 * Opening it asks the route for a dry run, which writes nothing. Its states,
 * by what the route answers (`component-delete/contract.ts`):
 *
 * - **Checking**: the dry run is on its way.
 * - **Counting**: the dry run reads the site a slice at a time, each slice
 *   answering only its own documents, so the dialog adds them up and asks
 *   for the next. Nothing is offered until every document is read, so a
 *   component whose uses are still being found never reads as unused.
 * - **Used**: on how many pages, and the documents that use it, named where
 *   the author may read them and counted where not; nothing to confirm. Shown
 *   as soon as a slice finds a use: reading more cannot undo it.
 * - **Nothing uses it**: delete it, or Cancel.
 * - **A Layout uses it**, or **a document stops it** (the site's default
 *   header or footer, or one that couldn't be read): why, for each, and
 *   nothing to confirm.
 * - **No permission**: that the author may not delete components.
 * - **Someone else's delete**: nothing to confirm until theirs is finished.
 * - **Your paused delete**: resume it.
 * - **Deleting**: each call carries the delete's last check on by one step,
 *   while the dialog stays open. Pause (or closing) takes effect between
 *   requests: the step on its way answers first ("Pausing…"), and an answer
 *   that ended the delete is shown instead.
 * - **Deleted**.
 * - **Error**: the refusal's own words, and Try again.
 *
 * Focus starts on the safe button, as every confirmation in the admin does;
 * when a state change removes the focused control, focus returns to the
 * dialog's first button. A hidden live region says each state as it comes.
 *
 * @module admin/DeleteComponentDialog
 */
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Skeleton,
  Spinner,
} from "@nextlyhq/ui";
import { CircleCheck, ExternalLink } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type RefObject,
} from "react";

import type {
  ComponentDeleteResult,
  DocumentList,
  LeftDocument,
  NamedDocument,
} from "../component-delete/contract";
import { MESSAGES, SOMEONE_ELSE_IS_DELETING } from "../component-delete/words";

import {
  addSlice,
  checkComponentDelete,
  documentCount,
  documentHref,
  documentTitle,
  EMPTY_TALLY,
  stepComponentDelete,
  tallyRefuses,
  tallyUses,
  underWay,
  type DeleteCall,
  type DeleteTally,
} from "./component-delete-client";
import { DESTRUCTIVE_CONFIRM_CLASS } from "./destructive-confirm";

/** Which component the dialog deletes, and what follows. */
export interface DeleteComponentDialogProps {
  readonly componentId: string;
  /**
   * The component's title, as the author knows it; null where the screen
   * already shows which component it is (its own edit screen).
   */
  readonly name: string | null;
  readonly open: boolean;
  /** Closed with the component still there: cancelled, refused or paused. */
  readonly onClose: () => void;
  /** Closed once the component is gone. */
  readonly onDeleted: () => void;
  /** What the button that leaves a deleted component says. */
  readonly leaveLabel: string;
  /**
   * Whether the document may be written at this instant, asked just before
   * the delete starts: in the document's menu, a colleague can take the
   * document, or a past version be put on screen, while the dialog is open.
   * Absent, nothing holds it (the list).
   */
  readonly mayStart?: () => boolean;
  /**
   * What it is opened for: to delete the component (the default), or only
   * to show where it is used, offering no delete.
   */
  readonly intent?: "delete" | "where-used";
}

/** Where the dialog is. */
type View =
  | { readonly kind: "checking" }
  /**
   * The dry run as read so far: the last slice's answer, which carries the
   * right to delete and the open delete, and every slice's documents added
   * up.
   */
  | {
      readonly kind: "checked";
      readonly result: ComponentDeleteResult;
      readonly tally: DeleteTally;
    }
  | {
      readonly kind: "deleting";
      /** The last step's answer; null before the first one lands. */
      readonly result: ComponentDeleteResult | null;
    }
  /** A step whose check found a use, or something else that stops it. */
  | { readonly kind: "stopped"; readonly result: ComponentDeleteResult }
  | { readonly kind: "deleted" }
  | { readonly kind: "someone-else"; readonly message: string }
  /** Refused for want of the right. */
  | { readonly kind: "forbidden" }
  | {
      readonly kind: "failed";
      readonly message: string;
      /** What Try again does: check again, or start the delete again. */
      readonly retry: "check" | "delete";
    };

/** How long the dialog waits between two steps of the delete. */
const STEP_GAP_MS = 250;

/** How many documents a list names before "and N more". */
const NAMED_SHOWN = 5;

/** "1 document", "3 documents". */
function documents(count: number): string {
  return `${String(count)} ${count === 1 ? "document" : "documents"}`;
}

/**
 * Where it is used, as a sentence says it: "on 3 pages" where the host
 * counts the pages it reaches, else "in 2 documents" (a component used only
 * in a section or in another component reaches no page yet). "At least"
 * while documents are still to be read, or the count is a floor.
 */
function usageWords(tally: DeleteTally): string {
  const pages = tally.pages;
  if (pages !== undefined && pages.count > 0) {
    const atLeast = pages.complete ? "" : "at least ";
    return `on ${atLeast}${String(pages.count)} ${pages.count === 1 ? "page" : "pages"}`;
  }
  const atLeast = tally.complete ? "" : "at least ";
  return `in ${atLeast}${documents(tallyUses(tally))}`;
}

/** A pause the dialog's loops take, as a promise. */
function wait(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

/**
 * The face of the dry run as read so far, by what stops a delete first:
 * someone else's open delete, then the author's own paused one, then a use
 * (which reading more cannot undo), then the right to delete it, then any
 * other refusal, then, only once every document is read, nothing used. Until
 * then it is counting, so a component whose uses are still being found never
 * reads as unused.
 */
type CheckedFace =
  | "counting"
  | "someone-else"
  | "resume"
  | "no-permission"
  | "refused"
  | "none"
  | "used";

/** Which face the dry run shows, from its last answer and its tally. */
export function checkedFace(
  result: ComponentDeleteResult,
  tally: DeleteTally
): CheckedFace {
  if (result.run !== null) {
    return result.run.yours ? "resume" : "someone-else";
  }
  if (tallyUses(tally) > 0) return "used";
  if (!result.mayDelete) return "no-permission";
  if (tallyRefuses(tally)) return "refused";
  if (!tally.complete) return "counting";
  return "none";
}

/**
 * A document, as a link that opens it in a new tab, so the author keeps the
 * dialog and its place. The icon and the hidden words say where it opens.
 */
function DocumentLink({ document }: { document: NamedDocument }): JSX.Element {
  return (
    // Inline, so a long title wraps and reads in full, the icon after its
    // last word.
    <a
      // In the text colour, underlined: a brand's primary is a fill and
      // can fall under AA as small text.
      className="font-medium break-words text-foreground underline underline-offset-2"
      href={documentHref(document)}
      target="_blank"
      rel="noopener noreferrer"
    >
      {documentTitle(document)}
      <ExternalLink
        aria-hidden="true"
        className="ml-1.5 inline size-3.5 align-[-2px] text-muted-foreground"
      />
      <span className="sr-only">{" (opens in a new tab)"}</span>
    </a>
  );
}

/** A list of documents: the first few as links, the rest counted. */
function DocumentLinks({
  list,
  label,
}: {
  list: DocumentList;
  /** The list's accessible name. */
  label: string;
}): JSX.Element | null {
  const shown = list.named.slice(0, NAMED_SHOWN);
  const more = list.named.length - shown.length + list.more;
  if (shown.length === 0 && more === 0 && list.unreadable === 0) return null;
  return (
    <div className="space-y-1">
      {shown.length > 0 ? (
        <ul
          aria-label={label}
          className="divide-y divide-border rounded-md border border-border text-sm"
        >
          {shown.map(document => (
            <li
              key={`${document.kind}:${document.slug}:${document.id ?? ""}`}
              className="px-3 py-2"
            >
              <DocumentLink document={document} />
            </li>
          ))}
        </ul>
      ) : null}
      {more > 0 || list.unreadable > 0 ? (
        <p className="text-sm text-muted-foreground">
          {[
            more > 0 ? `and ${String(more)} more` : null,
            list.unreadable > 0
              ? `${shown.length > 0 || more > 0 ? "and " : ""}${documents(list.unreadable)} you can't view`
              : null,
          ]
            .filter(part => part !== null)
            .join(", ")}
        </p>
      ) : null}
    </div>
  );
}

/** The documents that stop the delete, or that it left, each with why. */
function LeftDocuments({
  left,
  more,
  label,
}: {
  left: readonly LeftDocument[];
  /** How many more there are than `left` lists (the route caps the list). */
  more: number;
  label: string;
}): JSX.Element | null {
  if (left.length === 0 && more === 0) return null;
  return (
    <div className="space-y-1">
      {left.length > 0 ? <LeftList left={left} label={label} /> : null}
      {more > 0 ? (
        <p className="text-sm text-muted-foreground">
          {left.length > 0 ? `and ${String(more)} more` : documents(more)}
        </p>
      ) : null}
    </div>
  );
}

/** The listed documents, each with why. */
function LeftList({
  left,
  label,
}: {
  left: readonly LeftDocument[];
  label: string;
}): JSX.Element {
  return (
    <ul
      aria-label={label}
      // On a phone the dialog itself scrolls, so the list is not a second
      // scroller inside it; wider screens cap it.
      className="divide-y divide-border rounded-md border border-border text-sm sm:max-h-60 sm:overflow-y-auto"
    >
      {left.map((entry, index) => (
        <li
          // A document the author may not read has no key of its own.
          key={
            entry.document === null
              ? `unreadable:${String(index)}`
              : `${entry.document.slug}:${entry.document.id ?? ""}:${entry.reason}`
          }
          className="space-y-0.5 px-3 py-2"
        >
          {entry.document === null ? (
            <span className="block font-medium text-foreground">
              A document you can&rsquo;t view
            </span>
          ) : (
            <DocumentLink document={entry.document} />
          )}
          <span className="block text-muted-foreground">{entry.words}</span>
        </li>
      ))}
    </ul>
  );
}

/** The line while the delete's last check runs. */
function CheckingLine({ text }: { text: string }): JSX.Element {
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <span aria-hidden="true" className="inline-flex">
        <Spinner size="sm" />
      </span>
      <span>{text}</span>
    </div>
  );
}

/** What the dialog says and shows in one state. */
interface Face {
  readonly title: string;
  readonly succeeded?: true;
  readonly sentence: ReactNode;
  readonly body: ReactNode;
  /** What the hidden live region says when the state comes. */
  readonly announce: string;
  readonly footer: ReactNode;
}

/** The parts of the dialog a face is drawn from. */
interface FaceArgs {
  readonly name: string | null;
  readonly leaveLabel: string;
  readonly onDelete: () => void;
  readonly onCheck: () => void;
  readonly onLeave: () => void;
  readonly cancelRef: RefObject<HTMLButtonElement | null>;
  readonly leaveRef: RefObject<HTMLButtonElement | null>;
  /** Whether Pause was asked while a step is on its way. */
  readonly pausing: boolean;
  /** What the dialog was opened for; absent, the delete. */
  readonly intent: DeleteComponentDialogProps["intent"];
}

/**
 * The component's name, in bold within a sentence, or "this component"
 * where the screen already names it ("This component" opening a sentence).
 */
function Named({
  name,
  opening = false,
}: {
  name: string | null;
  opening?: boolean;
}): JSX.Element {
  if (name === null || name.trim() === "") {
    return <>{opening ? "This component" : "this component"}</>;
  }
  return <strong className="font-semibold text-foreground">{name}</strong>;
}

/** The footer's safe button: Cancel, Close or Pause. Focus starts here. */
function SafeButton({
  label,
  cancelRef,
  disabled = false,
}: {
  label: string;
  cancelRef: RefObject<HTMLButtonElement | null>;
  disabled?: boolean;
}): JSX.Element {
  return (
    <AlertDialogCancel ref={cancelRef} disabled={disabled}>
      {label}
    </AlertDialogCancel>
  );
}

/** The face of a dry run's answer. */
function checkedFaceOf(
  result: ComponentDeleteResult,
  tally: DeleteTally,
  args: FaceArgs
): Face {
  const { name, cancelRef } = args;
  if (args.intent === "where-used") return whereUsedFace(tally, args);
  const count = tallyUses(tally);
  switch (checkedFace(result, tally)) {
    case "counting":
      return countingFace(args);
    case "someone-else":
      return someoneElseFace(SOMEONE_ELSE_IS_DELETING, args);
    case "resume":
      return {
        title: "Delete component",
        sentence: (
          <>
            {"You started deleting "}
            <Named name={name} />
            {", and it was paused before its last check. Resume to finish it."}
          </>
        ),
        body: null,
        announce: "Your delete of this component is paused.",
        footer: (
          <>
            <SafeButton label="Cancel" cancelRef={cancelRef} />
            <Button
              type="button"
              variant="destructive"
              className={DESTRUCTIVE_CONFIRM_CLASS}
              onClick={args.onDelete}
            >
              Resume delete
            </Button>
          </>
        ),
      };
    case "no-permission":
      return {
        title: "Delete component",
        sentence: (
          <>
            {"You don't have permission to delete "}
            <Named name={name} />
            {"."}
          </>
        ),
        body: null,
        announce: "You don't have permission to delete this component.",
        footer: <SafeButton label="Close" cancelRef={cancelRef} />,
      };
    case "refused":
      return refusedFace(tally, args, false);
    case "none":
      return {
        title: "Delete component",
        sentence: (
          <>
            {"Nothing uses "}
            <Named name={name} />
            {". Deleting it removes it for good."}
          </>
        ),
        body: null,
        announce: MESSAGES.none,
        footer: (
          <>
            <SafeButton label="Cancel" cancelRef={cancelRef} />
            <Button
              type="button"
              variant="destructive"
              className={DESTRUCTIVE_CONFIRM_CLASS}
              onClick={args.onDelete}
            >
              Delete component
            </Button>
          </>
        ),
      };
    case "used":
      return usedFace(tally, args, false, count);
  }
}

/** Still reading the site: nothing is offered yet. */
function countingFace({
  name,
  cancelRef,
}: Pick<FaceArgs, "name" | "cancelRef">): Face {
  return {
    title: "Delete component",
    sentence: (
      <>
        {"Still checking where "}
        <Named name={name} />
        {" is used. This can take a moment on a large site."}
      </>
    ),
    body: <CheckingLine text="Checking… none found so far" />,
    announce: MESSAGES.counting,
    footer: <SafeButton label="Cancel" cancelRef={cancelRef} />,
  };
}

/**
 * Used, so refused: on how many pages, and where, with nothing to confirm.
 * The author removes it from those pages, then checks again. `afterStart`
 * when the check ran as a step of a delete the author confirmed.
 */
function usedFace(
  tally: DeleteTally,
  { name, cancelRef, onCheck }: FaceArgs,
  afterStart: boolean,
  count: number
): Face {
  const where = usageWords(tally);
  return {
    title: "This component can't be deleted",
    sentence: (
      <>
        <Named name={name} opening />
        {` is used ${where}, so it can't be deleted. Remove it from ${count === 1 ? "that document" : "those documents"} first, then check again.`}
        {afterStart ? " Nothing was changed." : null}
      </>
    ),
    body: <WhereUsed tally={tally} />,
    announce: `It is used ${where}, so it can't be deleted.`,
    footer: (
      <>
        <SafeButton label="Close" cancelRef={cancelRef} />
        <Button type="button" variant="outline" onClick={onCheck}>
          Check again
        </Button>
      </>
    ),
  };
}

/** Every place the tally found it: the documents, Layouts, and the rest. */
function WhereUsed({ tally }: { tally: DeleteTally }): JSX.Element {
  return (
    <div className="space-y-3">
      <DocumentLinks list={tally.using} label="Where it's used" />
      {documentCount(tally.layouts) > 0 ? (
        <DocumentLinks list={tally.layouts} label="Headers & footers" />
      ) : null}
      <LeftDocuments
        left={tally.left}
        more={tally.leftMore}
        label="Also stops the delete"
      />
    </div>
  );
}

/**
 * Opened to show where it is used: the same account, offering no delete.
 * While the site is still being read, what was found so far is listed.
 */
function whereUsedFace(
  tally: DeleteTally,
  { name, cancelRef }: FaceArgs
): Face {
  const found =
    tallyUses(tally) +
    documentCount(tally.layouts) +
    tally.left.length +
    tally.leftMore;
  if (found === 0 && !tally.complete) {
    return {
      ...countingFace({ name, cancelRef }),
      title: "Where it's used",
      footer: <SafeButton label="Close" cancelRef={cancelRef} />,
    };
  }
  const where = tallyUses(tally) > 0 ? usageWords(tally) : null;
  return {
    title: "Where it's used",
    sentence:
      found === 0 ? (
        <>
          {"Nothing uses "}
          <Named name={name} />
          {"."}
        </>
      ) : (
        <>
          <Named name={name} opening />
          {where === null ? " is used here." : ` is used ${where}.`}
        </>
      ),
    body: found === 0 ? null : <WhereUsed tally={tally} />,
    announce:
      found === 0
        ? MESSAGES.none
        : where === null
          ? "Where the component is used."
          : `It is used ${where}.`,
    footer: <SafeButton label="Close" cancelRef={cancelRef} />,
  };
}

/** Someone else's delete is open: nothing to do until it is finished. */
function someoneElseFace(message: string, { cancelRef }: FaceArgs): Face {
  return {
    title: "Delete in progress",
    sentence: message,
    body: null,
    announce: message,
    footer: <SafeButton label="Close" cancelRef={cancelRef} />,
  };
}

/**
 * Refused, with nothing changed: the Layouts that use it, and the documents
 * that stop it, each with why. `afterStart` when the check ran as the first
 * step of a delete the author confirmed.
 */
function refusedFace(
  tally: DeleteTally,
  { name, cancelRef, onCheck }: FaceArgs,
  afterStart: boolean
): Face {
  const layouts = tally.layouts;
  const left = tally.left;
  const layoutCount = documentCount(layouts);
  return {
    title: "This component can't be deleted yet",
    sentence: (
      <>
        {layoutCount > 0 ? (
          <>
            {layoutCount === 1
              ? "A header & footer uses "
              : `${String(layoutCount)} headers & footers use `}
            <Named name={name} />
            {". Choose a different component in "}
            {layoutCount === 1
              ? "that header & footer"
              : "those headers & footers"}
            {" first."}
          </>
        ) : (
          <>
            {left.length + tally.leftMore === 1
              ? "The document below stops the delete. Fix it, then check again."
              : "Each document below stops the delete. Fix them, then check again."}
          </>
        )}
        {afterStart ? " Nothing was changed." : null}
      </>
    ),
    body: (
      <div className="space-y-3">
        {layouts !== undefined && layoutCount > 0 ? (
          <DocumentLinks list={layouts} label="Headers & footers" />
        ) : null}
        <LeftDocuments
          left={left}
          more={tally.leftMore}
          label="Documents that stop the delete"
        />
      </div>
    ),
    announce: MESSAGES.refused,
    footer: (
      <>
        <SafeButton label="Close" cancelRef={cancelRef} />
        <Button type="button" variant="outline" onClick={onCheck}>
          Check again
        </Button>
      </>
    ),
  };
}

/** The face of every state but the dry run's. */
function faceOf(view: View, args: FaceArgs): Face {
  const { cancelRef, leaveRef } = args;
  switch (view.kind) {
    case "checking":
      return {
        title: "Delete component",
        sentence: (
          <>
            {"Checking where "}
            <Named name={args.name} />
            {" is used…"}
          </>
        ),
        // The shape of the list to come, so the dialog does not jump.
        body: (
          <div
            aria-hidden="true"
            className="divide-y divide-border rounded-md border border-border"
          >
            <div className="px-3 py-2.5">
              <Skeleton className="h-4 w-2/3" />
            </div>
            <div className="px-3 py-2.5">
              <Skeleton className="h-4 w-1/2" />
            </div>
          </div>
        ),
        announce: "Checking where the component is used.",
        footer: <SafeButton label="Cancel" cancelRef={cancelRef} />,
      };
    case "checked":
      return checkedFaceOf(view.result, view.tally, args);
    case "deleting":
      return {
        title: "Deleting component",
        sentence: MESSAGES.preflight,
        body: <CheckingLine text="Checking every document once more…" />,
        announce: "Deleting the component.",
        footer: (
          <>
            {/* Pause waits for the step on its way: its answer may be the
                delete's end, which must be shown, not dropped. */}
            <SafeButton
              label={args.pausing ? "Pausing…" : "Pause"}
              cancelRef={cancelRef}
              disabled={args.pausing}
            />
            <Button
              type="button"
              variant="destructive"
              className={DESTRUCTIVE_CONFIRM_CLASS}
              disabled
            >
              Deleting…
            </Button>
          </>
        ),
      };
    case "stopped": {
      const tally = addSlice(EMPTY_TALLY, view.result);
      return view.result.status === "used"
        ? usedFace(tally, args, true, tallyUses(tally))
        : refusedFace(tally, args, true);
    }
    case "deleted":
      return {
        title: "Component deleted",
        succeeded: true,
        sentence: MESSAGES.done,
        body: null,
        announce: MESSAGES.done,
        footer: (
          <Button ref={leaveRef} type="button" onClick={args.onLeave}>
            {args.leaveLabel}
          </Button>
        ),
      };
    case "someone-else":
      return someoneElseFace(view.message, args);
    case "forbidden":
      return {
        title: "Delete component",
        sentence: "You don't have permission to delete this component.",
        body: null,
        announce: "You don't have permission to delete this component.",
        footer: <SafeButton label="Close" cancelRef={cancelRef} />,
      };
    case "failed":
      return {
        title: "Delete component",
        sentence:
          view.retry === "check"
            ? "Something went wrong while checking where it is used."
            : "The delete stopped before it was finished. The component is still here.",
        body: (
          <Alert variant="destructive">
            <AlertDescription>{view.message}</AlertDescription>
          </Alert>
        ),
        announce: view.message,
        footer: (
          <>
            <SafeButton label="Close" cancelRef={cancelRef} />
            <Button
              type="button"
              variant="outline"
              onClick={view.retry === "check" ? args.onCheck : args.onDelete}
            >
              Try again
            </Button>
          </>
        ),
      };
  }
}

/**
 * Whether the dry run has read enough: a delete stops once its face is
 * decided; a look at where it is used reads on to the last document, so the
 * list is whole.
 */
function readEnough(
  intent: DeleteComponentDialogProps["intent"],
  result: ComponentDeleteResult,
  tally: DeleteTally
): boolean {
  return intent === "where-used"
    ? tally.complete
    : checkedFace(result, tally) !== "counting";
}

/**
 * Read the dry run a slice at a time, showing each view as it comes. Each
 * slice answers only its own documents: they are added up, and the next
 * slice asked for from where this one stopped, until the plan is whole or
 * something already read decides the face. `show` answers false once the
 * dialog has moved on, which stops the reading.
 */
async function readSlices(
  componentId: string,
  intent: DeleteComponentDialogProps["intent"],
  show: (view: View) => boolean
): Promise<void> {
  let tally = EMPTY_TALLY;
  let after: string | null = null;
  for (;;) {
    const answer = await checkComponentDelete(componentId, after);
    if (answer.kind !== "answer") {
      show(viewOfRefusal(answer, "check"));
      return;
    }
    const result = answer.result;
    // The author's own delete already removed it.
    if (result.run?.yours === true && result.run.step === "deleted") {
      show({ kind: "deleted" });
      return;
    }
    tally = addSlice(tally, result);
    if (!show({ kind: "checked", result, tally })) return;
    if (readEnough(intent, result, tally)) return;
    after = result.plan?.next ?? null;
    if (after === null) {
      // Not whole, with nowhere to read on: doubt is not "unused".
      show({
        kind: "failed",
        message: "Not every document could be checked. Try again.",
        retry: "check",
      });
      return;
    }
  }
}

/**
 * A reader's `show`: sets the view while the dialog is still on the turn it
 * was started on. An answer for an earlier turn changes nothing, and stops
 * the reading.
 */
function whileCurrent(
  turn: RefObject<number>,
  mine: number,
  setView: (view: View) => void
): (view: View) => boolean {
  return view => {
    if (turn.current !== mine) return false;
    setView(view);
    return true;
  };
}

/**
 * Whether Pause was asked, read between the delete's requests: then the
 * dialog closes, the delete paused.
 */
function pauseTaken(
  pauseAsked: RefObject<boolean>,
  setPausing: (pausing: boolean) => void,
  onClose: () => void
): () => boolean {
  return () => {
    if (!pauseAsked.current) return false;
    setPausing(false);
    onClose();
    return true;
  };
}

/** The view a step's answer that ended the delete leaves the dialog in. */
function viewOfEnd(result: ComponentDeleteResult): View {
  if (result.status === "done") return { kind: "deleted" };
  if (result.status === "used" || result.status === "refused") {
    return { kind: "stopped", result };
  }
  return {
    kind: "failed",
    message: "The delete answered in a way this screen doesn't know.",
    retry: "delete",
  };
}

/** The view a call that is not an answer leaves the dialog in. */
function viewOfRefusal(
  call: Exclude<DeleteCall, { kind: "answer" }>,
  retry: "check" | "delete"
): View {
  switch (call.kind) {
    case "busy":
      return { kind: "someone-else", message: call.message };
    case "forbidden":
      return { kind: "forbidden" };
    case "failed":
      return { kind: "failed", message: call.message, retry };
  }
}

/** The dialog, by the states in the module docblock. */
export function DeleteComponentDialog({
  componentId,
  name,
  open,
  onClose,
  onDeleted,
  leaveLabel,
  mayStart,
  ...opened
}: DeleteComponentDialogProps): JSX.Element {
  // What it was opened for; absent, the delete.
  const intent = opened.intent;
  const [view, setView] = useState<View>({ kind: "checking" });
  // Each opening and each action, numbered: an answer that arrives for an
  // earlier one, after the author closed the dialog or moved on, changes
  // nothing, and a loop that sees a newer number stops.
  const turn = useRef(0);
  // Pause asked while the delete runs, read between its requests.
  const pauseAsked = useRef(false);
  const [pausing, setPausing] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const leaveRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const check = useCallback(async (): Promise<void> => {
    turn.current += 1;
    const mine = turn.current;
    setView({ kind: "checking" });
    await readSlices(componentId, intent, whileCurrent(turn, mine, setView));
  }, [componentId, intent]);

  const runDelete = useCallback(async (): Promise<void> => {
    turn.current += 1;
    const mine = turn.current;
    if (mayStart !== undefined && !mayStart()) {
      setView({
        kind: "failed",
        message:
          "This document's changes are on hold, so the delete didn't start. Close this and try again once it is yours to change.",
        retry: "delete",
      });
      return;
    }
    setView({ kind: "deleting", result: null });
    pauseAsked.current = false;
    setPausing(false);
    const pausedNow = pauseTaken(pauseAsked, setPausing, onClose);
    for (;;) {
      const answer = await stepComponentDelete(componentId);
      // Unmounted or moved on: nothing more is sent, and the delete resumes
      // when the dialog is opened again.
      if (turn.current !== mine) return;
      if (answer.kind !== "answer") {
        setPausing(false);
        setView(viewOfRefusal(answer, "delete"));
        return;
      }
      const result = answer.result;
      if (!underWay(result)) {
        setPausing(false);
        setView(viewOfEnd(result));
        return;
      }
      setView({ kind: "deleting", result });
      // Pause takes effect here, between requests, once the step on its way
      // has answered: an answer that ended the delete is shown instead.
      if (pausedNow()) return;
      await wait(STEP_GAP_MS);
      if (turn.current !== mine || pausedNow()) return;
    }
  }, [componentId, mayStart, onClose]);

  // Each opening checks afresh; closing stops whatever loop is running.
  useEffect(() => {
    if (open) {
      void check();
    } else {
      turn.current += 1;
    }
    return () => {
      turn.current += 1;
    };
  }, [open, check]);

  // A state change can remove the focused button (the confirm, as the
  // delete starts): focus then goes back to the first button, never to the
  // page behind the dialog.
  useEffect(() => {
    if (!open) return;
    const content = contentRef.current;
    if (content === null) return;
    const active = document.activeElement;
    if (
      active !== null &&
      active !== document.body &&
      content.contains(active)
    ) {
      return;
    }
    (leaveRef.current ?? cancelRef.current)?.focus();
  }, [open, view.kind]);

  const face = faceOf(view, {
    name,
    leaveLabel,
    onDelete: () => void runDelete(),
    onCheck: () => void check(),
    onLeave: onDeleted,
    cancelRef,
    leaveRef,
    pausing,
    intent,
  });

  return (
    <AlertDialog
      open={open}
      onOpenChange={next => {
        if (next) return;
        if (view.kind === "deleted") onDeleted();
        else if (view.kind === "deleting") {
          // Asked to pause: the step on its way finishes first (above).
          pauseAsked.current = true;
          setPausing(true);
        } else onClose();
      }}
    >
      <AlertDialogContent
        ref={contentRef}
        // A phone keeps a gutter on both sides, and a long list scrolls
        // inside the dialog rather than past the screen.
        // Its parts may shrink below their content (a grid item's minimum
        // is otherwise its content), so nothing pushes past the dialog.
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg [&>*]:min-w-0"
      >
        {/* Left-aligned at every width: the lists below read from the left. */}
        <AlertDialogHeader className="text-left sm:text-left">
          <AlertDialogTitle className="flex items-center gap-2">
            {/* The success colour marks the outcome on an icon, where it
                needs only 3:1, so the sentence keeps the body text colour. */}
            {face.succeeded === true ? (
              <CircleCheck
                aria-hidden="true"
                className="size-5 shrink-0 text-success"
              />
            ) : null}
            {face.title}
          </AlertDialogTitle>
          <AlertDialogDescription>{face.sentence}</AlertDialogDescription>
        </AlertDialogHeader>
        {face.body}
        {/* Says each state as it comes, the delete's progress included;
            visible text says the same. */}
        <p className="sr-only" role="status" aria-live="polite">
          {face.announce}
        </p>
        <AlertDialogFooter>{face.footer}</AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
