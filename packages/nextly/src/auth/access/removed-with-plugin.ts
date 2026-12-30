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
import { departedPluginOf } from "../../domains/dynamic-collections/services/removed-from-code-writes";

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
 * where nothing is registered under the slug, a collection or a Single whose
 * plugin left the configuration: the kind asked first (`kind`, a collection
 * where unsaid), then the other, which keeps the kind asked where neither
 * departed. A departed plugin registers no rules, so a way in
 * that took every unregistered slug for a collection would pass a departed
 * plugin's Single.
 */
export async function withDepartedPluginOfSlug(
  slug: string,
  registered: AccessTarget | undefined,
  options: { executor?: unknown; kind?: "collection" | "single" } = {}
): Promise<JudgedTarget> {
  const { kind = "collection", ...read } = options;
  if (registered !== undefined) return withDepartedPlugin(registered, read);
  const asked = await withDepartedPlugin({ kind, slug }, read);
  if (asked.departedPlugin !== null) return asked;
  const other = await withDepartedPlugin(
    { kind: kind === "collection" ? "single" : "collection", slug },
    read
  );
  return other.departedPlugin !== null ? other : asked;
}
