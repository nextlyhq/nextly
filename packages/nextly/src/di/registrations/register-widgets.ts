/**
 * Reset the widget registries at boot.
 *
 * `clearWidgets()` and `clearSources()` reset a `globalThis`-pinned store
 * rather than a DI container entry, so this does not live beside the other
 * `register*Services` functions in this directory -- there is no service to
 * register, only a reset to run.
 *
 * Called from `registerServices()`, which both of Nextly's boot paths funnel
 * through (`init.ts`'s instrumentation boot and `createDynamicHandlers`'s lazy
 * request-path boot -- see `route-handler/auth-handler.ts`). That makes it the
 * one choke point where the reset needs wiring exactly once: a dev-server hot
 * reload re-registering the same widget ids or plugin source ids never
 * collides with itself, because the previous boot's rows are gone before the
 * new ones land -- while a genuine duplicate WITHIN one boot still fails
 * loudly, since nothing clears the store between two registrations in the same
 * pass.
 *
 * It deliberately publishes NO collection sources. Those are derived from the
 * collection registry, which is not populated at this point in boot and which
 * keeps changing afterwards as the Schema Builder is used;
 * `domains/widgets/collection-sources.ts` reads it where the answer is needed
 * and explains why. What is left here is the one thing boot genuinely owns:
 * the store starts empty.
 *
 * `clearWidgets()` then core's OWN cards land here, in that order and in this
 * one function, which is what makes a hot reload safe: the previous boot's rows
 * are gone before these are written, so re-registering the same four ids never
 * collides with itself -- while a genuine duplicate within one boot still fails
 * loudly, since nothing clears the store between two registrations in one pass.
 *
 * Registered rather than special-cased into `publishableWidgets`, so they are
 * ordinary rows like a plugin's. Core going through the same door as a plugin
 * is the whole reason the door is worth trusting.
 *
 * @module di/registrations/register-widgets
 */

import type { CollectionConfig } from "../../collections/config/define-collection";
import { registerReleasesWidgetSource } from "../../domains/releases/releases-widget-source";
import { registerVersionsWidgetSource } from "../../domains/versions/versions-widget-source";
import {
  attentionItemFaults,
  clearAttentionItems,
  registerAttentionItems,
} from "../../domains/widgets/attention/items";
import {
  CORE_CONDITIONS,
  CORE_DECLARATIONS,
  CORE_WIDGET_IDS,
} from "../../domains/widgets/core-widgets";
import { provideCoreSourceRead } from "../../domains/widgets/core-widgets/system-read";
import { setAdminComponentPlugins } from "../../domains/widgets/declaration/component-map-store";
import {
  clearDeclaredWidgets,
  CORE_OWNER,
  registerDashboardWidgets,
  type DeclaredWidgetGroup,
} from "../../domains/widgets/declaration/declared-widgets";
import type { WidgetReadServices } from "../../domains/widgets/declaration/define-widget";
import { boundCaller } from "../../domains/widgets/declaration/read-services";
import {
  SITE_CONFIG,
  siteDashboardContext,
  siteDashboardFaults,
  siteDashboardRulesOf,
  siteDashboardSnapshot,
  siteDefaultLayoutPlan,
  warnOfRetiredHidden,
} from "../../domains/widgets/declaration/site-dashboard";
import { setDefaultLayoutPlan } from "../../domains/widgets/default-layout";
import type { WidgetQuery } from "../../domains/widgets/query";
import { clearWidgets } from "../../domains/widgets/registry";
import type { ResolverOptions } from "../../domains/widgets/resolved-sources";
import type { WidgetResult } from "../../domains/widgets/result";
import { registerSetupCard } from "../../domains/widgets/setup-card";
import {
  clearSiteDashboardRules,
  setSiteDashboardRules,
} from "../../domains/widgets/site-rules";
import { clearSources } from "../../domains/widgets/sources";
import {
  clearSystemResolvers,
  systemResolver,
} from "../../domains/widgets/system-sources";
import { registerUsersWidgetSource } from "../../domains/widgets/users-source";
import { NextlyError } from "../../errors/nextly-error";
import {
  pluginAlternatives,
  pluginDashboardSnapshots,
  pluginSuggestionFaults,
  pluginWidgetDeclarationGroups,
} from "../../plugins/dashboard-declarations";
import type { PluginDefinition } from "../../plugins/plugin-context";
import { registerActivityWidgetSource } from "../../services/dashboard/activity-widget-source";
import { registerAttentionWidgetSource } from "../../services/dashboard/attention-source";
import { registerContinueWidgetSource } from "../../services/dashboard/continue-widget-source";
import { registerSummaryWidgetSources } from "../../services/dashboard/summary-widget-sources";
import { registerSystemHealthSource } from "../../services/dashboard/system-health-source";

