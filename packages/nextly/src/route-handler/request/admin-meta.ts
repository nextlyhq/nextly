/**
 * The admin's metadata: the workspace, the widgets each audience sees, and
 * the sidebar groups.
 */

import {
  capabilityLanguageOf,
  requireAllPermissions,
  requireAuthentication,
  createJsonErrorResponse,
  isErrorResponse,
} from "@nextly/auth/middleware";
import { actorFromAuthContext } from "@nextly/auth/request-actor";

import { ensureServicesInitialized, getHandlerConfig } from "..";
import { readAccessCaller, readCaller } from "../../api/authenticated-read";
// canonical respondX wire shapes (spec §5.1) instead of the
// hand-rolled `{ data: <payload> }` envelope.
import {
  SKIP_DATE_FORMATTING_HEADER,
  withSessionCacheHeaders,
  respondData,
  respondMutation,
} from "../../api/response-shapes";
import { localizedCollections, localizedSingles } from "../../api/translations";
import { callerMayPerform } from "../../auth/access/route-gate-adapters";
import { withRuleLanguage } from "../../auth/access/rule-language";
import { COLLECTION_DEFINITION_PERMISSIONS } from "../../auth/collection-definition-policy";
import { readableEntities } from "../../auth/entity-read-access";
import { requireListRead } from "../../auth/list-read-gates";
import { container } from "../../di/container";
import { SYSTEM_WRITE_POLICY } from "../../domains/auth/system-write-policy";
import {
  appLocalization,
  withCurrentLanguages,
} from "../../domains/i18n/configured-locales";
import { collectionDefaultForReader } from "../../domains/widgets/collection-cards";
import { visibilityToken } from "../../domains/widgets/layout";
import {
  publishableContentSources,
  publishableWidgets,
} from "../../domains/widgets/publish";
import {
  widgetAudience,
  type WidgetAudience,
} from "../../domains/widgets/visibility";
import { readableAttachedEntities } from "../../domains/workflows/readable-attached";
import { awaitStartInFlight } from "../../init/start-in-flight";
import {
  contributionsForReader,
  listFiltersForReader,
  type ContributionAudience,
} from "../../plugins/admin-contributions-offer";
import { buildPluginAdminMeta } from "../../plugins/admin-meta";
import {
  contributionAudienceFor,
  NOBODY,
} from "../../plugins/contribution-audience";
import {
  extensionFieldsOf,
  switchedOffExtensions,
  withheldFieldsOf,
} from "../../plugins/extension-switch";
import type { GeneralSettingsService } from "../../services/general-settings/general-settings-service";
import { isBuilderEnabled } from "../../shared/builder-access";
import { consoleLogger } from "../../shared/types";
import {
  hexToCssColor,
  getForegroundForBackground,
  getHoverForBackground,
  isValidHex,
} from "../../utils/color-utils";

import { isDevServerRuntime } from "./dev-reads";

// ============================================================================
// Admin Meta Handler
// ============================================================================

/**
 * The audience of a route that publishes no widget at all.
 *
 * The public branding route passes this: it answers before a session exists,
 * so there is no reader to ask about, and it discards the workspace half that
 * would carry the cards anyway. Withholding everything is the direction that
 * cannot disclose, which is why it is the value spelled out rather than a
 * default the next caller inherits without noticing.
 */
const NO_WIDGETS: WidgetAudience = {
  visible: [],
  declared: new Set(),
  holds: () => false,
  heldActionGates: new Set(),
  token: visibilityToken([], []),
  // No reader and no cards, so no collection a card could name.
  readableCollections: new Set(),
  readsUsers: false,
};

/**
 * One declaration with the empty-state action this reader may not take
 * withheld.
 *
 * The action is a label and a link: shipped whole and hidden by the browser
 * afterwards, a protected one is readable from the payload regardless, so it
 * is filtered on the same reading the card's own gate gets. A declaration
 * with none passes through untouched.
 */
function actionsForAudience<
  W extends {
    id: string;
    empty?: { message?: string; action?: object };
  },
