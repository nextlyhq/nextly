/**
 * `definePlugin`, in a module of its own so that a file which only defines a
 * plugin loads the plugin's name check and its types, not the plugin context:
 * that module builds a plugin's whole `ctx` and reaches the database's tables
 * from there. `plugin-context` re-exports it, so every import of it from
 * there, and from `nextly`, keeps working.
 */
import type { AnyWidget } from "../domains/widgets/declaration/define-widget";
import { NextlyError } from "../errors/nextly-error";

import { callerFileOf, withDefinedIn } from "./defined-in";
import type { PluginDefinition } from "./plugin-context";
import { isWellFormed } from "./security/well-formed";

/**
 * Define a plugin with type safety.
 *
 * This is a helper function that provides TypeScript autocomplete
 * when defining plugins. It simply returns the definition as-is.
 *
 * @param definition - Plugin definition
 * @returns The same definition (for type inference)
 *
 * @example
 * ```typescript
 * import { definePlugin } from 'nextly';
 *
 * export const myPlugin = definePlugin({
 *   name: 'my-plugin',
 *   version: '1.0.0',
 *
 *   async init(nextly) {
 *     // Full TypeScript autocomplete available
 *     nextly.services.collections.listCollections();
 *   }
 * });
 * ```
 */
// Generic over the widgets only, inferred from `contributes.dashboard.widgets`, so each keeps its
// id, component path and props for the site's config and the admin component map generated from
// it. Not over the whole definition: inferring that would narrow every field of every plugin,
// and a variable holding one plugin could no longer be given another. With no dashboard, `W`
// has nothing to infer from and stays any widget, which is today's type.
export function definePlugin<W extends AnyWidget = AnyWidget>(
  definition: PluginDefinition<W>
): PluginDefinition<W> {
  // A plugin's name keys what it stores (its secrets, digests and settings). A name holding a lone
  // surrogate encodes to UTF-8 as a replacement character, so two such names would key alike and
  // reach each other's values: refused here, where every keyed use of the name begins.
  if (typeof definition.name === "string" && !isWellFormed(definition.name)) {
    throw NextlyError.configuration({
      logMessage:
        "A plugin's name must be well-formed Unicode: it holds a lone surrogate, which would key its stored values alike with another name's.",
      logContext: { reason: "plugin-name-ill-formed" },
    });
  }
  // Where the plugin was defined: the file of the code that called this, read
  // once, so a claim to be one of Nextly's own packages can be held to it.
  const located = withDefinedIn(definition, callerFileOf(definePlugin));
  const withRename: PluginDefinition<W> = {
    ...located,
    // Framework remap: returns a NEW definition with the rename map
    // merged. The original is left untouched (pure); chainable.
    rename(map: Record<string, string>): PluginDefinition<W> {
      return definePlugin({
        ...withRename,
        renameMap: { ...(withRename.renameMap ?? {}), ...map },
      });
    },
  };
  return withRename;
}
