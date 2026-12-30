/**
 * The proxy handlers plugins contribute, checked at boot and kept with each
 * plugin's context, and the one place a request is put to all of them.
 *
 * @module plugins/proxy/proxy-registry
 * @experimental
 */
import type { PluginContext, PluginDefinition } from "../plugin-context";
import { resolutionError } from "../resolution-error";

import type { PluginProxyHandler, ProxyAnswer } from "./proxy-types";

/** A handler collected from a plugin, ready to register. */
export interface CollectedProxyHandler {
  pluginName: string;
  handler: PluginProxyHandler;
}

/** A registered handler, with the context it is handed. */
interface RegisteredProxyHandler extends CollectedProxyHandler {
  ctx: PluginContext;
}

/**
 * Every enabled plugin's `contributes.proxy`, in plugin order, each checked:
 * a handler with no name, a name the plugin uses twice, or no `handle`
 * function fails the boot. Checked rather than trusted to the type, since a
 * plugin authored in JavaScript reaches here unchecked.
 */
export function collectProxyHandlers(
  plugins: readonly PluginDefinition[]
): CollectedProxyHandler[] {
  const collected: CollectedProxyHandler[] = [];
  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    const seen = new Set<string>();
    for (const handler of plugin.contributes?.proxy ?? []) {
      seen.add(checkedName(plugin.name, handler, seen));
      collected.push({ pluginName: plugin.name, handler });
    }
  }
  return collected;
}

/** The name of `handler`, refused where it cannot be registered. */
function checkedName(
  pluginName: string,
  handler: PluginProxyHandler,
  seen: ReadonlySet<string>
): string {
  const name: unknown = handler?.name;
  if (typeof name !== "string" || name.trim() === "") {
    throw resolutionError(
      "invalid-proxy-handler",
      `Plugin "${pluginName}" contributes a proxy handler with no name`,
      { pluginName }
    );
  }
  if (typeof handler.handle !== "function") {
    throw resolutionError(
      "invalid-proxy-handler",
      `Plugin "${pluginName}" contributes the proxy handler "${name}" with no handle function`,
      { pluginName, handler: name }
    );
  }
  // The optional parts asked before the start: each a function where given.
  for (const part of ["claims", "answerBeforeStart"] as const) {
    const given: unknown = handler[part];
    if (given !== undefined && typeof given !== "function") {
      throw resolutionError(
        "invalid-proxy-handler",
        `Plugin "${pluginName}" contributes the proxy handler "${name}" whose ${part} is not a function`,
        { pluginName, handler: name }
      );
    }
  }
  if (seen.has(name)) {
    throw resolutionError(
      "duplicate-proxy-handler",
      `Plugin "${pluginName}" contributes two proxy handlers named "${name}"`,
      { pluginName, handler: name }
    );
  }
  return name;
}

/**
 * Register each collected handler with the context its plugin was started
 * with. A handler whose plugin has no context (one that never started) is
 * left out.
 */
export function registerProxyHandlers(
  collected: readonly CollectedProxyHandler[],
  contexts: ReadonlyMap<string, PluginContext>
): void {
  for (const each of collected) {
    const ctx = contexts.get(each.pluginName);
    if (ctx) registerProxyHandler(each, ctx);
  }
}

/**
 * The registered handlers, on `globalThis` like the route registry, so a
 * module evaluated more than once (Next.js and Turbopack can) still reads
 * the list the boot filled.
 */
const shared = globalThis as unknown as {
  __nextly_proxyHandlers?: RegisteredProxyHandler[];
  /** Whether a start's plugins are all ready, since the last clear. */
  __nextly_proxyHandlersReady?: boolean;
};
shared.__nextly_proxyHandlers ??= [];
const registered = shared.__nextly_proxyHandlers;

/** Forget every handler, as each boot does before registering its own. */
export function clearProxyHandlers(): void {
  registered.length = 0;
  shared.__nextly_proxyHandlersReady = false;
}

/** Register a collected handler with its plugin's context. */
export function registerProxyHandler(
  collected: CollectedProxyHandler,
  ctx: PluginContext
): void {
  registered.push({ ...collected, ctx });
}

