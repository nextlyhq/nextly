/**
 * `@nextlyhq/plugin-mcp` — the first-party Model Context Protocol server for
 * Nextly.
 *
 * EXPERIMENTAL. The surface lands in small reviewable pieces rather than as one
 * drop. What is here is the address and five tools on it: `get_initial_context`,
 * which tells a connecting agent what its own credential may read, three reads of
 * review state, and `submit_for_review`, the one tool that writes, which only
 * submits for review. No resource and no prompt is registered, and no tool
 * approves, requests changes, publishes or changes a workflow.
 *
 * Beside the endpoint is AI apps signing in with OAuth (`oauth/`): the table
 * of apps the site knows (`mcp__apps`), the rules a client ID and a return
 * address are held to, apps a person who manages AI access adds by hand, the
 * record of the connections people make with them (`connections/`), the apps
 * the site blocks (`blocks/`), and the authorization server
 * (`oauth/sign-in/`). A site is given all of it together, where its config lists
 * the plugin in `auth.aiAppPassPlugins`, and only with every part sign-in needs
 * (`oauth/sign-in/parts.ts`). This version doesn't bring them all, so a site
 * has none of it yet, listed or not: no table, no migration, no route.
 *
 * Installing the package still changes nothing. The endpoint exists only once
 * an operator passes `enabled: true`, and while it is off the plugin
 * contributes no route at all, which `__tests__/plugin.test.ts` asserts rather
 * than leaves to be believed.
 *
 * Framework-agnostic by construction. The protocol surface is a request
 * handler, so nothing here couples to `next` or `react` and a headless install
 * exposes exactly what one running the admin panel does.
 *
 * @module plugin
 */
import {
  definePlugin,
  routePathIsLiteral,
  type PluginAllowedPart,
  type PluginContext,
  type PluginDefinition,
  type PluginRoute,
} from "@nextlyhq/plugin-sdk";

import {
  AI_APPS_PAGE,
  AI_GROUP,
  CONSENT_PAGE,
  type McpClientConfig,
} from "./admin/contract";
import { BLOCKS_AUDIT, blockedAppsRoutes } from "./blocks/routes";
import { connectionFilters } from "./connections/log-filters";
import { appHostOf } from "./connections/recorder";
import { connectedAppsSource } from "./connections/source";
import { CALL_LIMIT_RULES } from "./limits/call-limits";
import { APPS_AUDIT, appsByHandRoutes } from "./oauth/apps-by-hand";
import { FORGET_SCHEDULE, forgetJob } from "./oauth/document-rows";
import { CLIENT_DOCUMENT_LIMIT_RULES } from "./oauth/registry";
import { signInAddress, type SignInAddress } from "./oauth/sign-in/address";
import { SIGN_IN_AUDIT } from "./oauth/sign-in/audit";
import { returnsToSite } from "./oauth/sign-in/client-check";
import { endpointChallenge } from "./oauth/sign-in/metadata";
import {
  completeSignInParts,
  SHIPPED_SIGN_IN_PARTS,
  type SignInParts,
} from "./oauth/sign-in/parts";
import { consentRequestRoute, signInRoutes } from "./oauth/sign-in/routes";
import {
  clientCheckDeps,
  endConnections,
  passesOf,
  type SignInServing,
} from "./oauth/sign-in/serving";
import { TOKEN_LIMIT_RULES } from "./oauth/sign-in/token-limits";
import { mcpSchema, mcpSchemaPlugin } from "./schema/definition";
import { aiAppsPageRoute } from "./settings/ai-apps-page";
import { resolveAllowedHosts } from "./transport/allowed-hosts";
import { mcpEndpointRoutes } from "./transport/endpoint";

// Read from the manifest so the declared version cannot drift from what ships.
// A hand-copied string agrees on the day it is written; this is the same reason
// the other first-party plugins read theirs. The schema's definition reads it
// from `package.json` once, with a static import, which resolves the same way
// whether the plugin is loaded built or from source; this takes it from there.
const PLUGIN_VERSION: string = mcpSchemaPlugin.version;

/** The endpoint's address within the host application's Nextly handler mount. */
const DEFAULT_ENDPOINT_PATH = "/mcp";

/** Where a scaffolded application mounts its Nextly handlers. */
const DEFAULT_API_ROUTE = "/admin/api";

