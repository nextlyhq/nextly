"use client";

/**
 * `@nextlyhq/blocks-react/form-state` — a form that posts to its own page,
 * and the parts of it that draw what a refused post came to.
 *
 * A form on a page whose route can take its post (`PageForms.send`) posts
 * there, through React's form actions. With no script, the browser posts
 * the form and the page answers with itself drawn again: the result reaches
 * {@link SendingForm} as its first state (`useActionState`'s permalink), and
 * every field refused says why beside it, its answer kept, under a summary
 * of them all that takes focus. With a script, the same post is sent without
 * leaving the page, and the form is drawn again in place. Every other
 * outcome goes where the receiver's own answer goes: the page's own message
 * for a form sent, closed or failing, through the address's fragment, or
 * another page. An accepted send, either way, dispatches the form's event
 * (`nextly:form-sent`) on it. With a script, a form is sent once at a time
 * (`useOneSendAtATime`).
 *
 * Its own entry, and a client one: React's form state lives in client
 * components, and the block's server render hands each control here as
 * plain props.
 *
 * @module form-state
 */

import {
  createContext,
  createElement,
  useActionState,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";

import { dispatchFormSent, type FormSentDetail } from "./form-sent";
import {
  FORM_SCRIPT_FIELD,
  type FormRefusedAnswer,
  type FormSendAction,
  type FormSendState,
} from "./forms-context";

/** What the form's last post came to, for the controls drawn inside it. */
const SentState = createContext<FormSendState>(null);

/** A field of the form, as its summary of refusals names it. */
export interface SummaryField {
  /** The field's place among those the form draws. */
  readonly field: number;
  readonly label: string;
  /** The id of the control a link to the field moves to. */
  readonly control: string;
  /** The field's own refusal words, where its form gives them. */
  readonly refusal?: string;
}

/** What {@link SendingForm} takes. */
export interface SendingFormProps {
  /** The page's server function taking the post. */
  readonly send: FormSendAction;
  /** The page's address, as a browser reaches it. */
  readonly page: string;
  /** The form's fragment stem, `<node>` or `<node>-<item>`. */
  readonly stem: string;
  /** The form element's own attributes: its class and `data-*` marks. */
  readonly attributes: Readonly<Record<string, string>>;
  /** The summary of refusals drawn at the form's top. */
  readonly summary: {
    readonly className: string;
    /** The words over the list. */
    readonly heading: string;
    /** The words for a refused field whose form gives no reason. */
    readonly refused: string;
    readonly fields: readonly SummaryField[];
  };
  /**
   * What the form's event says once a send is accepted (`nextly:form-sent`);
   * absent, the form sends no event.
   */
  readonly sent?: FormSentDetail;
  readonly children?: ReactNode;
}

/**
 * The id of the summary of refusals: the fragment a post with no script
 * comes back to, so the browser moves to it.
 */
function summaryId(stem: string): string {
  return `form-${stem}-invalid`;
}

/**
 * Why a field was refused, as the form says it: its own refusal words
 * first, in the page's language; then the reason its provider gave; then
 * the form's general words.
 */
export function refusalWords(
  ownWords: string | undefined,
  refused: FormRefusedAnswer,
  general: string
): string {
  if (ownWords !== undefined && ownWords.trim() !== "") return ownWords;
  return refused.message.trim() === "" ? general : refused.message;
}

/** A form posting to its own page, drawing what its last post came to. */
export function SendingForm({
  send,
  page,
  stem,
  attributes,
  summary,
  sent,
  children,
}: SendingFormProps): ReactElement {
  // The permalink is the address a post with no script is sent to, the
  // summary's fragment on it, and the key the post's result is matched to
  // this form by: each form on the page has its own.
  const [state, action, pending] = useActionState(
    send,
    null,
    `${page}#${summaryId(stem)}`
  );
  // Set once the page runs script: the post then says so, and is answered
  // with where to go rather than a redirect.
  const [scripted, setScripted] = useState(false);
  useEffect(() => setScripted(true), []);
  const box = useRef<HTMLDivElement>(null);
  const sentForm = useRef<HTMLFormElement>(null);
  const oneSend = useOneSendAtATime(sentForm, state, pending);
  // Read when a send is answered, not a reason to answer it again: the
  // detail is drawn from the stored block, a new object on each render.
  const sentDetail = useRef(sent);
  sentDetail.current = sent;
  // A send made before the script ran comes back as a plain post's does.
  useSentOnArrival(stem, sent);
  useEffect(() => {
    if (state?.kind === "refused") box.current?.focus();
    if (state?.kind !== "go") return;
    // Heard before the page moves on, which may be to another page.
    const detail = sentDetail.current;
    if (
      state.sent === true &&
      sentForm.current !== null &&
      detail !== undefined
    ) {
      dispatchFormSent(sentForm.current, detail);
      announceSent(stem, state.location);
    }
    // A move to this form's own sent message keeps the form as tall as it
    // is: the message then hides the fields (`FORM_RESULT_CSS`), and
    // without this floor the form would shrink to one line and move
    // everything below it up (a layout shift). A longer message still
    // grows it.
    if (sentForm.current !== null)
      keepHeightForSent(sentForm.current, stem, state.location);
    // Where the receiver's own answer goes, as a page load or a move to the
    // form's own message: exactly as a post with no script ends.
    window.location.assign(state.location);
  }, [state, stem]);
  return (
    <form ref={sentForm} {...attributes} {...oneSend} action={action}>
      <SentState value={state}>
        {state?.kind === "refused" ? (
          <div
            ref={box}
            id={summaryId(stem)}
            className={summary.className}
            data-nx-form-problems=""
            tabIndex={-1}
          >
            <p>{summary.heading}</p>
            <ul>
              {state.refused.flatMap(each => {
                const field = summary.fields.find(f => f.field === each.field);
                if (field === undefined) return [];
                return [
                  <li key={each.field}>
                    <a href={`#${field.control}`}>
                      {`${field.label}: ${refusalWords(field.refusal, each, summary.refused)}`}
                    </a>
                  </li>,
                ];
              })}
            </ul>
          </div>
        ) : null}
        {children}
        {scripted ? (
          <input type="hidden" name={FORM_SCRIPT_FIELD} value="1" />
        ) : null}
      </SentState>
    </form>
  );
}

/**
 * What keeps the form from being sent twice: from the press that sends it to
 * its answer, and after an accepted send until the page it leads to has
 * loaded, another press sends nothing. React would queue it and send it after
 * the first. Meanwhile the form is marked (`aria-busy`), which its button is
 * drawn by (`FORM_SENDING_CSS`), and its button says it takes no press
 * (`aria-disabled`) and keeps focus, as a disabled one would not. The forms
 * plugin's spam check marks them so too, while it holds a press.
 */
function useOneSendAtATime(
  form: RefObject<HTMLFormElement | null>,
  state: FormSendState,
  pending: boolean
) {
  // Why a press sends nothing now: a send is on its way (`true`), or the
  // page at this address is loading.
  const held = useRef<boolean | string>(false);
  const hold = useCallback(
    (why: boolean | string) => {
      held.current = why;
      const mark = (element: Element | null | undefined, name: string) => {
        if (why === false) element?.removeAttribute(name);
        else element?.setAttribute(name, "true");
      };
      mark(form.current, "aria-busy");
      mark(form.current?.querySelector('[type="submit"]'), "aria-disabled");
    },
    [form]
  );
  useEffect(() => {
    if (pending || held.current === false) return;
    hold(
      state?.kind === "go" &&
        state.sent === true &&
        !staysInDocument(state.location) &&
        state.location
    );
  }, [state, pending, hold]);
  useEffect(() => {
    // Kept by the browser as it was left, and shown again by a move back.
    const shownAgain = (event: PageTransitionEvent) => {
      if (event.persisted) hold(false);
    };
    window.addEventListener("pageshow", shownAgain);
    return () => window.removeEventListener("pageshow", shownAgain);
  }, [hold]);
  return {
    // On the way down, before the page's own scripts on the form: a spam
    // check that holds a press until its token is there makes it later.
    onSubmitCapture: (event: FormEvent) => {
      if (held.current === false) return;
      event.preventDefault();
      event.stopPropagation();
      // A visitor who stopped that page from loading goes on to it.
      if (held.current !== true) window.location.assign(held.current);
    },
    // On the way up, after those scripts: a press one of them held back is
    // no send yet.
    onSubmit: (event: FormEvent) => {
      if (!event.defaultPrevented) hold(true);
    },
  };
}

/** The answer a refused post's control draws again. */
export type KeptAnswer =
  /** Its text: an input's or a textarea's. */
  | { readonly kind: "text"; readonly name: string }
  /** Whether it is ticked: a radio's or a checkbox's, by its own value. */
  | { readonly kind: "checked"; readonly name: string; readonly value: string }
  /** What is chosen: a select's. */
  | { readonly kind: "chosen"; readonly name: string };

/** What {@link KeptControl} takes. */
export interface KeptControlProps {
  readonly as: "input" | "select" | "textarea" | "fieldset";
  /** Its attributes, as the form draws it before any post. */
  readonly attributes: Readonly<Record<string, unknown>>;
  /** The answer it draws again after a refused post. */
  readonly keep?: KeptAnswer;
  /**
   * The field it stands for, marked refused after a post refused for it,
   * and described by its reason (`refusalId`).
   */
  readonly refusedFor?: string;
  readonly refusalId?: string;
  readonly children?: ReactNode;
}

/**
 * A control, or a group's fieldset, as the form draws it; after a refused
 * post, with the visitor's answer and, for a refused field, marked invalid
 * and described by its reason, which is then in sight. Answers are drawn as
 * values React writes, never as markup.
 */
export function KeptControl({
  as,
  attributes,
  keep,
  refusedFor,
  refusalId,
  children,
}: KeptControlProps): ReactElement {
  const state = useContext(SentState);
  if (state?.kind !== "refused") {
    return createElement(as, attributes, children);
  }
  const refused =
    refusedFor !== undefined &&
    state.refused.some(each => each.name === refusedFor);
  return createElement(
    as,
    {
      ...attributes,
      ...(keep === undefined ? {} : keptAnswer(keep, state.answers)),
      ...(refused ? refusedMarks(attributes, refusalId) : {}),
    },
    children
  );
}

/**
 * The answer a control draws again: a field the post sent nothing for was
 * left empty or unticked. A select takes a new default only as it is first
 * drawn, and the form is reset to its defaults once its post is answered, so
 * it is drawn afresh (a `key`) for each answer it keeps.
 */
function keptAnswer(
  keep: KeptAnswer,
  answers: Readonly<Record<string, readonly string[]>>
): Record<string, unknown> {
  const sent = sentFor(answers, keep.name);
  if (keep.kind === "text") return { defaultValue: sent[0] ?? "" };
  if (keep.kind === "checked") {
    return { defaultChecked: sent.includes(keep.value) };
  }
  return { defaultValue: sent[0] ?? "", key: `kept:${sent.join("\n")}` };
}

/**
 * What the post sent under `name`: only the answers' own entries, so a name
 * every object inherits (`constructor`, `toString`) reads as nothing sent,
 * never as the inherited value.
 */
function sentFor(
  answers: Readonly<Record<string, readonly string[]>>,
  name: string
): readonly string[] {
  if (!Object.hasOwn(answers, name)) return [];
  const sent: unknown = answers[name];
  return Array.isArray(sent)
    ? sent.filter((value): value is string => typeof value === "string")
    : [];
}

/** A refused control's marks: invalid, and described by its reason. */
function refusedMarks(
  attributes: Readonly<Record<string, unknown>>,
  refusalId: string | undefined
): Record<string, unknown> {
  if (refusalId === undefined) return { "aria-invalid": true };
  const described = attributes["aria-describedby"];
  return {
    "aria-invalid": true,
    "aria-describedby":
      typeof described === "string" && described !== ""
        ? `${described} ${refusalId}`
        : refusalId,
  };
}

/** What {@link FieldRefusal} takes. */
export interface FieldRefusalProps {
  readonly name: string;
  readonly id: string;
  readonly className: string;
  /** The field's own refusal words, where its form gives them. */
  readonly refusal?: string;
  /** The form's general words for a refused answer. */
  readonly refused: string;
}

/**
 * Why a field was refused, in sight beside it after a post refused for it;
 * nothing otherwise.
 */
export function FieldRefusal({
  name,
  id,
  className,
  refusal,
  refused,
}: FieldRefusalProps): ReactElement | null {
  const state = useContext(SentState);
  if (state?.kind !== "refused") return null;
  const found = state.refused.find(each => each.name === name);
  if (found === undefined) return null;
  return (
    <p id={id} className={className} data-nx-form-refused="">
      {refusalWords(refusal, found, refused)}
    </p>
  );
}

/**
 * The forms whose arrival this document already announced, by page and
 * stem: an effect run twice (React's strict mode), or the page drawn again
 * by a move back to it within the app, sends no second event. A page load
 * starts it afresh.
 */
const announced = new Set<string>();

/** The key a form's arrival at its message on `pathname` is announced under. */
function announcedKey(pathname: string, stem: string): string {
  return `${pathname}#${stem}`;
}

/**
 * Record a send answered in place, whose event was just sent, so going on
 * to its form's message sends no second one. A move within this document
 * is announced here, so a move within the app that draws the page there
 * again sends nothing; a move that loads the page again is marked for that
 * load (`markLoadAfterSend`).
 */
function announceSent(stem: string, location: string): void {
  if (staysInDocument(location)) {
    announced.add(announcedKey(window.location.pathname, stem));
    return;
  }
  markLoadAfterSend(stem, location);
}

/**
 * Give `form` its current height as a floor, where going to `location` moves
 * within this document to the form's own sent message. A send that leaves
 * the page, or goes to another of its messages, leaves the form as it is. A
 * send with no script lands on a new page load already at the message, so
 * nothing moves there either.
 */
function keepHeightForSent(
  form: HTMLFormElement,
  stem: string,
  location: string
): void {
  if (!staysInDocument(location)) return;
  if (new URL(location, window.location.href).hash !== `#form-${stem}-sent`) {
    return;
  }
  form.style.minHeight = `${String(layoutHeightOf(form))}px`;
}

/**
 * `form`'s own height, as `min-height` reads a value for it: its layout
 * height (`offsetHeight`, which no transform on it or an ancestor scales),
 * less its padding and border where its `box-sizing` makes `min-height`
 * size the content box alone.
 */
function layoutHeightOf(form: HTMLFormElement): number {
  const style = window.getComputedStyle(form);
  if (style.boxSizing === "border-box") return form.offsetHeight;
  const edges = [
    style.paddingTop,
    style.paddingBottom,
    style.borderTopWidth,
    style.borderBottomWidth,
  ].reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0);
  return Math.max(form.offsetHeight - edges, 0);
}

