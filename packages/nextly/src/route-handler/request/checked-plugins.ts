/**
 * The config's plugins as the route handler keeps them, checked as the route
 * file is imported: the earliest deterministic point the config exists.
 *
 * @module route-handler/request/checked-plugins
 */
import type { SanitizedNextlyConfig } from "../../collections/config/define-config";
import { pluginsBeforeBoot } from "../../plugins/allowed-parts";
import { assertDocumentSurfaces } from "../../plugins/document-surfaces";
import { pluginConsentFromConfig } from "../../plugins/plugin-consent";
import type { PluginDefinition } from "../../plugins/plugin-context";
import { assertNoRemovedWidgetKeys } from "../../plugins/removed-widget-keys";
import { assertClientConfigs } from "../../plugins/validate-client-config";
import { assertDocumentViews } from "../../plugins/validate-document-views";

/**
 * `config`'s plugins, with the optional parts the app lists each of them for,
 * as every reader before a boot reads them: a route of such a part must be
 * found by the first request for it, which is what boots the app to serve it.
 *
 * Asked before the config is kept, so no request can be served against a
 * plugin whose `clientConfig` cannot be delivered. `resolvePlugins` runs the
 * same checks, but services start lazily and `/api/admin-meta` is served
 * without them, so on an admin's first request that check has not happened yet
 * and the failure would land on the branding response instead of at startup.
 *
 * @throws where a plugin's client config can't be sent, one still adds widgets
 *   under a key Nextly doesn't read, two document views claim one address, or
 *   a document action or panel section is refused.
 */
export function checkedPlugins(
  config: SanitizedNextlyConfig
): PluginDefinition[] {
  const plugins = pluginsBeforeBoot(
    config.plugins ?? [],
    pluginConsentFromConfig(config)
  );
  assertClientConfigs(plugins);
  assertNoRemovedWidgetKeys(plugins);
  // Two screens claiming one address on one document would leave the admin
  // drawing whichever it reached first.
  assertDocumentViews(plugins);
  assertDocumentSurfaces(plugins);
  return plugins;
}
