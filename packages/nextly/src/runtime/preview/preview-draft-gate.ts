/**
 * `previewDraftGate` — wire a preview token to a content route's `draft` hook.
 *
 * The pieces to do this already existed: `readPreviewScope` re-verifies the
 * token, `previewTokenCovers` decides whether a scope reaches a document, and
 * `ContentRouteConfig.draft` is asked per path. What did not exist was anything
 * JOINING them, so every site had to write the join itself from a doc comment.
 *
 * **That is why this is a function rather than an example.** The join is short
 * and it is security-critical, and its failure is silent in the expensive
 * direction: Next's draft mode is one boolean for the whole host, so answering
 * from `draftMode().isEnabled` alone turns a link scoped to ONE unpublished
 * entry into a key to every unpublished entry in the configured collections,
 * for the life of the session. Nothing errors, nothing logs, and the page looks
 * right to whoever opened it. A recipe each caller retypes is not a boundary.
 *
 * @module runtime/preview/preview-draft-gate
 */
import { assertEntryPreviewable } from "../../api/preview-access";
import {
  isSingleScope,
  type PreviewTokenScope,
} from "../../auth/preview/preview-token";
import type { UserContext } from "../../domains/collections/services/collection-types";
import type { ResolvedContext } from "../routing/content-route";

import { openPreviewRender } from "./preview-render";
import type { PreviewScopeReaderConfig } from "./preview-route";
import { previewAwaitsTranslations } from "./preview-translations";

/**
 * What a content route hands its `draft` hook for the path being resolved.
 *
 * DERIVED from the route's own context rather than restated, and the `locale`
 * member is why. Restating it compiles for as long as the two spellings agree,
 * and the day the route renames or drops that member this gate reads
 * `undefined` and stops comparing locale at all — granting a token minted for
 * one translation against every other. Naming the members here makes that a
 * compile error. The import is type-only, so nothing links `runtime/preview` to
 * `runtime/routing` at runtime.
 */
export type DraftGateRequest = Pick<
  ResolvedContext,
  "collection" | "slug" | "locale"
>;

/** Options for {@link previewDraftGate}. */
export interface PreviewDraftGateConfig extends PreviewScopeReaderConfig {
  /**
   * Where a link's document is served, as the preview route's own
   * `redirectTo` answers it: a site that gives the route its own resolver
   * gives this gate the same one, so the path a link sends its holder to and
   * the path this gate grants are one answer. Defaults to the route's
   * default resolver. Asked with no request in hand, so it must answer with
   * a site-relative path.
   */
  redirectTo?: (
    scope: PreviewTokenScope
  ) => string | null | Promise<string | null>;
}

/**
 * What a preview link minted to show the drafts of what its page embeds (the
 * components it places, and the header and footer it is drawn inside) grants
 * a route: per embedded document, whether its latest saved draft may be drawn.
 *
 * A question rather than a list, asked of each document the page turns out to
 * embed, because nothing knew that list when the link was minted. The answer is
 * the SHARER's, through the same check the page's own draft passes at every
 * render, so a draft the sharer may not preview, or may no longer, is drawn
 * published.
 *
 * @experimental
 */
export interface EmbeddedDraftsGrant {
  /** Whether the draft of `id` in `collection` may be drawn in this preview. */
  allows: (collection: string, id: string) => Promise<boolean>;
}

/** What {@link previewDraftGate} grants a request its link opens. */
export interface PreviewDraftGrant {
  entryId: string;
  readAs: UserContext;
  /**
   * The language the sharer was judged in, by the site's own code: read the
   * draft in this one. Absent on a site without languages.
   */
  locale?: string;
  /**
   * The site-relative path the link's document is served at, its working
   * draft's, as the preview route redirects to it, where this gate can tell.
   * A route that draws other documents too grants the draft only at this
   * path.
   */
  at?: string;
  /**
   * Present only on a link minted to show embedded drafts. Without it, every
   * document the page embeds is read published, as before.
   *
   * @experimental
   */
  embeddedDrafts?: EmbeddedDraftsGrant;
}

/**
 * Whether the draft of `id` in `collection` may be drawn in `locale` as
 * `sharer`, asked at every render of the page's own draft and of each one it
 * embeds. The link is minted by the same check.
 */
async function sharerMayPreview(
  collection: string,
  id: string,
  sharer: UserContext,
  locale: string | undefined
): Promise<boolean> {
  try {
    if (await previewAwaitsTranslations("collection", collection)) return false;
    await assertEntryPreviewable(collection, id, sharer, {
      // FALSE, and this is the load-bearing half. A render is an anonymous
      // public request: nothing ran the coarse RBAC / code-defined access
      // gate for it, so claiming otherwise would skip the check that notices
      // a sharer's role was withdrawn, leaving this "re-authorization" able
      // to catch only a deleted or deactivated account.
      routeAuthorized: false,
      // The language being drawn, so the sharer is asked what a save of it
      // would ask them, whichever languages the link opens.
      ...(locale === undefined ? {} : { locale }),
    });
    return true;
  } catch {
    // Refused rather than propagated, or the document is gone. A revoked link
    // is an ordinary request outcome: the visitor sees the published page or
    // a 404, the same as an expired one, not a 500 on a page that was working
    // yesterday.
    return false;
  }
}

