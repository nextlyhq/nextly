/**
 * Whether a collection's or Single's plugin left the configuration, read for
 * the access decision.
 *
 * A plugin taken out of the configuration leaves its collections and Singles,
 * and their data, in place until someone drops them. Its rules left with its
 * code, so the decision refuses them to everyone but a super-admin
 * (`targetRefusal`), and it needs to know, for the target it judges, which
 * plugin that was. The write guard already answers "removed from code, and
 * by which plugin" (`departedPluginOf`); this reads that one answer, so reads
 * and writes cannot come to disagree about which entities are kept.
 *
 * The only way a way in turns the target it registered into the one the
 * decision takes (`JudgedTarget`): a target not looked up here does not
 * type-check there.
 *
 * @module auth/access/removed-with-plugin
 */
import {
  departedPluginOf,
  departureOf,
  type RegistryLookup,
} from "../../domains/dynamic-collections/services/removed-from-code-writes";

import type { AccessTarget, JudgedTarget } from "./decide";

/**
 * `target` with the plugin whose departure left it kept, or `null`. A slug
 * the configuration declares reads nothing; another reads its registry row,
 * on `executor` when the caller is inside a transaction.
 */
export async function withDepartedPlugin(
  target: AccessTarget,
  options: { executor?: unknown } = {}
): Promise<JudgedTarget> {
  return {
    ...target,
    departedPlugin: await departedPluginOf(target.kind, target.slug, options),
  };
}

/**
 * The target a way in judges for `slug` where it may not know the kind: the
 * registered target, looked up as {@link withDepartedPlugin} looks it up, or,
 * where nothing is registered under the slug, the kind asked (`kind`, a
 * collection where unsaid), and the other kind only where the registry holds
 * none of the kind asked (`fallback`, on unless the way in reads one kind):
 * a collection and a Single may share a slug, and a live one is never judged
 * as a departed one of the other kind. A departed plugin registers no rules,
 * so a way in that took every unregistered slug for a collection would pass a
 * departed plugin's Single.
 */
export async function withDepartedPluginOfSlug(
  slug: string,
  registered: AccessTarget | undefined,
  options: {
    executor?: unknown;
    kind?: "collection" | "single";
    fallback?: boolean;
    /** Where the registry is read; the services' registries where absent. */
    lookup?: RegistryLookup;
  } = {}
): Promise<JudgedTarget> {
  const { kind = "collection", fallback = true, executor, lookup } = options;
  if (registered !== undefined) {
    return withDepartedPlugin(registered, { executor });
  }
  const asked = await departureOf(kind, slug, { executor, lookup });
  if (typeof asked === "object") {
    return { kind, slug, departedPlugin: asked.plugin };
  }
  if (asked === "absent" && fallback) {
    const otherKind = kind === "collection" ? "single" : "collection";
    const other = await departureOf(otherKind, slug, { executor, lookup });
    if (typeof other === "object") {
      return { kind: otherKind, slug, departedPlugin: other.plugin };
    }
  }
  return { kind, slug, departedPlugin: null };
}