/** Whether going to `location` moves within this document: its fragment alone differs. */
function staysInDocument(location: string): boolean {
  const next = new URL(location, window.location.href);
  const here = window.location;
  return (
    next.origin === here.origin &&
    next.pathname === here.pathname &&
    next.search === here.search
  );
}

/** The key of the mark a send answered in place leaves for the page load it makes. */
function sentMarkKey(stem: string): string {
  return `nextly-form-sent:${stem}`;
}

/**
 * Mark the page load a send answered in place makes, going on to its form's
 * message on a page load (its path or query differs from this address's),
 * so the load sends no second event: its event was sent here. A move to
 * another page, which draws no message of this form, needs no mark.
 */
function markLoadAfterSend(stem: string, location: string): void {
  if (new URL(location, window.location.href).hash !== `#form-${stem}-sent`) {
    return;
  }
  try {
    window.sessionStorage.setItem(sentMarkKey(stem), "1");
  } catch {
    // Storage refused (a private window's quota): the load may send the
    // event again, which is all that is lost.
  }
}

/** Whether a send answered in place marked this load, clearing the mark. */
function markedBySend(stem: string): boolean {
  try {
    const marked = window.sessionStorage.getItem(sentMarkKey(stem)) !== null;
    window.sessionStorage.removeItem(sentMarkKey(stem));
    return marked;
  } catch {
    return false;
  }
}

