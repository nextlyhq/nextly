/**
 * The look-alike rule: a community package named like one of Nextly's own
 * plugins (`nextly-plugin-seo`), or published under a scope near Nextly's
 * (`@nextlylabs`, `@nextly-lab`), is called out, naming what it resembles, so
 * a person adding it knows it is not Nextly's. Copying a trusted name is how
 * most package impersonation works, and most of it goes beyond typos, so the
 * rule reads what a name says rather than how many letters it changes.
 *
 * @experimental The rule may change before plugin installs are stable.
 *
 * @module plugins/catalogue/look-alike
 */
import { PLUGIN_CATALOGUE, type PluginCatalogueEntry } from "./catalogue";
import { LABS_SCOPE, OFFICIAL_SCOPE, pluginTierOf } from "./tier";

/**
 * @experimental What a community package's name resembles: one of Nextly's
 * plugins (`package`, its package name), or, when it copies no plugin's name,
 * one of Nextly's scopes (`scope`, such as `@nextly-labs`).
 */
export type PluginLookAlike =
  | { kind: "package"; resembles: string }
  | { kind: "scope"; resembles: string };

/**
 * Words that say whose a package is or what kind it is, rather than what it
 * does: taken out before comparing names, so `nextly-plugin-seo` and
 * `seo-for-nextly` both come down to `seo`.
 */
const FRAMING_WORDS = new Set([
  "plugin",
  "plugins",
  "official",
  "for",
  "hq",
  "lab",
  "labs",
]);

/** A name with its separators taken out, so `form-builder` and `formbuilder` compare equal. */
const squashed = (name: string): string => name.replace(/[-_.]/g, "");

/** The scope near Nextly's that `scope` imitates, or nothing when it is not near. */
function nearScope(scope: string): string | undefined {
  // Any other scope with "nextly" in it reads as Nextly's to a person scanning
  // a plan, whatever its spelling; the Labs scope is the one named like a lab.
  if (!squashed(scope).includes("nextly")) return undefined;
  return /lab/.test(scope) ? LABS_SCOPE : OFFICIAL_SCOPE;
}

/** What a catalogue plugin is called, by short name and by its package's own name. */
function namesOf(entry: PluginCatalogueEntry): string[] {
  const own = entry.package.slice(entry.package.indexOf("/") + 1);
  const stem = own.startsWith("plugin-") ? own.slice("plugin-".length) : own;
  return [entry.shortName, stem].flatMap(name => {
    const plain = squashed(name);
    // A plural short name (`forms`) is also copied in the singular (`form`).
    return plain.endsWith("s") ? [plain, plain.slice(0, -1)] : [plain];
  });
}

/**
 * @experimental What a community package's name imitates, or nothing. A
 * package in Nextly's own scopes is never called out: only Nextly publishes
 * there.
 */
export function pluginLookAlike(
  packageName: string,
  catalogue: readonly PluginCatalogueEntry[] = PLUGIN_CATALOGUE
): PluginLookAlike | undefined {
  if (pluginTierOf(packageName) !== "community") return undefined;
  const slash = packageName.indexOf("/");
  const scope = packageName.startsWith("@")
    ? packageName.slice(1, slash === -1 ? undefined : slash)
    : undefined;
  if (`@${scope}` === OFFICIAL_SCOPE || `@${scope}` === LABS_SCOPE) {
    return undefined;
  }

  const imitatedScope = scope === undefined ? undefined : nearScope(scope);
  const words = packageName
    .slice(slash + 1)
    .toLowerCase()
    .split(/[-_.]/)
    .filter(word => word !== "");
  // A name that does not mention Nextly, under a scope that is not near
  // Nextly's, is a package in its own right, however generic its words.
  if (
    imitatedScope === undefined &&
    !words.some(word => word.includes("nextly"))
  ) {
    return undefined;
  }

  const rest = words
    .filter(word => !word.includes("nextly") && !FRAMING_WORDS.has(word))
    .join("");
  const copied = catalogue.find(entry => namesOf(entry).includes(rest));
  if (copied !== undefined) {
    return { kind: "package", resembles: copied.package };
  }
  return imitatedScope === undefined
    ? undefined
    : { kind: "scope", resembles: imitatedScope };
}