>(widget: W, audience: WidgetAudience): W {
  const withheldEmpty = emptyForAudience(widget.empty, audience);
  if (withheldEmpty === widget.empty) return widget;
  return {
    ...widget,
    ...(withheldEmpty === undefined ? {} : { empty: withheldEmpty }),
  };
}

/**
 * A declared widget's empty state with its action withheld from a reader who
 * may not take it; the same object when there is nothing to withhold.
 */
function emptyForAudience<E extends { message?: string; action?: object }>(
  empty: E | undefined,
  audience: WidgetAudience
): E | undefined {
  if (empty?.action === undefined) return empty;
  // A link's permission, when it names one; an action opening the card's own settings has none,
  // since the admin offers it only where the reader can change that card's settings.
  const { action } = empty;
  const gate =
    "requiredPermission" in action &&
    typeof action.requiredPermission === "string"
      ? action.requiredPermission
      : undefined;
  if (audience.holds(gate)) return empty;
  const { action: _withheld, ...rest } = empty;
  return rest as E;
}

/**
 * The admin metadata, separated by the audience each half is answerable to.
 *
 * `branding` is what the sign-in screen draws with, so it has to be readable
 * before a session exists. `workspace` describes the authenticated admin —
 * which plugins are mounted, what they contribute, the configured locales and
 * the sidebar groups — and none of it is needed to render a login form.
 *
 * Built together and returned apart so each field has ONE implementation. A
 * second builder for the authenticated route would agree on the day it was
 * written and drift afterwards, and the drift is invisible because both halves
 * look correct alone.
 */
