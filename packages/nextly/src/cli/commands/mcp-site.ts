/**
 * `nextly mcp --site <name>`: the tools served through a saved site's command door, with an agent
 * pass, under the site's live rules.
 *
 * The site is reached as every command reaches one (`cli/door-client/site-run`): its discovery
 * document first, so a site whose AI access is Off is named and nothing else is tried, then this
 * machine's sign-in, with an agent pass asked for or reused under it. The server is always an
 * agent's, whoever started it, so the run is an agent's even at a terminal: a person's own
 * sign-in is never what the tools send. Nothing of this machine's database is named, read or
 * opened. Each call is one run on the site's door, which holds it to the person's permissions,
 * the site's AI access level, its limits and its approval page.
 *
 * @module cli/commands/mcp-site
 * @experimental
 */
import { NextlyError } from "../../errors/nextly-error";
import { CORE_OPERATIONS } from "../../operations/core";
import { assembleOperationList } from "../../operations/list";
import type { ListedOperation } from "../../operations/list";
import { pluginOperationSources } from "../../plugins/plugin-operations";
import { agentLabel } from "../door-client/agent-label";
import {
  liveLine,
  reachSite,
  realSiteDoorDeps,
  runOnSite,
  type SiteCaller,
  type SiteDoorDeps,
  type SiteRunAnswer,
} from "../door-client/site-run";
import type { loadConfig } from "../utils/config-loader";

import {
  heldRefusal,
  refusalForAgent,
  toolNamesOf,
  type McpOperationSource,
  type McpOutcome,
} from "./mcp-door";

type LoadedConfig = Awaited<ReturnType<typeof loadConfig>>;

/** What the site door hands the stdio export. */
export interface SiteDoor {
  readonly source: McpOperationSource<SiteCaller>;
  /** Who the tools act as there, by name: the person, and the agent the pass names. */
  readonly caller: SiteCaller;
  /** The site's address, for admin links in answers. */
  readonly adminOrigin: string;
  /** The line naming the site and who the tools act as there. */
  readonly line: string;
}

/**
 * The outside world of a saved site's door for the server: as every command reaches one, but
 * always as the agent the command line found (or "an agent"), so the credential is an agent pass.
 */
export function agentSiteDeps(
  projectFolder: string,
  detected: string | null
): SiteDoorDeps {
  return {
    ...realSiteDoorDeps(projectFolder),
    runner: () =>
      Promise.resolve({
        kind: "agent" as const,
        agent: detected ?? "none",
        label: agentLabel(detected),
      }),
  };
}

/** A run's answer from the door, as the adapter reads it, or the refusal it ends with. */
function siteOutcomeForAgent(answer: SiteRunAnswer): McpOutcome {
  if (answer.status === "done") {
    return {
      result: answer.result ?? null,
      ...(answer.page === undefined
        ? {}
        : {
            page: {
              next: answer.page.next,
              limit: answer.page.limit,
              ...(answer.page.total === null
                ? {}
                : { total: answer.page.total }),
              truncated: answer.page.truncated,
            },
          }),
    };
  }
  if (answer.status === "held" && answer.approval !== undefined) {
    throw heldRefusal(answer.approval);
  }
  // A long operation's run started on the site, or a plan where none was asked for. No tool the
  // adapter serves is long today, and following a site's run from here is not built, so it is
  // answered as core's internal error rather than as a result it is not.
  throw NextlyError.internal({
    logContext: { reason: "mcp-site-answer-unserved", status: answer.status },
  });
}

/**
 * Reaches the saved site `name` for the server, or throws the refusal that says why not: not
 * saved, AI access Off (named, and nothing else tried), not signed in, no shared protocol
 * version. The tools are the project's operations the site's door offers.
 */
export async function openSiteDoor(
  name: string,
  loaded: LoadedConfig,
  deps: SiteDoorDeps
): Promise<SiteDoor> {
  const site = await reachSite(name, deps);
  const list = await assembleOperationList({
    core: CORE_OPERATIONS,
    plugins: pluginOperationSources(loaded.config.plugins ?? []),
  });
  // Only what the site's door offers, as its discovery document says: a tool for an operation the
  // site doesn't run would be refused on every call.
  const offered = new Set(site.discovery.operations.map(op => op.id));
  const operations: readonly ListedOperation[] = list.operations.filter(op =>
    offered.has(op.id)
  );
  // The reached site, its credential with it, stays here: the server is handed who the tools act
  // as by name, and each run sends the credential from this closure.
  const source: McpOperationSource<SiteCaller> = {
    operations,
    toolNameOf: toolNamesOf(list.operations),
    run: (operation, input) =>
      runOnSite(
        site,
        { operation: operation.id, input, dryRun: false },
        deps.fetch
      ).then(siteOutcomeForAgent, (error: unknown) => {
        throw refusalForAgent(error);
      }),
  };
  return {
    source,
    caller: site.caller,
    adminOrigin: new URL(site.saved.url).origin,
    line: liveLine(site),
  };
}