export function resetWidgetRegistries(
  plugins: readonly PluginDefinition[] = [],
  // The site config's `admin.dashboard`, as given: startup checks it.
  dashboard?: unknown,
  // The site config's collections after every plugin's setup(), for the
  // admin's component-map check alone.
  collections?: readonly CollectionConfig[]
): void {
  clearWidgets();
  // Cleared with the registry it publishes into, so a reload's declarations
  // are checked against this boot's alone.
  clearDeclaredWidgets();
  clearAttentionItems();
  // The previous boot's hide, replace and overrides, before this config is
  // checked: they would otherwise narrow the widget facts it is checked against.
  clearSiteDashboardRules();
  clearSources();
  // 🔴 Cleared WITH the source store, never apart from it. The two are halves
  // of one registration and both are pinned to `globalThis`, so a reset that
  // took only the sources left every previous boot's resolver addressable —
  // holding the domain services its closure captured for the process lifetime,
  // and ready to answer again the moment anything republished that id through
  // the generic `registerSource` door.
  clearSystemResolvers();
  // 🔴 The deferral store is NOT cleared here, and that is deliberate. It
  // records which entities a reload found to disagree with their tables, and
  // this function runs BEFORE the boot has synced any metadata -- so clearing
  // here publishes "nothing is withheld" on the strength of work that has not
  // happened yet. The boot's own sync can then fail and be caught, leaving the
  // registry exactly as stale as the previous reload found it while the set
  // says otherwise.
  //
  // Each kind replaces its own set from its own sync path instead, once that
  // sync has actually succeeded -- which clears a previous boot's refusal on
  // the pass that earns the right to, and retains it when the sync fails. See
  // `publishBootDeferrals` in `di/register`.

  // The resolved list the admin's component-map check reads, so it judges
  // the generated map against the plugins this boot runs, and the dashboard
  // as registered here, a widget a plugin's setup() adds included.
  setAdminComponentPlugins(plugins, dashboard, collections);

  // The domains that answer a source of their own publish it here, after the
  // stores are empty and BEFORE core's widgets: a widget's settings are
  // admitted against the filters its source declares (`knobSourceFor`), so a
  // source registered after the widget naming it would refuse its settings.
  // PUSHED from the composition root rather than pulled by the widgets domain,
  // which knows nothing about releases and must not have to import it — that
  // inversion is what would make the widgets package depend on most of the
  // codebase in order to offer a card.
  registerReleasesWidgetSource();
  registerVersionsWidgetSource();
  registerActivityWidgetSource();
  // Needs attention's source, which combines the releases' and versions' reads
  // with the entry list's counts and so belongs to no one domain.
  registerAttentionWidgetSource();
  // The setup card's reads, which reach the permission and database graph.
  registerSetupCard();
  // System health's read, which the card and the attention digest share.
  registerSystemHealthSource();
  registerSummaryWidgetSources();
  registerContinueWidgetSource();
  // A Count card's people, for a reader who may read users.
  registerUsersWidgetSource();
  // Core's own cards read the sources above in their `load`, each as the
  // caller its read services were bound for: handed here, from the binding
  // the batch makes, so the widget list imports none of those services.
  provideCoreSourceRead(readSystemSourceAsCard);

  // Every widget, through the one call: core's own declarations, the plugins'
  // widgets declared with `defineWidget()`, and the site's. Each is checked together
  // with everything that names one (the site config's dashboard, the plugins'
  // `suggest` lists and alternatives), and startup stops on any fault of any owner,
  // all of them reported at once, before any widget is kept. Each
  // plugin's contribution and the site config are read once, here, and every
  // check reads the copy. The site's own widgets are checked with the plugins'
  // but not registered yet. Core's ids are derived ONCE, here, and handed to
  // every check that asks whether an id is a built-in.
  const coreIds: ReadonlySet<string> = new Set<string>(CORE_WIDGET_IDS);
  const dashboards = pluginDashboardSnapshots(plugins);
  const site = siteDashboardSnapshot(dashboard);
  registerDashboardWidgets({
    // Core's own declarations first, through the same checks as a plugin's,
    // so a plugin claiming one of their ids is the one named.
    groups: [
      {
        owner: CORE_OWNER,
        core: true,
        declarations: CORE_DECLARATIONS,
        // When each is offered, published on its definition: core's alone.
        conditions: CORE_CONDITIONS,
      },
      ...pluginWidgetDeclarationGroups(dashboards),
      // The site's own widgets last, kept and published as a plugin's are.
      ...siteWidgetGroup(site),
    ],
    references: (declared, groups) => [
      ...pluginSuggestionFaults(dashboards, groups, coreIds),
      ...attentionItemFaults(dashboards),
      ...siteDashboardFaults(
        site,
        siteDashboardContext(declared, pluginAlternatives(dashboards), coreIds)
      ),
    ],
  });
  // Only once the check above found no fault, so every item kept is whole.
  registerAttentionItems(dashboards);
  // A retired card the site hides is no fault, but its author is told to
  // remove the entry; after the check, so a refused startup says it once.
  warnOfRetiredHidden(site);
  // The one default dashboard, from the copies just checked: the site's
  // `defaultLayout` or core's. A plugin's `suggest` is checked above and places
  // nothing; the add panel offers its widgets.
  setDefaultLayoutPlan(siteDefaultLayoutPlan(site));
  // What the site keeps off the dashboard, replaces and overrides, from the
  // same checked copies: read wherever a widget is offered, drawn or described.
  setSiteDashboardRules(
    siteDashboardRulesOf(site, pluginAlternatives(dashboards))
  );

  // 🔴 A plugin's sources are NOT registered here, and the reason is a hard
  // ordering fact rather than a preference: this runs before any plugin
  // context exists (`initializePlugins` builds them later in the same boot),
  // and a contributed resolver is useless without its context -- a plugin's
  // data services are reachable through nothing else.
  //
  // They register from `initializePlugins`, bound to their own plugin's
  // context, exactly as contributed services already do. That keeps the
  // ordering this function's own registrations rely on: core publishes its
  // sources HERE, first, so a plugin naming a built-in id is refused by
  // `registerSource` on the PLUGIN's registration -- naming the plugin an
  // operator can act on, rather than dying inside core's own publication.
}

/**
 * A `system:` source's answer to `query`, read by its registered resolver as
 * the caller `services` were bound for: how core's own cards read the sources
 * registered above. A source nothing registered is a fault of the install.
 */
function readSystemSourceAsCard(
  query: WidgetQuery,
  services: WidgetReadServices,
  opts: ResolverOptions
): Promise<WidgetResult> {
  const resolve = systemResolver(query.source);
  if (resolve === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "core-source-unregistered", source: query.source },
    });
  }
  return resolve(query, boundCaller(services), opts);
}

/**
 * The site config's own widgets, as one more owner's declarations: checked,
 * kept and published as a plugin's are, and listed in the admin's component
 * map beside them.
 */
function siteWidgetGroup(dashboard: unknown): DeclaredWidgetGroup[] {
  const widgets =
    typeof dashboard === "object" && dashboard !== null
      ? (dashboard as { widgets?: unknown }).widgets
      : undefined;
  return widgets === undefined
    ? []
    : [{ owner: SITE_CONFIG, declarations: widgets }];
}
