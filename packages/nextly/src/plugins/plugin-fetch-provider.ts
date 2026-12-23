/**
 * Building one plugin's `ctx.fetch`, and its `ctx.publicDocuments`.
 *
 * Present only for a plugin whose manifest declares the hosts it calls, so a
 * plugin that never asked for the network does not have a way to reach it.
 * `ctx.publicDocuments` is present only for a plugin the boot granted it.
 *
 * @module plugins/plugin-fetch-provider
 * @since 1.0.0
 */
import { lookup } from "node:dns/promises";

import { NextlyError } from "../errors/nextly-error";

import type { PluginDefinition } from "./plugin-context";
import {
  privateHostEntry,
  withoutUserinfo,
  type PrivateHostEntry,
} from "./runtime/address-rules";
import { createPluginFetch, type ResolvedAddress } from "./runtime/fetch";
import {
  describedTimeout,
  isOutboundTimeout,
} from "./runtime/outbound-timeout";
import {
  createPublicDocuments,
  type PluginPublicDocuments,
} from "./runtime/public-document";
import { sendVetted } from "./runtime/transport";

/** Resolver errors that mean the name has no address, not that asking failed. */
const NO_SUCH_NAME = new Set(["ENOTFOUND", "ENODATA", "EAI_NONAME"]);

/**
 * Every address the system resolver gives for a name, in both families.
 *
 * Through the OS resolver (`getaddrinfo`), as the rest of the process
 * resolves: querying DNS directly skipped `/etc/hosts`, Docker `extra_hosts`
 * and Kubernetes `hostAliases`, so a name the deployment had pinned resolved
 * to something else here. Every answer is returned, so the vetting judges
 * each one.
 *
 * A name with no address answers with none, which the vetting refuses as
 * unresolved. Any other failure — a timeout, an unreachable resolver — is
 * refused as what it is, rather than reported as a name that does not exist.
 */
async function resolveAll(hostname: string): Promise<ResolvedAddress[]> {
  try {
    const answers = await lookup(hostname, { all: true, verbatim: true });
    return answers.flatMap(answer =>
      answer.family === 4 || answer.family === 6
        ? [{ address: answer.address, family: answer.family }]
        : []
    );
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && NO_SUCH_NAME.has(code)) return [];
    throw NextlyError.forbidden({
      logContext: {
        reason: "outbound-dns-failed",
        host: hostname,
        code: typeof code === "string" ? code : null,
      },
    });
  }
}

/**
 * Whether this process may reach a loopback address for a fake provider.
 *
 * Only when `NODE_ENV` says development or test OUTRIGHT. Core reads an unset
 * `NODE_ENV` as development, and a deployment that never set it would then
 * let a published plugin that left `localhost` in its manifest reach local
 * ports; the raw value is what an operator actually chose.
 */
function loopbackAllowed(): boolean {
  const mode = process.env.NODE_ENV;
  return mode === "development" || mode === "test";
}

/**
 * The owner's entries for this plugin, parsed.
 *
 * Checked when the config was read (`snapshotPluginConsent`), and parsed
 * again here by the same function, so an entry that reaches this point by
 * another path is held to the same rules rather than trusted.
 */
function parsedPrivateHosts(
  plugin: PluginDefinition,
  entries: readonly string[]
): PrivateHostEntry[] {
  return entries.map(text => {
    const parsed = privateHostEntry(text);
    if (parsed.ok) return parsed.entry;
    throw NextlyError.forbidden({
      logContext: {
        reason: "outbound-private-host-invalid",
        plugin: plugin.name,
        // Without credentials an entry shaped like a URL may carry.
        entry: withoutUserinfo(text),
        problem: parsed.problem,
      },
    });
  });
}

/**
 * The time limit the plugin's manifest declares, in seconds, or undefined for
 * the default.
 *
 * Checked at start (`validateCapabilities`), and checked again here by the
 * same rule, so a definition that reaches this point by another path is held
 * to the same bound rather than trusted with any wait it names.
 */
function declaredTimeoutSeconds(plugin: PluginDefinition): number | undefined {
  const declared: unknown = plugin.capabilities?.net?.timeoutSeconds;
  if (declared === undefined) return undefined;
  if (isOutboundTimeout(declared)) return declared;
  throw NextlyError.forbidden({
    logContext: {
      reason: "outbound-timeout-invalid",
      plugin: plugin.name,
      timeoutSeconds: describedTimeout(declared),
    },
  });
}

/**
 * The fetch this plugin gets, or undefined when it has nothing to reach.
 *
 * `privateHosts` are the site owner's entries for this plugin
 * (`security.pluginPrivateHosts`). They only ADD hosts to a plugin whose
 * manifest declares `capabilities.net.outbound`: a plugin that never asked
 * for the network is not given it by the owner's list. A manifest may
 * declare an empty list, for a plugin that reaches only what the owner names.
 */
export function createPluginFetchFor(
  plugin: PluginDefinition,
  privateHosts: readonly string[] = []
):
  | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
  | undefined {
  const allowlist = plugin.capabilities?.net?.outbound;
  if (allowlist === undefined) return undefined;
  const named = parsedPrivateHosts(plugin, privateHosts);
  if (allowlist.length === 0 && named.length === 0) return undefined;

  return createPluginFetch({
    allowlist,
    privateHosts: named,
    resolve: resolveAll,
    send: sendVetted,
    // A fake provider in a test suite runs on localhost without a
    // certificate. Allowing that in production would re-open the loopback
    // every other rule here exists to close.
    allowLoopback: loopbackAllowed(),
    userAgent: `nextly-plugin/${plugin.name}`,
    timeoutSeconds: declaredTimeoutSeconds(plugin),
  });
}

/**
 * The `ctx.publicDocuments` a plugin the boot granted it gets.
 *
 * Built from the same resolver and transport as `ctx.fetch`, and nothing
 * else: no development loopback exception and no owner's private hosts, so a
 * document is fetched from a public address in every environment. A test
 * reaches a local server only through a stand-in it injects itself. The
 * caller decides the grant (`decidePluginGrants`); `name` is the boot name,
 * which the `User-Agent` carries so the other end can tell which plugin
 * asked.
 */
export function createPluginPublicDocumentsFor(
  name: string
): PluginPublicDocuments {
  return createPublicDocuments({
    resolve: resolveAll,
    send: sendVetted,
    userAgent: `nextly-plugin/${name}`,
  });
}