export interface McpPluginOptions {
  /**
   * Serve the protocol endpoint. Defaults to `false`, and stays the default
   * while the surface is experimental.
   *
   * Off is the only safe default for this one. What it exposes is an install's
   * schema and content to any client that can reach the route, so a version
   * bump that silently began serving would widen what is readable without
   * anybody deciding to. An operator turns this on.
   */
  enabled?: boolean;
  /**
   * Hostnames the endpoint may be reached on.
   *
   * A request addressed to any other name is refused, which is what makes a
   * name an attacker controls useless even when it resolves to this server. Any
   * form of an address is accepted and reduced to its hostname, so
   * `https://cms.example.com`, `cms.example.com` and `cms.example.com:3000` are
   * one entry; IPv6 needs its brackets (`[::1]`).
   *
   * Left unset, the endpoint answers on the hostname of `NEXT_PUBLIC_APP_URL`,
   * which is the address the install already states about itself. With neither,
   * it answers only on localhost, so a development install works and a deployed
   * one that has said nothing about its address refuses rather than guesses.
   *
   * Setting this REPLACES that default rather than adding to it. Naming your
   * own hostnames is a statement about which names are legitimate, and a list
   * that quietly kept localhost would not be the list you wrote.
   */
  allowedHosts?: string[];
  /**
   * Where the endpoint answers, within the host application's Nextly handler
   * mount. Defaults to `/mcp`, so an app serving Nextly from `/admin/api`
   * publishes `https://<host>/admin/api/mcp`.
   *
   * A path core itself serves will NOT reach this endpoint. Core answers first
   * and consults root-mounted plugin routes only where it serves nothing, which
   * is deliberate: it is what stops a plugin taking over `/collections` by
   * declaring it, and it is why core keeps no list of reserved prefixes for a
   * plugin to check against. The consequence to know is that the shadowing is
   * per METHOD, so a path core serves for `GET` and not for `DELETE` would send
   * half this endpoint's traffic somewhere else. Pick a path core does not
   * serve; `/mcp` is the default because it is one.
   */
  path?: string;
  /**
   * Where the host application mounts its Nextly handlers. Defaults to
   * `/admin/api`, as a scaffolded project does.
   *
   * Only AI apps signing in needs it: the tokens they are given name the
   * endpoint by its whole address, which the plugin can't learn from its own
   * routes. It must be inside `/admin`, where the browser sends the admin's
   * session, since a person allows an app while signed in there.
   *
   * @experimental
   */
  apiRoute?: string;
}

/**
 * Refuse a path that cannot address one endpoint, at the moment it is written.
 *
 * Shape only, and the limit is worth stating rather than leaving to look like
 * more: this cannot tell whether core serves the path, because core keeps no
 * list to ask — its own answer coming first IS the mechanism, so a list here
 * would be a second one, drifting behind every route core adds. What it does
 * catch is the class it can decide, at config time rather than as a 404 an
 * operator has to explain.
 *
 * Whether a path names one address or a family of them is the MATCHER's
 * question, and `routePathIsLiteral` is the matcher answering it. Deciding it
 * here instead was a second grammar: the first attempt refused every `:`, which
 * is stricter than the rule that routes, so `/mcp:v1` was rejected although it
 * addresses exactly one URL. Agreeing with the matcher today is not the
 * property worth having, since two predicates that agree are still two.
 */
function endpointPathOrRefuse(path: string): string {
  const problem = !path.startsWith("/")
    ? "must start with `/`"
    : !routePathIsLiteral(path)
      ? "must name one address, not a `:param` pattern"
      : path.length > 1 && path.endsWith("/")
        ? "must not end with `/`"
        : path === "/"
          ? "must name a path under the Nextly handler mount, not the mount itself"
          : null;

  if (problem === null) return path;

  // A plain error on purpose. `NextlyError`'s public messages are canonical by
  // design, because they shape an HTTP response — and this never reaches one:
  // it fires while the developer's own config is being evaluated, where the
  // message IS the fix. A canonical "Validation failed." there would be a 404
  // with extra steps.
  throw new Error(
    `@nextlyhq/plugin-mcp: \`path\` ${problem}. Received ${JSON.stringify(path)}.`
  );
}

/**
 * Refuse a handler mount no signed-in person's session reaches, or one that
 * isn't written as a request reaches it, while the config is evaluated.
 */