async function buildAdminMeta(
  /**
   * The widgets THIS reader may be told exist, from every channel.
   *
   * A parameter rather than a call, because the answer depends on the reader
   * and this builder is shared with the PUBLIC branding route, which passes
   * {@link NO_WIDGETS} and discards `workspace` anyway. Required rather than
   * defaulted, so a new caller has to say who is asking.
   */
  audience: WidgetAudience,
  /**
   * The reader plugins' contributions and entry-list filters are offered to.
   * Required for the same reason as `audience`: the public route passes
   * {@link NOBODY}, and only the login page's contributions, which can carry
   * neither a permission nor a rule, reach it.
   */
  offerTo: ContributionAudience
): Promise<{
  branding: Record<string, unknown>;
  workspace: Record<string, unknown>;
}> {
  const config = getHandlerConfig();
  const configuredBranding = config?.admin?.branding;

  const branding: Record<string, unknown> = {};
  const workspace: Record<string, unknown> = {};

  if (configuredBranding?.logoUrl)
    branding.logoUrl = configuredBranding.logoUrl;
  if (configuredBranding?.logoUrlLight)
    branding.logoUrlLight = configuredBranding.logoUrlLight;
  if (configuredBranding?.logoUrlDark)
    branding.logoUrlDark = configuredBranding.logoUrlDark;
  if (configuredBranding?.logoText)
    branding.logoText = configuredBranding.logoText;
  if (configuredBranding?.favicon?.trim())
    branding.favicon = configuredBranding.favicon.trim();

  // Colors are resolved to complete CSS colors here rather than in the client,
  // because the `--nx-*` tokens are consumed directly by the theme: a bare
  // "H S% L%" triplet is an invalid value and gets dropped.
  const colors = configuredBranding?.colors;
  if (colors) {
    const resolved: Record<string, string> = {};

    if (colors.primary && isValidHex(colors.primary)) {
      resolved.primary = hexToCssColor(colors.primary);
      resolved.primaryForeground = getForegroundForBackground(colors.primary);
      resolved.primaryHover = getHoverForBackground(colors.primary);
    }
    if (colors.accent && isValidHex(colors.accent)) {
      resolved.accent = hexToCssColor(colors.accent);
      resolved.accentForeground = getForegroundForBackground(colors.accent);
    }

    if (Object.keys(resolved).length > 0) {
      branding.colors = resolved;
    }
  }

  // Same resolver the schema-mutation endpoints enforce with, so what the
  // admin renders and what the API accepts can never disagree.
  workspace.showBuilder = isBuilderEnabled();

  // The dev-reload subscription answer, from the same runtime comparison that
  // gates the route itself. The client's bundled `NODE_ENV` cannot say this —
  // it was folded when the admin package was built — so the server's answer is
  // the only one the browser can act on: subscribe exactly when the stream it
  // would dial exists.
  workspace.devReload = isDevServerRuntime();

  // The site's languages for the admin (present only when i18n is enabled): the language list as
  // it is now, so a language added in Settings shows without a restart.
  const localization = appLocalization() ?? config?.localization;
  if (localization) {
    workspace.locales = {
      defaultLocale: localization.defaultLocale,
      fallback: localization.fallback,
      locales: localization.locales,
    };
  }

  // Collect plugin metadata from registered plugins with host override
  // resolution + contributes.admin menu/pages/settings folding (D20/D21/D49).
  const pluginOverrides = config?.admin?.pluginOverrides;
  // The collections this reader may read, as the layout judges them: a widget
  // below ships its Collection setting's default only when it names one of
  // them (`collectionDefaultForReader`).
  const readable = audience.readableCollections;
  const plugins = buildPluginAdminMeta(config?.plugins ?? [], pluginOverrides);
  // Each plugin's entry-list filters as THIS reader may use them: on each
  // collection, only the options the list read would let them filter by.
  for (const meta of plugins) {
    if (meta.listFilters === undefined) continue;
    const offered = await listFiltersForReader(meta.listFilters, offerTo);
    if (offered.length > 0) meta.listFilters = offered;
    else delete meta.listFilters;
  }
  // Every place's contributions, in order, less what this reader may not
  // see; the login page's go to the public half alone.
  // What each plugin's extension switch has off now, read once: its
  // contributions that follow those fields are withheld there, and the
  // fields themselves are drawn nowhere in those types' editors.
  // Asked for a signed-in reader only: the public branding route offers
  // nothing a switch narrows, and is never kept waiting on one.
  const switchedOff =
    offerTo === NOBODY
      ? new Map()
      : await switchedOffExtensions(
          config?.plugins ?? [],
          extensionFieldsOf(config?.plugins ?? [], "switchable"),
          consoleLogger
        );
  const contributions = await contributionsForReader(
    config?.plugins ?? [],
    offerTo,
    "workspace",
    switchedOff
  );
  if (Object.keys(contributions).length > 0) {
    workspace.contributions = contributions;
  }
  const withheldFields = withheldFieldsOf(switchedOff);
  if (Object.keys(withheldFields).length > 0) {
    workspace.withheldFields = withheldFields;
  }
  const loginContributions = await contributionsForReader(
    config?.plugins ?? [],
    NOBODY,
    "login"
  );
  if (Object.keys(loginContributions).length > 0) {
    branding.contributions = loginContributions;
  }
  if (plugins.length > 0) {
    workspace.plugins = plugins;

    // A plugin may contribute components to the SIGN-IN screen, and those
    // read their own `clientConfig` through the plugin SDK before a session
    // exists. That channel is public by declaration — it never holds secrets
    // — so it is projected here rather than withheld.
    //
    // Built by naming the two fields it carries rather than by removing the
    // rest: a contribution field added later is then absent from this
    // projection by construction, which is the same reason the public
    // payload is a separate half rather than a filtered copy of the whole.
    //
    // Under its OWN key, never `plugins`. The client merges the two halves,
    // so sharing a key would let these entries stand in for the installed
    // list before the gated request answers — and a reader that finds a
    // plugin there has already skipped the checks that would have told it
    // the list is not available yet.
    const publicPlugins = plugins
      .filter(plugin => plugin.clientConfig !== undefined)
      .map(plugin => ({
        name: plugin.name,
        clientConfig: plugin.clientConfig,
      }));
    if (publicPlugins.length > 0) {
      branding.pluginClientConfigs = publicPlugins;
    }
  }

  // The widget registry: every widget core, a plugin's
  // `contributes.dashboard.widgets` or the site config declared, as published.
  //
  // Only this half of the payload can carry it. The registry is populated
  // during boot, and `handleAdminMetaWorkspaceRequest` is the caller that
  // awaits `ensureServicesInitialized()` first; the public branding route is
  // served without it and would answer from an empty store.
  //
  // 🔴 Filtered for the reader: shipping every widget and leaving the browser
  // to hide the gated cards hands a reader the declaration of a card they may
  // not see, and an empty state's action they may not take.
  const widgets = publishableWidgets()
    .filter(widget => audience.declared.has(widget.id))
    .map(widget =>
      collectionDefaultForReader(
        actionsForAudience(widget, audience),
        readable,
        audience.readsUsers
      )
    );
  if (widgets.length > 0) {
    workspace.widgets = widgets;
  }
  // What a card's content settings may offer this reader, derived from the
  // cards above: a collection is offered exactly when its own card is.
  const widgetSources = publishableContentSources(audience.readableCollections);
  if (widgetSources.length > 0) {
    workspace.widgetSources = widgetSources;
  }
  // The audience the widgets above were filtered for, as the layout
  // read also reports it: the admin compares the two to learn that a payload
  // it has held for minutes was built for a different reader than the layout
  // in front of it -- a grant, a role change -- and reads it again.
  workspace.widgetAudience = audience.token;

  // Override config branding with DB values when available
  try {
    if (container.has("generalSettingsService")) {
      const svc = container.get<GeneralSettingsService>(
        "generalSettingsService"
      );
      const settings = await svc.getSettings();
      if (settings.applicationName)
        branding.logoText = settings.applicationName;
      if (settings.logoUrl) branding.logoUrl = settings.logoUrl;

      // Include custom sidebar groups for admin navigation
      const customGroups = svc.getCustomSidebarGroups(settings);
      if (customGroups.length > 0) {
        workspace.customGroups = customGroups;
      }

      // Plugin placement overrides removed — placement is now author-defined
      // via definePlugin({ admin: { placement } }) and host-overridable via
      // defineConfig({ admin: { pluginOverrides } }).
    }
  } catch (err) {
    // DB not ready or table missing — fall back to config values silently
    consoleLogger.error("[ADMIN-META] Error fetching settings from DB", {
      error: err,
    });
  }

  return { branding, workspace };
}

