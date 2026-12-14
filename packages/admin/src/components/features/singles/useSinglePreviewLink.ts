"use client";

/**
 * The shareable-link wiring for a Single, as one decision rather than three
 * scattered through the form.
 *
 * It exists because the parts are only correct together. The locale has to be
 * RESOLVED before it can be minted against — on a localized Single opened in
 * its default language the editor's active locale is absent, and an absent
 * locale claim is not "the default language": it authorizes every locale, so a
 * link minted that way opens translations that have never been published. And
 * where it cannot be resolved the control has to be withheld, because minting
 * without a claim is that same grant and minting an empty one is refused by the
 * route.
 *
 * @module components/features/singles/useSinglePreviewLink
 */

import { previewLinkLocale } from "@admin/components/features/entries/EntryForm/entry-address";
import type { SelfPreviewScope } from "@admin/hooks/useEntryPreview";
import type { PreviewLinkDocument } from "@admin/services/previewLinkApi";
import type { SinglePreviewLinkLanguage } from "@admin/types/entities";

export interface SinglePreviewLinkInput {
  /** The Single's slug, which is its identity — there is no id to wait for. */
  slug: string;
  /**
   * Whether a link must name a language, and the server's default, from the
   * schema read: the mint's own answer. Absent from an older server.
   */
  linkLanguage: SinglePreviewLinkLanguage | undefined;
  /**
   * Whether the Single carries translations: what decides a link's language
   * where the schema read does not say.
   */
  localized: boolean;
  /** Whether the Single carries a Draft / Published lifecycle. */
  hasStatus: boolean;
  /** The language being edited; absent means the default one. */
  locale: string | undefined;
  /** The site's default language, once localization config has loaded. */
  defaultLocale: string | undefined;
}

export interface SinglePreviewLink {
  /** Whether to offer either preview control at all. */
  isAvailable: boolean;
  /**
   * The document the share popover makes links for and lists, present exactly
   * when a link may be offered. The same object the pane mints against.
   */
  shareDocument: PreviewLinkDocument | undefined;
  /**
   * What an in-admin PANE should mint against.
   *
   * Returned from here rather than rebuilt by the form, because the locale
   * resolution above is the delicate part and two callers resolving it
   * separately is exactly how a pane ends up scoped to a different language
   * than the link beside it. The shareable link and the pane are two surfaces
   * onto one document; the scope is decided once.
   *
   * Always present, because the slug always is. `isAvailable` is the separate
   * question of whether to OFFER a preview, and a caller must gate on it: a
   * scope built while the locale is unresolved deliberately carries no locale,
   * and minting against that would grant every translation.
   */
  scope: SelfPreviewScope;
}

export function useSinglePreviewLink({
  slug,
  linkLanguage,
  localized,
  hasStatus,
  locale,
  defaultLocale,
}: SinglePreviewLinkInput): SinglePreviewLink {
  // The same resolver the entry editor uses, rather than a second rule written
  // here: two answers to "which language is this link for" drift, and the drift
  // is silent because both look correct. Whether a language is needed is the
  // server's answer where the schema read carries it: every installation keeps
  // a translatable field's values per language, so an untranslated Single with
  // a text field needs one as well, which its `localized` flag does not say.
  // Where the editor names no language, the link names the server's default,
  // the one the values are kept under, which the admin does not know on a site
  // that declares no languages.
  const linkLocale = previewLinkLocale(
    linkLanguage === undefined
      ? { localized, locale, defaultLocale }
      : {
          localized: linkLanguage.required,
          locale,
          defaultLocale: linkLanguage.defaultLocale ?? defaultLocale,
        }
  );

  const target: SelfPreviewScope = {
    single: slug,
    ...(linkLocale.kind === "scoped" ? { locale: linkLocale.locale } : {}),
  };

  const isAvailable = hasStatus && linkLocale.kind !== "unresolved";

  return {
    // The same object the shareable link mints against, so the pane cannot open
    // a different language than the link would have shared.
    scope: target,
    // A Single with no publish lifecycle has no pending state to show anyone,
    // so there is nothing to share and the control is not offered.
    isAvailable,
    shareDocument: isAvailable ? target : undefined,
  };
}
