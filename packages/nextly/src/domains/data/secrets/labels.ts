/**
 * The six labels every stored value carries, and where each may go.
 *
 * Anything that writes a site's data somewhere else (an export to another
 * site, a backup of this one, a pull to a developer's machine) decides value
 * by value what may go. Listing the places that hold secrets and passing the
 * rest through left every new free-text column passing until someone noticed
 * it could quote a credential. So the rule is the other way round: a value
 * leaves only when its label says it may.
 *
 * - `content`: what people write and publish, and its structure.
 * - `settings`: how the site's content is shaped and shown (menus, titles,
 *   languages, templates). Moves with content.
 * - `personal`: about a person (an account, an address, a submission).
 *   Leaves an export only when the person exporting asks for people.
 * - `credential`: lets whoever holds it sign in or act as someone (a password
 *   hash, a token, an API key).
 * - `secret`: a key or a value core cannot read that may hold one (a sealed
 *   provider setting, a signing secret, a webhook address).
 * - `runtime`: the site's own working state and logs (job runs, deliveries,
 *   locks, caches). Stays with the site.
 *
 * An export carries `content` and `settings`, and `personal` when asked. A
 * backup of the site, which is always encrypted, also carries `credential`
 * and `secret`; it carries `runtime` only for the logs a restore needs back.
 *
 * @module domains/data/secrets/labels
 */

/** What a stored value is, which decides where it may go. */
export type DataLabel =
  | "content"
  | "settings"
  | "personal"
  | "credential"
  | "secret"
  | "runtime";

/** Every label, in the order the docs list them. */
export const DATA_LABELS: readonly DataLabel[] = [
  "content",
  "settings",
  "personal",
  "credential",
  "secret",
  "runtime",
];

/** The labels that never leave in an export, whatever is asked. */
export type HomeLabel = "credential" | "secret" | "runtime";

/** Where rows are going. */
export type OutgoingProfile =
  /** To another site or a file a person keeps. People only when asked. */
  | { readonly kind: "export"; readonly includePersonal: boolean }
  /** This site's own backup, always encrypted. */
  | { readonly kind: "backup" };

/**
 * Whether a value with this label goes out under this profile.
 *
 * `keptInBackups` marks a runtime table whose rows a backup carries (the
 * activity and security logs, which a restore adds back); it changes nothing
 * for an export.
 */
export function labelLeaves(
  label: DataLabel,
  profile: OutgoingProfile,
  keptInBackups = false
): boolean {
  switch (label) {
    case "content":
    case "settings":
      return true;
    case "personal":
      return profile.kind === "backup" || profile.includePersonal;
    case "credential":
    case "secret":
      return profile.kind === "backup";
    case "runtime":
      return profile.kind === "backup" && keptInBackups;
  }
}
