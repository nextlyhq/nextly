"use server";

/**
 * `@nextlyhq/blocks-react/form-send` — the server function a page's forms
 * post to, on a route that can run one (`PageForms.send`).
 *
 * The post is taken through the page builder's receiver, every check its
 * own address applies included (`SiteFormsService.take`), so a post here is
 * no easier to send than one there. A refused post comes back as the
 * form's next state, drawn with every refused field and the visitor's
 * answers; anything else goes where the receiver's own answer goes: with no
 * script, as a redirect, so reloading the page sends nothing again; with
 * one, as the address the form's own script then loads.
 *
 * Its own entry, because a server function's module must keep its
 * `"use server"`, which a bundler drops from a module folded into a chunk.
 *
 * @module form-send
 */

import { headers } from "next/headers";
import { redirect, RedirectType } from "next/navigation";
import { requireNextly } from "nextly/runtime";

import { FORM_SCRIPT_FIELD, type FormSendState } from "./forms-context";
import { offeredSiteForms } from "./resolver";

/**
 * React's own parts of a form action's post, which name the server function
 * and its form's state and are never a visitor's answer.
 */
const REACT_ACTION_PART = "$ACTION_";

/** Take one post of a form on its own page. */
export async function sendPageForm(
  _previous: FormSendState,
  posted: FormData
): Promise<FormSendState> {
  const service = offeredSiteForms(requireNextly().plugins);
  // A route offers this function only where the page builder takes posts
  // on the page; one that stopped between the render and the post fails
  // rather than sending past the receiver.
  if (typeof service?.take !== "function") {
    throw new Error("This site takes no form posts on its pages.");
  }
  const scripted = posted.get(FORM_SCRIPT_FIELD) === "1";
  const entries = [...posted.entries()].filter(
    ([name]) =>
      name !== FORM_SCRIPT_FIELD && !name.startsWith(REACT_ACTION_PART)
  );
  // The post's own headers, which the receiver's checks read: the browser's
  // site mark and the visitor's address. Its body is already `posted`.
  const request = new Request("https://form.post.invalid/", {
    method: "POST",
    headers: new Headers(await headers()),
  });
  const taken = await service.take(entries, request);
  if (taken.kind === "refused" || scripted) return taken;
  redirect(taken.location, RedirectType.replace);
}
