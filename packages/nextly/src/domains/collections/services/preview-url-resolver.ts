/**
 * Where an entry previews: one answer, derived once.
 *
 * A collection may declare a preview two ways, and they are disjoint by
 * construction. A code-first collection declares `url`, a function of the entry
 * that only exists in the server's module graph. A UI-created collection
 * declares `urlTemplate`, a string with `{field}` placeholders, because there is
 * nowhere for it to write a function. Both answer the same question, so both are
 * answered here rather than at each call site.
 *
 * The function is why this runs on the server at all. No column can hold it, so
 * the admin cannot read it back from the registry the way it reads every other
 * `admin` option — it has to ASK. That has a second consequence worth stating
 * plainly, because it is the reason the site URL is read here and not in the
 * browser: resolving in the admin would mean the admin reading site settings,
 * and `settings` is a system resource that the `editor` and `author` presets do
 * not grant. Those are precisely the roles that share preview links. Resolving
 * server-side means the caller needs access to the COLLECTION and never to
 * settings, so the permission a previewer already holds is the only one asked
 * for.
 *
 * @module domains/collections/services/preview-url-resolver
 */

/**
 * A preview declaration, as either authoring path may write it.
 *
 * The two fields are alternatives rather than a pair: `url` comes from
 * `CollectionPreviewConfig` (code-first, where it is required) and `urlTemplate`
 * from the dynamic-collection admin config (UI-created, where no function can be
 * stored). Both are optional here because this type is the union the resolver
 * sees, not either authoring surface.
 */
import {
  addressSegment,
  addressSegments,
} from "../../public-addresses/address-spelling";

import type { PreviewViewportsDeclaration } from "./preview-viewports";

export interface PreviewDeclaration {
  /** Code-first: computes the URL from the entry, or declines by returning null. */
  url?: (entry: Record<string, unknown>) => string | null;
  /** UI-created: a path with `{fieldName}` placeholders. */
  urlTemplate?: string;
  /**
   * The viewport widths this preview offers, as a list or as a function of
   * whatever state holds them.
   *
   * Declared rather than inferred, for the reason the URL is: nothing here can
   * know the widths a site's CSS actually breaks at. A page may be built with
   * the page builder, with Tailwind, or with hand-written media queries, and
   * only the first is data this system holds — so a shipped phone/tablet/desktop
   * list would be a claim about somebody else's stylesheet.
   *
   * The function form exists because a site's breakpoints are stored data an
   * author edits: a value captured at boot goes stale, and this is evaluated per
   * mint on the server where the current one is readable. Neither form reaches
   * the browser; the resolved list does.
   */
  breakpoints?: PreviewViewportsDeclaration;
}

/**
 * What a preview resolution can say, including that it cannot answer.
 *
 * Four cases and not two, deliberately. Three of them render as "no preview
 * button", so collapsing them into `null` is the tempting simplification — and
 * it is the one that caused the defect this shape exists to prevent. A resolver
 * that answers `null` for "the site URL is not configured" is indistinguishable
 * from one answering `null` for "this collection has no preview", so a caller
 * that wants to recover has nothing to branch on and reaches for the only origin
 * it can see: its own. That is the admin's host, which is confidently wrong.
 *
 * `notConfigured` and `unavailable` are also worth separating even though both
 * hide the button, because only one of them is a state the editor can leave: an
 * entry with no slug yet becomes previewable once it has one, while a collection
 * with no preview declaration never does.
 */
export type PreviewUrlResolution =
  /** A complete, absolute URL. */
  | { status: "resolved"; url: string }
  /** This collection declares no preview at all. */
  | { status: "notConfigured" }
  /**
   * A preview is declared, but not for this entry right now — the authored
   * function returned null, or a template placeholder has no value yet.
   */
  | { status: "unavailable" }
  /**
   * A path was produced and nothing can name a host for it. Distinct from every
   * case above because a guess IS available here and is wrong.
   *
   * Covers a site URL that is absent AND one that is unusable — a scheme the
   * browser would execute rather than navigate to, which is refused rather than
   * returned. Both share one remedy: an administrator sets a real site URL. They
   * are merged for that reason and not because they are the same event.
   */
  | { status: "noSiteUrl"; path: string }
  /**
   * The declaration itself could not produce an address: the authored `url`
   * function threw, or the pieces it returned do not compose into a URL under
   * the site.
   *
   * Kept apart from `unavailable` because the two are different EVENTS, and the
   * separation is deliberately not a claim about the remedy. `unavailable` is
   * the declaration DECLINING — it returned null, or a placeholder has no value
   * — which is a definite statement that there is no address yet. This one is
   * the declaration FAILING, and a caught throw does not say whether the fault
   * is in the declaration or in a value on this document that it did not
   * expect: `entry.slug.toUpperCase()` raises the same `TypeError` on a
   * declaration reading the wrong field name as it does on a document whose
   * `slug` was never filled in. (Note what the example is NOT — an EMPTY slug
   * does not throw, since `"".toUpperCase()` is `""`. The data-dependent case
   * is a MISSING value, not a blank one, and getting that wrong makes the
   * whole distinction sound hypothetical when it is not.)
   *
   * So a caller may say the declaration failed. It may not say which document
   * that is true for.
   */
  | { status: "declarationFailed" };