function apiRouteOrRefuse(apiRoute: string): string {
  const problem = !apiRoute.startsWith("/admin/")
    ? "must be inside `/admin`"
    : !/^(?:\/[A-Za-z0-9_-]+)+$/.test(apiRoute)
      ? "must be a plain path, with no trailing `/`"
      : null;
  if (problem === null) return apiRoute;
  // A plain error, for the reason `endpointPathOrRefuse` gives.
  throw new Error(
    `@nextlyhq/plugin-mcp: \`apiRoute\` ${problem}. Received ${JSON.stringify(apiRoute)}.`
  );
}

/** What AI apps signing in brings to the plugin. */
interface AiApps {
  /** The part that comes where the site lists the plugin (`whenAllowed`). */
  readonly part: PluginAllowedPart;
  /** What the admin's pages ask first, there either way as the pages are. */
  readonly routes: PluginRoute[];
  /** How the endpoint takes apps' passes: in force with the part alone. */
  readonly acceptsPass: NonNullable<PluginRoute["acceptsPass"]>;
  /** What the admin is given either way: core draws no page of a part. */
  readonly admin: NonNullable<PluginDefinition["contributes"]>["admin"];
}

/**
 * What AI apps signing in need of a site: the tables, their migrations and the
 * version they reach, the routes of apps added by hand, blocked apps and
 * sign-in, what those record and reserve, the connections core lists and
 * revokes, the job that forgets apps nobody uses, and the passes asked of
 * core. One part, so a site has all of it or none: it comes with the site's own
 * line in `auth.aiAppPassPlugins`, and without that line the plugin serves the
 * endpoint to API keys alone, with no table and nothing to migrate.
 *
 * The page a person allows an app on, and Settings › AI › AI apps, are there
 * either way, each with the one route it asks first, which says that sign-in is
 * off where it is.
 *
 * The endpoint takes apps' passes with the same line and not without it: core
 * lends the passes only to a plugin the site lists, so without it the endpoint
 * answers everyone as it always has.
 *
 * The door's address is registered in `init`, the one time core takes it,
 * and core's answer is the one string sign-in names it by from then on.
 */
function aiAppsOf(
  parts: SignInParts,
  allowedHosts: readonly string[],
  path: string,
  doorPath: string
): AiApps {
  let address: SignInAddress | null = null;
  let started: PluginContext | null = null;
  const serving: SignInServing = {
    parts,
    allowedHosts,
    address: () => address,
  };
  return {
    routes: [
      consentRequestRoute(path, serving),
      aiAppsPageRoute(serving, doorPath),
    ],
    acceptsPass: {
      // Every tool learns whom it works for from the agent (`tools/answer`).
      actsOnlyThroughAgent: true,
      audience: () => address?.resource ?? null,
      // The record decides, at every address of the site: core ends a pass only
      // for the address that issued it.
      stands: (ctx, pass) => parts.recorder.stands(ctx, pass.connectionId),
      challenge: credential =>
        address === null ? "Bearer" : endpointChallenge(address, credential),
    },
    admin: {
      settingsGroups: [{ ...AI_GROUP }],
      // For everyone who may open the Settings: its route asks for a role.
      settingsPages: [{ ...AI_APPS_PAGE, group: AI_GROUP.id }],
      // The page a person allows an app on, reached from an app's request alone.
      pages: [
        {
          ...CONSENT_PAGE,
          section: "none",
          frame: "solo",
          forbidsFraming: true,
        },
      ],
      clientConfig: { endpoint: path } satisfies McpClientConfig,
    },
    part: {
      schemaVersion: mcpSchemaPlugin.schemaVersion,
      capabilities: { auth: { aiAppPasses: true } },
      init: ctx => {
        address = signInAddress(passesOf(ctx).registerAudience(doorPath));
        started = ctx;
      },
      contributes: {
        schema: mcpSchema,
        connections: [connectedAppsSource(serving)],
        routes: [
          // Apps added by hand, under the endpoint's own address.
          ...appsByHandRoutes(path, {
            endConnections: (ctx, clientId) =>
              endConnections(ctx, serving, { clientId }),
            // A site with no address of its own signs nobody in.
            isOnSite: (ctx, uri) =>
              address !== null &&
              returnsToSite(uri, clientCheckDeps(ctx, serving)),
          }),
          ...signInRoutes(path, serving),
          ...blockedAppsRoutes(path, serving),
        ],
        // Only sign-in meets apps that publish their own details.
        jobs: [forgetJob(() => started)],
        schedules: [FORGET_SCHEDULE],
        // What a client metadata document fetch, and a token request, reserve on.
        limits: { ...CLIENT_DOCUMENT_LIMIT_RULES, ...TOKEN_LIMIT_RULES },
        audit: {
          kinds: [
            ...APPS_AUDIT.kinds,
            ...SIGN_IN_AUDIT.kinds,
            ...BLOCKS_AUDIT.kinds,
          ],
          // The log narrowed to one app, or to one connection.
          filters: connectionFilters(() => started),
        },
      },
    },
  };
}