/**
 * Whether this page load was reached through a redirect, which is how the
 * receiver and the page answer an accepted plain post. A reload, a move back
 * or forward, or an address opened or linked as it is, has none.
 */
function reachedThroughRedirect(): boolean {
  const [entry] = performance.getEntriesByType("navigation");
  if (entry === undefined) return false;
  const { type, redirectCount } = entry as PerformanceNavigationTiming;
  return type === "navigate" && redirectCount > 0;
}

/**
 * Send the form's event once, where this page load is the browser coming
 * back from its accepted send: at the form's sent message
 * (`#form-<stem>-sent`), through a redirect (`reachedThroughRedirect`), and
 * not the load a send answered in place marked. The mark is cleared on the
 * first arrival at the message, redirected or not, so it never outlives the
 * load it was left for. The form is found by its
 * sent message, which every form draws, so this needs no element of its own.
 */
function useSentOnArrival(
  stem: string,
  sent: FormSentDetail | undefined
): void {
  const detail = useRef(sent);
  detail.current = sent;
  useEffect(() => {
    if (window.location.hash !== `#form-${stem}-sent`) return;
    const key = announcedKey(window.location.pathname, stem);
    if (announced.has(key)) return;
    announced.add(key);
    if (markedBySend(stem) || !reachedThroughRedirect()) return;
    const form = document.getElementById(`form-${stem}-sent`)?.closest("form");
    const sentDetail = detail.current;
    if (form === null || form === undefined || sentDetail === undefined) {
      return;
    }
    dispatchFormSent(form, sentDetail);
  }, [stem]);
}

/** What {@link FormSentSignal} takes. */
export interface FormSentSignalProps {
  /** The form's fragment stem, `<node>` or `<node>-<item>`. */
  readonly stem: string;
  /** What the form's event says. */
  readonly sent: FormSentDetail;
}

/**
 * The event of a form posting to the receiver's own address
 * (`nextly:form-sent`), sent once the browser comes back from its accepted
 * send. Draws nothing.
 */
export function FormSentSignal({ stem, sent }: FormSentSignalProps): null {
  useSentOnArrival(stem, sent);
  return null;
}