/**
 * Serialize an admin-meta payload.
 *
 * `respondData` (bare object): this is a non-CRUD read and the admin client
 * consumes a bare body via the migrated fetcher. It requires a Record-shaped
 * argument, which both halves are built as, so the bound is satisfied without
 * a cast.
 */
function respondAdminMeta(payload: Record<string, unknown>): Response {
  const response = respondData(payload);
  // Configuration, not content: see `SKIP_DATE_FORMATTING_HEADER`.
  response.headers.set(SKIP_DATE_FORMATTING_HEADER, "1");
  return response;
}

/**
 * GET /api/admin-meta
 *
 * Public — no authentication required, because the sign-in screen renders
 * before a session exists.
 *
 * Branding ONLY. What an anonymous caller may read is decided by which half
 * of `buildAdminMeta` is serialized here, rather than by a list of fields to
 * withhold — so a contribution field added later is private by default. A
 * filter would have to be extended by whoever adds it, and plugin authors
 * choose those fields rather than this package.
 */
export async function handleAdminMetaRequest(): Promise<Response> {
  // A start already under way is waited for, never begun here: the start-up
  // hook no longer holds the admin page until Nextly has started, so the page
  // can ask for this before the saved settings can be read, and the answer it
  // caches would carry the default name and logo instead of the saved ones.
  await awaitStartInFlight();
  const { branding } = await buildAdminMeta(NO_WIDGETS, NOBODY);
  return respondAdminMeta(branding);
}

/**
 * GET /api/admin-meta/workspace
 *
 * The admin metadata that describes the installation rather than its
 * appearance: mounted plugins and everything they contribute, the configured
 * locales, the custom sidebar groups, and whether the builder is available.
 *
 * Gated on a SESSION rather than on a permission. Every signed-in role needs
 * its sidebar and its plugin routes to render, so requiring an administrative
 * permission here would leave a read-only editor with an empty navigation
 * rather than a restricted one. What each role may then DO with a contributed
 * page is decided by that page's own `requiredPermission`.
 *
 * Named for the workspace rather than for plugins because it carries three
 * non-plugin fields; naming it after one of its members is how the next
 * addition ends up on the public route by default.
 */