/**
 * The Nextly plugin.
 *
 * Takes its options now so that enabling the surface later is a value change
 * rather than a signature change for everyone who has already installed it.
 */
export function mcpPlugin(options: McpPluginOptions = {}): PluginDefinition {
  return buildMcpPlugin(options, SHIPPED_SIGN_IN_PARTS);
}

/**
 * The plugin with the sign-in parts given. Not part of the package's public
 * surface: `index.ts` doesn't re-export it, so a site's plugin always has the
 * parts this version ships, and only a test names others.
 */
export function buildMcpPlugin(
  options: McpPluginOptions,
  parts: Partial<SignInParts>
): PluginDefinition {
  const { enabled = false } = options;
  const path = endpointPathOrRefuse(options.path ?? DEFAULT_ENDPOINT_PATH);
  const apiRoute = apiRouteOrRefuse(options.apiRoute ?? DEFAULT_API_ROUTE);
  const allowedHosts = resolveAllowedHosts(options.allowedHosts);
  const complete = enabled ? completeSignInParts(parts) : null;
  const aiApps =
    complete === null
      ? null
      : aiAppsOf(complete, allowedHosts, path, `${apiRoute}${path}`);

  return definePlugin({
    // Carried on the definition, not merely resolved. Core reads an OMITTED
    // `enabled` as enabled (`plugin.enabled !== false`), so a definition that
    // resolves the option and drops it reports this plugin as on — including
    // for a caller that passed `enabled: false` and read the default as off.
    enabled,
    name: "@nextlyhq/plugin-mcp",
    version: PLUGIN_VERSION,
    // Core-compat floor, and it names a RELEASED version rather than the one
    // this change will ship in: core validates the range against its own
    // version at boot, so a floor naming an unreleased version refuses the
    // plugin inside this repository and in CI.
    //
    // What makes the lower bound sufficient is the release train rather than
    // the number. Every published package versions in lockstep, so the core an
    // install receives alongside this plugin is always the one built from the
    // same commit, and `routePathIsLiteral` cannot be missing from it. The
    // range is honest about the only case it can express and would be wrong
    // only for an install that pinned core BELOW its plugins deliberately.
    nextly: ">=0.0.2-alpha.65",
    author: "Nextly <contact@nextlyhq.com> (https://nextlyhq.com)",
    homepage: "https://nextlyhq.com",
    repository: "https://github.com/nextlyhq/nextly",
    license: "MIT",
    admin: {
      // `Bot`, the glyph the admin already draws for an agent, since the
      // plugin serves agents. Without one the admin draws a generic package.
      appearance: { icon: "Bot", tint: "teal" },
      description:
        "Experimental. Serves a Model Context Protocol endpoint for AI agents when enabled, authenticated like every other Nextly route. Agents read what their credential may read and where documents stand in review, and may submit for review; no tool approves, requests changes, publishes, or creates, updates or deletes content.",
    },
    // Contributed only while the endpoint is on. Core independently skips a
    // disabled plugin's routes, so the two agree rather than one relying on the
    // other: this is the half testable from inside the package, and core's is
    // the half that holds for a definition built any other way.
    //
    // What AI apps signing in need comes with the site's own line (`aiAppsOf`).
    ...(enabled
      ? {
          contributes: {
            routes: [
              ...mcpEndpointRoutes({
                allowedHosts,
                path,
                version: PLUGIN_VERSION,
                ...(aiApps === null
                  ? {}
                  : { acceptsPass: aiApps.acceptsPass, appAddress: appHostOf }),
              }),
              ...(aiApps?.routes ?? []),
            ],
            // What the endpoint counts calls by, with or without sign-in,
            // whose own rules come with its part.
            limits: CALL_LIMIT_RULES,
            ...(aiApps === null ? {} : { admin: aiApps.admin }),
          },
          ...(aiApps === null
            ? {}
            : { whenAllowed: { aiAppPasses: aiApps.part } }),
        }
      : {}),
  });
}