/**
 * Mark the registered handlers ready to run: called once every plugin's
 * `onReady` has finished, so no handler runs before its plugin is ready.
 */
export function markProxyHandlersReady(): void {
  shared.__nextly_proxyHandlersReady = true;
}

/**
 * Whether a start has made its handlers ready, none at all included, so the
 * Proxy can tell "no handler" from "not started yet" without waiting.
 */
export function proxyHandlersReady(): boolean {
  return shared.__nextly_proxyHandlersReady === true;
}

/** Whether any plugin contributes a handler, so a site with none does no work. */
export function hasProxyHandlers(): boolean {
  return registered.length > 0;
}

/**
 * Set each of `from`'s headers on `into` under its lower-case name: header
 * names are case-insensitive, so a later plugin's value for a header replaces
 * an earlier one's however either spells it.
 */
function mergeHeaders(
  into: Record<string, string>,
  from: Record<string, string> | undefined
): void {
  for (const [name, value] of Object.entries(from ?? {})) {
    into[name.toLowerCase()] = value;
  }
}

/** What every handler said about one request, put together. */
export interface CombinedProxyAnswer {
  response?: Response;
  /** The same-origin address the request is served from, made whole. */
  rewrite?: URL;
  headers: Record<string, string>;
  requestHeaders: Record<string, string>;
}

/**
 * `rewrite` read against `request`'s address, where it stays on the
 * request's own origin; else none. A path such as `//other.example/x`, or
 * one a backslash turns into it, reads as another host, and is passed over.
 */
function sameOriginRewrite(
  request: Request,
  rewrite: unknown
): URL | undefined {
  if (typeof rewrite !== "string" || rewrite === "") return undefined;
  const asked = new URL(request.url);
  let target: URL;
  try {
    target = new URL(rewrite, asked);
  } catch {
    return undefined;
  }
  return target.origin === asked.origin ? target : undefined;
}

/**
 * Handlers' answers to `request`, in plugin order, put together: the first
 * final answer (a `response`, or a `rewrite` that stays on the request's
 * origin) answers, and headers are merged, a later handler's value for one
 * replacing an earlier one's. The one rule the Proxy combines answers by,
 * before Nextly has started and after.
 */
export function combineProxyAnswers(
  request: Request,
  answers: readonly (ProxyAnswer | undefined | null)[]
): CombinedProxyAnswer {
  const combined: CombinedProxyAnswer = { headers: {}, requestHeaders: {} };
  for (const answer of answers) {
    if (answer === undefined || answer === null) continue;
    if (combined.response === undefined && combined.rewrite === undefined) {
      if (answer.response !== undefined) {
        combined.response = answer.response;
      } else {
        const rewrite = sameOriginRewrite(request, answer.rewrite);
        if (rewrite !== undefined) combined.rewrite = rewrite;
      }
    }
    mergeHeaders(combined.headers, answer.headers);
    mergeHeaders(combined.requestHeaders, answer.requestHeaders);
  }
  return combined;
}

/**
 * Put `request` to every registered handler, all at once, and combine their
 * answers in plugin order ({@link combineProxyAnswers}): the first response
 * or same-origin rewrite answers, and headers are merged. A
 * handler that throws is logged through its own plugin's logger and passed
 * over, so one plugin's failure never stops the site serving pages.
 */
export async function answerProxyRequest(
  request: Request
): Promise<CombinedProxyAnswer> {
  const handlers = [...registered];
  // Loaded with the first request a started site answers, not with this module: the Proxy's own
  // code stays light until Nextly has started.
  const { withTransactionBoundsDefault } = await import(
    "../../database/transaction-bounds"
  );
  const answers = await Promise.all(
    handlers.map(async ({ pluginName, handler, ctx }) => {
      try {
        // Held to the site's transaction bounds, as a route's request is, and with it what the
        // handler leaves running after its answer: a serverless host may suspend the process
        // inside such a write, and only the database can then end its transaction.
        return await withTransactionBoundsDefault(() =>
          handler.handle(request, ctx)
        );
      } catch (error) {
        ctx.logger.error("A proxy handler failed; the request goes on", {
          plugin: pluginName,
          handler: handler.name,
          error,
        });
        return undefined;
      }
    })
  );
  return combineProxyAnswers(request, answers);
}