/** The route's own default resolver of where a link's document is served. */
async function defaultResolver(): Promise<
  NonNullable<PreviewDraftGateConfig["redirectTo"]>
> {
  const { defaultRedirectTo } = await import("./preview-route-defaults");
  return scope => defaultRedirectTo(scope);
}

/**
 * The path part of where a link sends its holder: a site-relative target as
 * it is, an absolute one's path, without a query or a fragment, which name no
 * other document. Null where there is none.
 */
function sitePathOf(target: string | null): string | null {
  if (target === null || target === "") return null;
  try {
    // A site-relative target is read against a placeholder origin: only its
    // path is kept.
    return new URL(target, "http://site.invalid").pathname;
  } catch {
    return null;
  }
}

/**
 * A `draft` hook that grants exactly what the request's preview token covers.
 *
 * Returns `{ entryId }` rather than `true`, and that is the load-bearing half.
 * A slug is not unique across collections or over time, so `true` grants
 * whichever row the route happens to resolve the path to — which need not be
 * the entry the token was minted for. Naming the entry lets the route check the
 * grant against the document it actually resolved, so the identity comparison
 * happens against the resolved row rather than against a path.
 *
 * ```ts
 * createBlocksPage({
 *   collections: ["pages"],
 *   field: "content",
 *   draft: previewDraftGate({ secret, generation, cookies }),
 * });
 * ```
 *
 * **Callable with no argument, which is how it should normally be written.**
 * The three values it needs — the signing secret, the revocation generation and
 * the request's cookies — are facts about the booted instance and the request
 * in hand rather than decisions a site makes. Requiring them turned a one-line
 * gate into a paragraph of wiring, and a gate nobody writes is worse than an
 * absent one: the preview link mints, redirects, and then answers 404 from a
 * page that looks entirely correct.
 *
 * **The route's own `status` is deliberately left alone.** It widens internally
 * for the request a grant applies to, so configuring `status: "all"` adds
 * nothing and takes something away: the widened scope then also covers the
 * resolver's id/slug mismatch path, where a visitor holding a token for entry A
 * asking for a DIFFERENT unpublished slug in the same collection can be answered
 * with that unrelated entry. Per-entry scope is the whole point of the token, so
 * a configuration that defeats it must not be taught alongside the thing that
 * enforces it.
 */
export function previewDraftGate(
  config: PreviewDraftGateConfig = {}
): (request: DraftGateRequest) => Promise<PreviewDraftGrant | false> {
  return async ({ collection, locale }) => {
    // The link is opened for this collection in the route's language, or not
    // at all. The entry it names is the link's own, because the route has not
    // resolved a document yet and this gate must not read one of its own to
    // guess: the route compares it against the row it resolves.
    const render = await openPreviewRender(config, {
      kind: "entry",
      collection,
      locale,
    });
    // A link to a Single never opens here; asked again so the entry's id is
    // in hand.
    if (render === null || isSingleScope(render.scope)) return false;
    const { scope, sharer: readAs } = render;

    // Asked again, on every render, and that is what makes revocation real.
    //
    // Rebuilding the sharer's identity re-evaluates FIELD rules against their
    // current permissions and nothing else: the read below runs with
    // `overrideAccess: true`, so the collection gate is bypassed. A sharer who
    // loses their update role would therefore keep serving the draft to whoever
    // holds the link until it expired — an account that is still ACTIVE, so the
    // deactivation check does not reach it either.
    //
    // The SAME function the mint uses, rather than a second implementation of
    // "may this person preview this entry". Two versions of that question agree
    // on the day they are written; the one that drifts is the one nobody runs,
    // and here they would drift into a link that mints and cannot render, or
    // renders and should not.
    if (
      !(await sharerMayPreview(
        collection,
        scope.entryId,
        readAs,
        render.locale
      ))
    ) {
      return false;
    }

    // Where the link's document is served: the redirect's own answer, asked
    // on every render as the rest of the grant is, so a draft that moved
    // since is found where it is now. Where it cannot be told here (a
    // collection that declares no preview address, or an absolute one the
    // redirect resolved against the request's origin, which a render does not
    // have), the grant says no path, and a route takes it only where it can
    // tell the document is this path's by other means.
    const at = sitePathOf(
      await (config.redirectTo ?? (await defaultResolver()))(scope)
    );

    return {
      entryId: scope.entryId,
      readAs,
      ...(render.locale === undefined ? {} : { locale: render.locale }),
      ...(at === null ? {} : { at }),
      ...(render.embeddedDrafts
        ? {
            embeddedDrafts: {
              allows: (embedded, id) =>
                sharerMayPreview(embedded, id, readAs, render.locale),
            },
          }
        : {}),
    };
  };
}
