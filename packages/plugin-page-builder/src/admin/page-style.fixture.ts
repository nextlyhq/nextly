/**
 * A site for tests only, with a shared style made since it last published,
 * and a page wearing it: what the page's publish question is tested with,
 * in the question asked before the editor's Publish and in "Choose what to
 * publish…". The site is kept as the Site Style Single keeps it, published
 * and read with the server's own functions, so a test reads what a publish
 * puts live as a visitor's CSS is compiled.
 *
 * @module admin/page-style.fixture
 */
import {
  compileSiteSheet,
  DOCUMENT_FORMAT_VERSION,
  resolveSiteTokens,
  type BlockDocument,
  type NamedClass,
} from "@nextlyhq/blocks-engine";

import { resolveSiteStyle, siteSheet } from "../site-style";
import {
  draftedChanges,
  NO_DESIGN_CHANGES,
  publishedChanges,
  publishedSections,
  type DesignChangeMark,
  type EditorSiteStyle,
} from "../site-style-drafts";
import { readSiteStyleRecord } from "../site-style-record";

/**
 * The text size only Feature card gives a block, as its CSS writes it: no
 * other value of the site's CSS is this one.
 */
export const CARD_SIZE = "1.4375rem";

/** A style the site made since it last published: not live at all. */
export const CARD: NamedClass = {
  id: "s-card",
  slug: "feature-card",
  label: "Feature card",
  orderIndex: 0,
  styles: { base: { base: { fontSize: CARD_SIZE } } },
};

/** Another style the site made since it last published. */
export const BANNER: NamedClass = {
  id: "s-banner",
  slug: "hero-banner",
  label: "Hero banner",
  orderIndex: 2,
  styles: { base: { base: { fontSize: "2.0625rem" } } },
};

/** A style the site published and has not changed since. */
export const NOTE: NamedClass = {
  id: "s-note",
  slug: "quiet-note",
  label: "Quiet note",
  orderIndex: 1,
  styles: { base: { base: { fontSize: "0.875rem" } } },
};

/**
 * The ★ look of a text block, as the site published it: what a text block
 * wearing none of its type's looks draws with, though it names none.
 */
const LEAD_PUBLISHED: NamedClass = {
  id: "s-lead",
  slug: "lead-text",
  label: "Lead text",
  orderIndex: 3,
  blockType: "core/text",
  starred: true,
  styles: { base: { base: { fontSize: "1.0625rem" } } },
};

/** The text block's ★ look, changed since the site last published. */
const LEAD: NamedClass = {
  ...LEAD_PUBLISHED,
  styles: { base: { base: { fontSize: "1.1875rem" } } },
};

/** A page whose one block wears the style `style` names, or none. */
export function pageWearing(style?: string): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "n1",
        type: "core/text",
        version: 1,
        props: {},
        ...(style === undefined ? {} : { classes: [style] }),
      },
    ],
  };
}

/** The site once Feature card was made: Quiet note was published before. */
export function siteWithNewCard(): EditorSiteStyle {
  return siteWithNew([CARD]);
}

/** The site once the text block's ★ look changed: nothing else waits. */
export function siteWithChangedLead(): EditorSiteStyle {
  return siteDrafted([NOTE, LEAD_PUBLISHED], [NOTE, LEAD]);
}

/** The site once `made` were made: Quiet note was published before. */
export function siteWithNew(made: readonly NamedClass[]): EditorSiteStyle {
  return siteDrafted([NOTE], [NOTE, ...made]);
}

/** The site with `drafted` as its styles, `published` as the live ones. */
function siteDrafted(
  published: readonly NamedClass[],
  drafted: readonly NamedClass[]
): EditorSiteStyle {
  const live = { tokens: null, fonts: null, classes: published };
  const sections = { tokens: null, fonts: null, classes: drafted };
  return {
    ...sections,
    breakpoints: null,
    designChanges: draftedChanges(NO_DESIGN_CHANGES, {
      before: live,
      after: sections,
      by: "ana",
      at: "2026-12-24T08:00:00.000Z",
    }),
  };
}

/**
 * The site once the publish route took `marks`: each value they name waits
 * no longer, as the route stores it. Answers the keys published too.
 */
export function afterDesignPublish(
  stored: EditorSiteStyle,
  marks: readonly DesignChangeMark[]
): { stored: EditorSiteStyle; keys: string[] } {
  const keys = marks.map(mark => mark.key);
  const { designChanges, ...sections } = stored;
  return {
    keys,
    stored: {
      ...sections,
      designChanges: publishedChanges(
        designChanges ?? NO_DESIGN_CHANGES,
        keys,
        sections,
        { by: "ana", at: "2026-12-24T09:00:00.000Z" }
      ),
    },
  };
}

/** The site's CSS a visitor is sent: every waiting change put back. */
export function liveCss(stored: EditorSiteStyle): string {
  const { designChanges, ...sections } = stored;
  const live = publishedSections(sections, designChanges ?? NO_DESIGN_CHANGES);
  const sheet = siteSheet(
    resolveSiteStyle(undefined, readSiteStyleRecord(live))
  );
  return compileSiteSheet(
    { ...sheet, tokens: resolveSiteTokens(sheet.tokens) },
    {}
  ).css;
}