/**
 * True when a collection declares a preview by either route.
 *
 * Exported because the admin needs the button's PRESENCE without a round trip,
 * and a boolean is something the registry can store even though the function it
 * is derived from is not. Both readers ask this one predicate: the projection
 * that persists `hasPreview` and the resolver below. Deriving the stored boolean
 * from the same expression that decides the resolution is what keeps a persisted
 * `hasPreview: true` from outliving the declaration it was computed from.
 */
export function hasPreviewConfigured(
  preview: PreviewDeclaration | undefined
): boolean {
  if (!preview) return false;
  return typeof preview.url === "function" || Boolean(preview.urlTemplate);
}

/**
 * The text a field value contributes to a URL, or null if it cannot contribute.
 *
 * An allowlist of the types that have a meaningful string form, rather than a
 * denylist of the ones that do not. The two are not equivalent: excluding
 * objects leaves functions through, and `String(fn)` is the function's SOURCE
 * TEXT — a long, valid-looking path segment. Naming what is permitted cannot
 * develop that kind of gap as the set of possible field values grows.
 *
 * Empty string is rejected alongside null and undefined because all three mean
 * the same thing to an editor: the field has not been filled in, so no URL can
 * be built from it yet.
 */
function asUrlSegment(value: unknown): string | null {
  if (typeof value === "string") return value === "" ? null : value;
  if (typeof value === "number")
    return Number.isFinite(value) ? String(value) : null;
  if (typeof value === "boolean") return String(value);
  if (typeof value === "bigint") return value.toString();
  return null;
}

/**
 * The schemes a resolved preview URL may carry.
 *
 * The result of this module is assigned to `location.href` by the admin, so what
 * comes back is not a string — it is something the browser will EXECUTE if the
 * scheme says so. `javascript:` and `data:` both run script in the assigning
 * document's origin, which for the preview tab is the admin's own.
 *
 * An allowlist rather than a check for the two known-bad schemes: `vbscript:`,
 * `blob:` and whatever a future engine adds would each need their own entry, and
 * the gap would be silent. Naming what may navigate cannot develop that gap.
 */
const NAVIGABLE_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * Parse `value` as an absolute URL that is safe to navigate to, or null.
 *
 * One predicate for both places an absolute URL enters this module — the site
 * URL read from settings, and a declaration that returned a full URL itself — so
 * the two cannot end up holding different opinions about what is navigable.
 *
 * The site URL is the reason this exists. It is stored through an API whose
 * schema is `z.string().url()`, and that accepts any scheme the WHATWG parser
 * does: `javascript:alert(1)` validates. Without this, such a value would be
 * concatenated with a path, returned as `resolved`, and assigned to a
 * same-origin blank tab — turning a settings write into script execution in the
 * admin for whoever next clicks Preview.
 */
export function asNavigableUrl(value: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  return NAVIGABLE_PROTOCOLS.has(parsed.protocol) ? parsed : null;
}

/**
 * Substitute `{fieldName}` placeholders with entry values.
 *
 * Returns null when any placeholder has no usable value, which is the
 * `unavailable` case: a template naming `{slug}` cannot produce a URL for an
 * entry whose slug has not been filled in yet. Values are compared against
 * null/undefined/empty-string rather than tested for truthiness, so a legitimate
 * `0` or `false` interpolates instead of suppressing the whole URL.
 */
function interpolate(
  template: string,
  entry: Record<string, unknown>,
  pathFields: ReadonlySet<string> = NO_PATH_FIELDS
): string | null {
  const placeholders = template.match(/\{(\w+)\}/g);
  if (!placeholders) return template;

  let result = template;
  for (const placeholder of placeholders) {
    const field = placeholder.slice(1, -1);
    const text = asUrlSegment(entry[field]);
    if (text === null) return null;
    result = result.replace(
      placeholder,
      substitutedValue(text, field, inPath(result, placeholder), pathFields)
    );
  }
  return result;
}

