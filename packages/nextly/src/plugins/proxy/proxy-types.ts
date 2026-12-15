/**
 * What a plugin contributes to the site's Proxy (`contributes.proxy`): a
 * handler asked about every request the app's `proxy.ts` sends through
 * `createNextlyProxy`, before the page is served.
 *
 * @module plugins/proxy/proxy-types
 * @experimental
 */
import type { PluginContext } from "../plugin-context";

/**
 * @experimental What a proxy handler says about one request. Every part is
 * optional, and an answer with none, like `undefined`, leaves the request as
 * it was.
 */
export interface ProxyAnswer {
  /**
   * Answer the request with this response instead of serving the page, as a
   * redirect does. The first handler, in plugin order, to give one answers.
   */
  response?: Response;
  /**
   * Serve the request from this address of the same site instead, as
   * `NextResponse.rewrite` does: a path such as `/admin/api/files?name=a`,
   * read against the request's own address. The visitor's address stays the
   * one asked, and the site's own Proxy is not called. The first handler, in
   * plugin order, to give a `response` or a `rewrite` answers; a rewrite to
   * another origin is passed over, as if the handler had given none, so a
   * handler can never send a request off the site.
   */
  rewrite?: string;
  /**
   * Headers set on whatever is served: the page, prerendered ones included,
   * the response a handler answered with, or the address a rewrite serves.
   * A later plugin's value for a header replaces an earlier one's.
   */
  headers?: Record<string, string>;
  /**
   * Headers added to the request the page is rendered for, which the page
   * reads with `headers()`. Never sent to the visitor.
   */
  requestHeaders?: Record<string, string>;
}

/**
 * @experimental One handler of `contributes.proxy`.
 *
 * It runs on every request the site's Proxy matches, so keep it short: a
 * page waits for every handler before it is served. A handler that throws is
 * logged and passed over, and the page is served as if it had answered
 * nothing.
 */
export interface PluginProxyHandler {
  /** Names the handler in logs. Unique within the plugin. */
  name: string;
  /**
   * Whether `request` is one only this handler can answer: an address no
   * page of the site serves, such as a file the plugin makes. Asked before
   * Nextly has started, with no context, so it reads the request alone and
   * must be quick. Where it says yes, a Proxy still starting waits for the
   * start, up to a limit, rather than send the request on to a page that
   * would answer not found; every other request is never held. A handler
   * without it is never waited for.
   */
  claims?(request: Request): boolean;
  /**
   * What to answer `request` with before Nextly has started, where the
   * request alone says: asked with no context, so it reads the request alone
   * and must be quick, as `claims` is. Where it gives a `response` or a
   * `rewrite`, that is the answer, sent at once without waiting for the
   * start, and no handler's `handle` is asked; anything else is left to
   * `handle` once Nextly has started. Never asked once Nextly has started:
   * `handle` answers from then on, in plugin order with every other
   * handler. One that throws answers nothing. Nor asked where the
   * deployment's environment can't start Nextly at all (a preview built
   * without a database): there the Proxy lets every request through.
   */
  answerBeforeStart?(request: Request): ProxyAnswer | undefined;
  /**
   * Asked about `request` with the plugin's own context. Return what to do,
   * or nothing to leave the request alone.
   */
  handle(
    request: Request,
    ctx: PluginContext
  ): ProxyAnswer | undefined | Promise<ProxyAnswer | undefined>;
}