export async function handleAdminMetaWorkspaceRequest(
  req: Request
): Promise<Response> {
  const auth = await requireAuthentication(req);
  if (isErrorResponse(auth)) {
    return withSessionCacheHeaders(createJsonErrorResponse(auth, req));
  }

  // After the authentication precondition, never before it. Service
  // initialisation is lazy, so on the first authenticated request of a process
  // booted through `createDynamicHandlers` the container is still empty — and
  // `buildAdminMeta` would then silently skip the persisted sidebar groups and
  // branding overrides and describe the pre-boot plugin configuration instead
  // of the running one.
  await ensureServicesInitialized();

  // 🔴 Which widgets this reader may be told about is decided HERE rather than
  // inside `buildAdminMeta`, and by the SAME implementation the layout endpoint
  // places and offers with, so the two cannot disagree about what a reader may
  // see. A declaration is its whole content -- a Collection setting's default
  // names a COLLECTION, a `text` widget carries its prose -- so publishing the
  // whole set and leaving the browser to hide the gated ones would disclose
  // collections the reader may not read and the body of every gated card to
  // any authenticated caller. That the admin would not draw the card
  // is not a control; the payload is JSON, and reading it is the bypass.
  //
  // `widgetAudience` refreshes the content sources per request, which is why
  // it runs on this route and not in the shared builder: the PUBLIC branding
  // handler deliberately does not initialise services, and refreshing there
  // asked an empty container for the collection registry on every anonymous
  // login-page request, for a payload that discards the cards anyway.
  const read = await readCaller(auth);
  const caller = readAccessCaller(read);
  const audience = await widgetAudience(caller);
  // The reader the contributions and filters are offered to: the same caller,
  // as the list read would judge it.
  const offerTo = await contributionAudienceFor(
    getHandlerConfig()?.plugins ?? [],
    read,
    caller
  );

  // Dispatched outside the content requests that bring the language list up to date, so it does
  // so itself: a language added on another server reaches the admin within the registry's
  // interval rather than whenever unrelated content traffic next arrives here.
  const { workspace } = await withCurrentLanguages(() =>
    buildAdminMeta(audience, offerTo)
  );
  // The collections and Singles a workflow holds that this reader may read, by slug: the admin
  // asks for a document's review state, and whether anything can wait for its reader, only where
  // one can. Answered from the registered workflows with no read at all when none is attached.
  workspace.workflowEntities = [
    ...(await readableAttachedEntities(caller)),
  ].sort();
  // Whether this reader may change the schema, asked by the very check the definition routes
  // make (every permission a definition change needs, `COLLECTION_DEFINITION_PERMISSIONS`), so
  // the admin offers the Builders exactly where the server would let them be used.
  workspace.mayChangeSchema = !isErrorResponse(
    await requireAllPermissions(req, COLLECTION_DEFINITION_PERMISSIONS)
  );
  workspace.translatableEntities = await translatableEntitiesOf(
    read,
    caller,
    workspace.locales as SiteLanguages | undefined
  );
  return withSessionCacheHeaders(respondAdminMeta(workspace));
}

/** The site's languages as this answer gives them to the admin (`workspace.locales`). */
interface SiteLanguages {
  defaultLocale?: string;
  locales?: ReadonlyArray<{ code: string }>;
}

/**
 * The REST operation a translation's save is, by kind: the update of an entry, or of a Single's
 * document, sent with the language it writes (`?locale=`). The update is asked as that request.
 */
const TRANSLATION_SAVE = {
  collection: "updateEntry",
  single: "updateSingleDocument",
} as const;

/**
 * The collections and Singles with translated fields that this reader may update in at least
 * one language they could translate into, by slug: the Translations page's own list of what has
 * translated fields (`localizedCollections`, `localizedSingles`), narrowed to what the reader may
 * read, then to what they may update in a language other than the default.
 *
 * Each language is the same list the Translations page offers as targets: the site's languages
 * in this answer (`workspace.locales`), but the default. The update is asked as the save sends it,
 * `?locale=<target>`, through the route gate that save goes through (`callerMayPerform`, framed
 * by `capabilityLanguageOf`, as the capabilities answer frames a cell), so the menu and the save
 * cannot disagree about a reader whose rule answers by language.
 *
 * An entity stops being asked once one language allows it. A site with one language, or with
 * nothing translated, asks nothing at all. An entity whose check fails or whose rule throws in a
 * language counts as refused there, never failing this answer, which the admin shell needs.
 */