/** Whether `placeholder` sits in `template`'s path, before any query or fragment. */
function inPath(template: string, placeholder: string): boolean {
  const query = template.search(/[?#]/);
  return query === -1 || template.indexOf(placeholder) < query;
}

/**
 * A value as it goes into a URL: in the path, an address segment by the one
 * serialiser (or each segment of a path field's value); in a query or
 * fragment, encoded as it is, its bytes kept, since it is data such as an
 * id rather than an address.
 */
function substitutedValue(
  text: string,
  field: string,
  path: boolean,
  pathFields: ReadonlySet<string>
): string {
  if (!path) return encodeURIComponent(text);
  return pathFields.has(field) ? encodedPath(text) : addressSegment(text);
}

/** No field's value is a path unless a caller names it one. */
const NO_PATH_FIELDS: ReadonlySet<string> = new Set();

/**
 * A path field's value as it goes into a URL: each segment encoded with its
 * `/` kept, where the value is a path of real segments (a page stored at
 * `docs/install`), so its link names the address it is served at. Anything
 * else is encoded whole, so `../admin` can never step out of the template it
 * is placed in.
 */
function encodedPath(text: string): string {
  const segments = text.split("/");
  const isPath =
    segments.length > 1 &&
    segments.every(
      segment => segment !== "" && segment !== "." && segment !== ".."
    );
  return isPath ? addressSegments(segments) : addressSegment(text);
}

/**
 * A code-first `preview.url` function built from a `{field}` template.
 *
 * The two authoring paths are disjoint by construction — a code-first
 * collection declares a function, a UI-created one declares a template string —
 * so a package that ships a collection in code and wants to express its preview
 * as a PATH has no way to say so. This bridges them, and it is built on the
 * same `interpolate` the template path uses rather than beside it: two
 * substitution rules that agree today would drift, and the drift is silent
 * because a wrong preview URL still looks like a URL.
 *
 * Returns `null` for an entry whose placeholders are not all filled, which the
 * resolver reports as `unavailable` — an entry with no slug yet is not
 * previewable, and will be once it has one.
 */
export function previewUrlFromTemplate(
  template: string,
  options: {
    /**
     * The fields whose values are paths of several segments, such as the
     * slug of a collection with `db.slugPaths`: their `/` is kept and each
     * segment encoded. Every other value is encoded whole.
     *
     * @experimental Settles with multi-segment page addresses.
     */
    readonly pathFields?: readonly string[];
  } = {}
): (entry: Record<string, unknown>) => string | null {
  const pathFields = new Set(options.pathFields ?? []);
  return entry => interpolate(template, entry, pathFields);
}

/**
 * Resolve the preview URL for one entry.
 *
 * `siteUrl` is where the reader's site is served, which is what turns the
 * authored path into something that survives being pasted into an email. A
 * declaration that already returns an absolute URL is passed through untouched —
 * an author who writes a full URL has named the host deliberately, and
 * re-basing it against the configured site would override that.
 */
export function resolvePreviewUrl({
  preview,
  entry,
  siteUrl,
}: {
  preview: PreviewDeclaration | undefined;
  entry: Record<string, unknown>;
  siteUrl: string | null;
}): PreviewUrlResolution {
  if (!hasPreviewConfigured(preview)) return { status: "notConfigured" };

  let path: string | null = null;

  if (typeof preview?.url === "function") {
    // The authored function is user code running inside a request. It may throw,
    // and a throw here is the declaration failing rather than the server
    // failing, so it is reported rather than escaping the request — and
    // reported as its own status, because a deliberate `return null` states
    // that there is no address yet while a throw states only that producing one
    // did not work.
    try {
      path = preview.url(entry);
    } catch {
      return { status: "declarationFailed" };
    }
  } else if (preview?.urlTemplate) {
    path = interpolate(preview.urlTemplate, entry);
  }

  if (path === null || path === "") return { status: "unavailable" };

  // An author who returned a full URL named the host deliberately, so it is not
  // re-based against the configured site. It still has to be navigable: the
  // declaration is user code and may compute anything.
  const absolute = asNavigableUrl(path);
  if (absolute) return { status: "resolved", url: path };

  // A relative path cannot carry a scheme, so it needs no such check — a value
  // like `javascript:...` fails to parse as absolute above and lands here, where
  // joining it under the site's origin makes it an ordinary path segment.
  const base = siteUrl === null ? null : asNavigableUrl(siteUrl);
  if (!base) return { status: "noSiteUrl", path };

  // Join without doubling or dropping the separator: the configured site may or
  // may not carry a trailing slash, and an authored path may or may not lead
  // with one.
  const basePath = `${base.origin}${base.pathname}`.replace(/\/+$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;

  const joined = joinUnderSite(`${basePath}${suffix}`, base);
  // The pieces parsed separately and not together, which is a declaration this
  // resolver cannot turn into an address.
  //
  // DEFENSIVE: the candidate is built from an origin and path this function
  // already parsed, so nothing an author can return reaches it today. It is
  // held because that is a property of the composition above rather than of
  // `joinUnderSite`, and an assertion over a value already in hand costs
  // nothing while its rejection branch never runs.
  if (joined === null) return { status: "declarationFailed" };
  return { status: "resolved", url: joined };
}

/**
 * An authored path placed under the configured site, keeping what the site URL
 * itself declared.
 *
 * The site's own query and fragment are CARRIED rather than discarded. A site
 * URL may legitimately hold one — a tenant selector is the usual reason — and
 * the settings schema accepts it, so dropping it would send a visitor to the
 * same path on a different tenant. It would also disagree with the minted link,
 * which keeps it: the reviewer's first request would arrive scoped correctly and
 * the redirect would then strip the scope.
 *
 * The authored path wins a conflict. It describes one document while the site
 * URL describes the deployment, so the narrower statement is the one to honour.
 */
function joinUnderSite(candidate: string, base: URL): string | null {
  try {
    const joined = new URL(candidate);
    for (const [key, value] of base.searchParams) {
      if (!joined.searchParams.has(key)) joined.searchParams.append(key, value);
    }
    if (joined.hash === "" && base.hash !== "") joined.hash = base.hash;
    return joined.toString();
  } catch {
    return null;
  }
}
