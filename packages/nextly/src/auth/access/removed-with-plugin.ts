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
  options: { executor?: unknown; lookup?: RegistryLookup } = {}
): Promise<JudgedTarget> {
  return {
    ...target,
    departedPlugin: await departedPluginOf(target.kind, target.slug, options),
  };
}

/**
 * The target a way in judges for `slug`, with which plugin left it, if any.
 *
 * A collection and a Single may share a slug, and the registry of rules
 * (`registered`) names the collection first. So the kind decides:
 *
 * - A way in that reads one kind (`kind`, with `fallback` off: a Single's
 *   service, a collection's, a relationship's target) reads the departure of
 *   that kind, even where `registered` is the other kind's live entity: a
 *   live entity of one kind never lends its standing to a departed one of
 *   the other. Where the kind asked did not depart, the registered target is
 *   judged.
 * - A way in that cannot tell the kind (`fallback` on, the default: a route's
 *   permission, which one slug's `read-<slug>` names for both) judges the
 *   registered target, since a live one is what the slug means there.
 *
 * Where nothing is registered under the slug, the kind asked is read (a
 * collection where unsaid), and where the registry holds none of that kind,
 * the other kind's departure too, whichever way in asks: no live entity of
 * the kind asked exists to be misjudged, and a departed plugin registers no
 * rules, so a way in that stopped at the kind it named would pass the
 * departed entity of the other kind, and answer that kind differently from
 * the other.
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
    if (registered.kind !== kind && !fallback) {
      const asked = await departureOf(kind, slug, { executor, lookup });
      if (typeof asked === "object") {
        return { kind, slug, departedPlugin: asked.plugin };
      }
    }
    return withDepartedPlugin(registered, { executor, lookup });
  }
  const asked = await departureOf(kind, slug, { executor, lookup });
  if (typeof asked === "object") {
    return { kind, slug, departedPlugin: asked.plugin };
  }
  if (asked === "absent") {
    const otherKind = kind === "collection" ? "single" : "collection";
    const other = await departureOf(otherKind, slug, { executor, lookup });
    if (typeof other === "object") {
      return { kind: otherKind, slug, departedPlugin: other.plugin };
    }
  }
  return { kind, slug, departedPlugin: null };
}

/**
 * The kind of entity a read is of: one kind, or `"both"` for a slug that a
 * collection and a Single both hold, read by a way in whose answer is keyed by
 * slug alone (a dashboard's readable resources, a workspace's readable
 * content), so one answer stands for both entities.
 */
export type EntityKindRead = "collection" | "single" | "both";

/**
 * The target for a slug both a collection and a Single hold, judged for an
 * answer keyed by slug alone: either kind's departure, where one departed, so
 * a departed entity never reads as its live namesake; the registered target
 * otherwise. Such an answer withholds the slug from everyone but a
 * super-admin while a departed entity shares it, the live one with it.
 */
export async function withDepartedPluginOfEitherKind(
  slug: string,
  registered: AccessTarget | undefined,
  options: { executor?: unknown; lookup?: RegistryLookup } = {}
): Promise<JudgedTarget> {
  for (const kind of ["collection", "single"] as const) {
    const departure = await departureOf(kind, slug, options);
    if (typeof departure === "object") {
      return { kind, slug, departedPlugin: departure.plugin };
    }
  }
  return registered === undefined
    ? { kind: "collection", slug, departedPlugin: null }
    : { ...registered, departedPlugin: null };
}
