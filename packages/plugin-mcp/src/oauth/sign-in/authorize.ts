/**
 * `GET <door>/oauth/authorize`: where an AI app sends a person's browser to
 * begin.
 *
 * Nothing leaves the site here and nothing is fetched. A request that can't
 * be read ends on a page of this site; a person who isn't signed in goes to
 * the admin's sign-in page and comes back to this same address; and a signed-in
 * person's request is kept for 10 minutes and the browser sent to the consent
 * page with the handle to it.
 *
 * @module oauth/sign-in/authorize
 */
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";

import { connectState } from "./access";
import { problemPage, sendTo } from "./answers";
import { readAuthorizeRequest } from "./authorize-request";
import { keepRequest } from "./request-handle";
import { addressOf, siteHostsFor, type SignInServing } from "./serving";

/** The admin's sign-in page, which opens `next` once someone signs in. */
const SIGN_IN_PAGE = "/admin/login";

/** Answer a browser an AI app sent to authorize. */
export async function authorize(
  request: Request,
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<Response> {
  const address = addressOf(serving);
  const { pathname, search, searchParams } = new URL(request.url);
  const read = readAuthorizeRequest(searchParams, {
    resource: address.resource,
    siteHosts: siteHostsFor(ctx, serving),
  });
  if (!read.ok) {
    ctx.logger.info("An AI app's sign-in request can't be read", {
      reason: read.reason,
    });
    return problemPage(400, read.message);
  }

  const person = await ctx.auth.currentUser(request);
  if (person === null) {
    // Nobody is asked to sign in only to be told so. A signed-in person is told
    // on the consent page, which can also say who may change it.
    const { open } = await connectState(ctx, serving.parts.aiAccess);
    if (!open) return problemPage(403, "AI apps can't connect right now.");
    // The request's own address, query and all, so it is read again as it
    // came; the sign-in page returns only to addresses inside the admin.
    const next = new URLSearchParams({ next: `${pathname}${search}` });
    return sendTo(`${SIGN_IN_PAGE}?${next.toString()}`);
  }

  const handle = await keepRequest(ctx.security, read.request, person.id);
  const query = new URLSearchParams({ request: handle });
  return sendTo(`${serving.parts.consentPage}?${query.toString()}`);
}
