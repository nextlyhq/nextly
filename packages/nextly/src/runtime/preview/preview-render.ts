/**
 * A preview render: the one path that honours a preview link.
 *
 * A link is not a caller anywhere. REST, the admin, the Direct API and plugin
 * routes and services judge a request that carries one as whoever sent it, and
 * read no preview cookie. Only the render of a draft through a content or
 * Single route opens the link, and it opens it here: once the link is verified,
 * reaches the document the route is about to read, and names a sharer who is
 * still an active account.
 *
 * What it yields is not an identity to act as. It names the link's document,
 * the language the route draws it in, and the person who shared it, so each
 * draft gate can ask the ordinary access checks about that person, in that
 * language, at every open. The person holding the link gains nothing from it.
 *
 * @module runtime/preview/preview-render
 */
import {
  isSingleScope,
  previewTokenCovers,
  type PreviewTokenScope,
} from "../../auth/preview/preview-token";
import type { UserContext } from "../../domains/collections/services/collection-types";
import {
  appLocalization,
  previewLanguage,
  withCurrentLanguages,
} from "../../domains/i18n/configured-locales";
import { consoleLogger } from "../../shared/types";

import { resolvePreviewIdentity } from "./preview-identity";
import {
  readPreviewSession,
  type PreviewScopeReaderConfig,
} from "./preview-route";

/** An opened preview link, for the render of the document it names. */
export interface PreviewRender {
  /** The link's document, its language by the site's own code. */
  readonly scope: PreviewTokenScope;
  /**
   * The language the route draws: the one it names, or the site's default
   * where it names none. The sharer is judged in it, whether the link names a
   * language or not, so a link shows each language's draft only where the
   * sharer may save that language. Undefined on a site without languages.
   */
  readonly locale: string | undefined;
  /** The person who shared the link, as the access checks ask about them. */
  readonly sharer: UserContext;
  /**
   * Whether the link was minted to also show the drafts of what the document
   * embeds, each still judged as the sharer by the route that honours it.
   */
  readonly embeddedDrafts: boolean;
}

/**
 * The document a route is about to render a draft of. An entry is named by
 * its collection alone, because the route has not resolved a row yet: the
 * entry the link names is compared against the row it resolves, later.
 */
export type RenderedDocument =
  | { kind: "single"; single: string; locale?: string | undefined }
  | { kind: "entry"; collection: string; locale?: string | undefined };

/**
 * Open the request's preview link for `document`, or null when it may not be
 * opened there: no link, one that no longer verifies, one to another document
 * or language or to a language the site does not have, or one whose sharer
 * cannot be named.
 *
 * Read per request. Whether this visitor is previewing, and whether their link
 * has since expired or been revoked, is a fact about the request in hand.
 */
export async function openPreviewRender(
  config: PreviewScopeReaderConfig,
  document: RenderedDocument
): Promise<PreviewRender | null> {
  const verified = await readPreviewSession(config);
  if (verified === null) return null;
  const { scope, minter, embeddedDrafts } = verified;

  // The document first, in whatever language, so a link to another one costs
  // no lookup.
  const requested = requestedFrom(scope, document);
  if (
    requested === null ||
    !previewTokenCovers({ ...scope, locale: undefined }, requested)
  ) {
    return null;
  }

  // **No identity, no draft.** A link minted before the sharer was recorded,
  // and a sharer whose account has been deleted or deactivated, both arrive
  // here without one. A draft is read trusted, and its fields are judged as
  // the sharer; with no sharer it would be read with no field rules at all.
  // So it is refused, and the request resolves published-only,
  // indistinguishable from an expired link.
  if (minter === undefined) return null;
  const sharer = await resolvePreviewIdentity(minter);
  if (sharer === null) return null;

  // The languages next, now that Nextly has started and can say which the site
  // has: as they are now, since Settings may have changed them through another
  // server.
  const languages = await withCurrentLanguages(() =>
    Promise.resolve(languagesOpened(scope, document))
  );
  if (languages === null) return null;
  const opened = { ...scope, locale: languages.linked };
  if (!previewTokenCovers(opened, { ...requested, locale: languages.routed })) {
    return null;
  }

  return {
    scope: opened,
    locale: languages.drawn,
    sharer,
    embeddedDrafts: embeddedDrafts === true,
  };
}

/**
 * The languages an opening is about, each by the site's own code: the one the
 * link names, the one the route names, and the one drawn, which is the site's
 * default where the route names none. Null where either names one the site does
 * not have: a read would answer that in the default language.
 */
function languagesOpened(
  scope: PreviewTokenScope,
  document: RenderedDocument
): { linked?: string; routed?: string; drawn?: string } | null {
  const linked = languageNamed(scope.locale);
  const routed = languageNamed(document.locale);
  if (routed === null) warnOfUnknownLanguage(document.locale);
  if (linked === null || routed === null) return null;
  return {
    linked,
    routed,
    drawn: routed ?? appLocalization()?.defaultLocale,
  };
}

/** `previewLanguage` of a language that may be left out. */
function languageNamed(code: string | undefined): string | null | undefined {
  return code === undefined ? undefined : previewLanguage(code);
}

/** The languages already warned of: it is the route's configuration, so once is enough. */
const warnedLanguages = new Set<string>();

/** Say why a route opens no preview link: nothing else would. */
function warnOfUnknownLanguage(locale: string | undefined): void {
  if (locale === undefined || warnedLanguages.has(locale)) return;
  warnedLanguages.add(locale);
  consoleLogger.warn(
    `[nextly] A preview link was opened on a route that reads in "${locale}", ` +
      "which is not one of this site's languages, so the route shows no draft. " +
      "Set the route's `locale` to one of them."
  );
}

/**
 * The document the route's request amounts to, compared against the link's.
 *
 * An entry takes the link's own id, since the route compares it against the
 * row it resolves; a link to a Single cannot open a collection entry, so it
 * gives none.
 */
function requestedFrom(
  scope: PreviewTokenScope,
  document: RenderedDocument
): PreviewTokenScope | null {
  if (document.kind === "single") {
    return { kind: "single", single: document.single };
  }
  if (isSingleScope(scope)) return null;
  return { collection: document.collection, entryId: scope.entryId };
}
