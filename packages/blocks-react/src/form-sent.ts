/**
 * The event a Form block sends once a visitor's send is accepted, for a
 * site's own script to hook: an analytics conversion, a tag manager's
 * trigger, a message of its own.
 *
 * It is a DOM `CustomEvent` named {@link FORM_SENT_EVENT}, dispatched on the
 * `<form>` element and bubbling, so a listener on `document` hears every
 * form on the page and `event.target` is the form itself. Only an accepted
 * send dispatches it, never a refused, closed or failing one; it carries
 * which form was sent and nothing the visitor typed.
 *
 * Its own module with no React, so the root entry and the client entry
 * share one name and one shape.
 *
 * @module form-sent
 */

/** The name of the event a Form sends once a send is accepted. */
export const FORM_SENT_EVENT = "nextly:form-sent";

/**
 * What the event says about the form sent (`event.detail`): never an answer
 * the visitor gave.
 *
 * @experimental Settles with the page's own form posts.
 */
export interface FormSentDetail {
  /** The Form block's id on its page. */
  readonly block: string;
  /** The entry's position, for a form a list draws once per entry. */
  readonly item?: string;
  /**
   * The form picked from a provider: the provider's id and its own
   * reference to the form. Absent for a form with the block's own fields.
   */
  readonly form?: { readonly provider: string; readonly ref: string };
}

/**
 * Listen for every accepted send on the page: `listener` is called with the
 * event's detail and the form element sent. Answers the call that stops
 * listening, so it fits a React effect's cleanup as it is.
 *
 * @experimental Settles with the page's own form posts.
 */
export function onFormSent(
  listener: (detail: FormSentDetail, form: HTMLFormElement) => void,
  target: Pick<
    EventTarget,
    "addEventListener" | "removeEventListener"
  > = document
): () => void {
  const heard = (event: Event): void => {
    if (!(event instanceof CustomEvent)) return;
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    listener(event.detail as FormSentDetail, form);
  };
  target.addEventListener(FORM_SENT_EVENT, heard);
  return () => target.removeEventListener(FORM_SENT_EVENT, heard);
}

/**
 * Send the event on `form`: bubbling, so `document` hears it. Through the
 * prototype's own method: a control named `dispatchEvent` is the form's
 * property of that name, and would be called in its place.
 */
export function dispatchFormSent(
  form: HTMLFormElement,
  detail: FormSentDetail
): void {
  EventTarget.prototype.dispatchEvent.call(
    form,
    new CustomEvent<FormSentDetail>(FORM_SENT_EVENT, { bubbles: true, detail })
  );
}