async function translatableEntitiesOf(
  read: Awaited<ReturnType<typeof readCaller>>,
  caller: Parameters<typeof readableEntities>[1],
  languages: SiteLanguages | undefined
): Promise<string[]> {
  const targets = (languages?.locales ?? [])
    .map(locale => locale.code)
    .filter(code => code !== languages?.defaultLocale);
  if (targets.length === 0) return [];
  const kinds = new Map<string, "collection" | "single">([
    ...(await localizedCollections()).map(
      collection => [collection.slug, "collection"] as const
    ),
    ...(await localizedSingles()).map(
      single => [single.slug, "single"] as const
    ),
  ]);
  if (kinds.size === 0) return [];
  const readable = await readableEntities([...kinds.keys()], caller);
  const translatable: string[] = [];
  for (const [slug, kind] of kinds) {
    if (!readable.has(slug)) continue;
    for (const target of targets) {
      if (await mayUpdateIn(read, kind, slug, target)) {
        translatable.push(slug);
        break;
      }
    }
  }
  return translatable.sort();
}

/** Whether the reader may save `slug` in `target`, as that save is judged; a failure is a no. */
async function mayUpdateIn(
  read: Awaited<ReturnType<typeof readCaller>>,
  kind: "collection" | "single",
  slug: string,
  target: string
): Promise<boolean> {
  try {
    return await withRuleLanguage(
      capabilityLanguageOf(target)(TRANSLATION_SAVE[kind], "as-asked"),
      () =>
        callerMayPerform(read.authenticatedScope, "update", slug, read.user, {
          anyEntry: true,
        })
    );
  } catch (cause) {
    consoleLogger.warn(
      "[ADMIN-META] Could not tell whether the reader may translate an entity; counted as no",
      { slug, target, cause }
    );
    return false;
  }
}

/**
 * PATCH /api/admin-meta/sidebar-groups
 *
 * Replaces the custom sidebar groups array.
 * Auth: a settings change (`update-settings`).
 *
 * Body: { groups: [{ slug, name, icon? }, ...] }
 */
export async function handleAdminMetaSidebarGroups(
  req: Request
): Promise<Response> {
  try {
    const authResult = await requireListRead(
      req,
      SYSTEM_WRITE_POLICY.settings.update
    );
    if (isErrorResponse(authResult)) {
      return createJsonErrorResponse(authResult, req);
    }

    const text = await req.text();
    const body = text ? JSON.parse(text) : {};
    const groups: unknown[] = Array.isArray(body.groups) ? body.groups : [];

    // Validate each group has slug + name
    const validated: Array<{ slug: string; name: string; icon?: string }> = [];
    for (const g of groups) {
      if (typeof g !== "object" || g === null) continue;
      const rec = g as Record<string, unknown>;
      if (typeof rec.slug === "string" && typeof rec.name === "string") {
        validated.push({
          slug: rec.slug,
          name: rec.name,
          ...(typeof rec.icon === "string" && { icon: rec.icon }),
        });
      }
    }

    if (!container.has("generalSettingsService")) {
      return new Response(
        JSON.stringify({ error: "Settings service not available" }),
        { status: 503, headers: { "Content-Type": "application/json" } }
      );
    }
    const svc = container.get<GeneralSettingsService>("generalSettingsService");
    const updated = await svc.updateCustomSidebarGroups(
      validated,
      actorFromAuthContext(authResult)
    );

    // respondMutation. The updated groups array is the
    // mutation `item` and the toast message is server-authored.
    return respondMutation("Sidebar groups updated.", updated);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to update sidebar groups";
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

export const _handleAdminMetaRequestForTest = handleAdminMetaRequest;

export const _handleAdminMetaSidebarGroupsForTest =
  handleAdminMetaSidebarGroups;
