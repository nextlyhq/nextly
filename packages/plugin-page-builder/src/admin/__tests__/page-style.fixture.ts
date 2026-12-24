/**
 * A site for tests only, with a shared style made since it last published,
 * and a page wearing it: what the page's publish question is tested with,
 * in the question asked before the editor's Publish and in "Choose what to
 * publish…". The site is kept as the Site Style Single keeps it, published
 * and read with the server's own functions, so a test reads what a publish
 * puts live as a visitor's CSS is compiled, and a publish leaving a shared
 * style naming a variable the live site lacks is refused as the server
 * refuses it.
 *
 * @module admin/__tests__/page-style.fixture
 */
import {
  compileSiteSheet,
  DOCUMENT_FORMAT_VERSION,
  resolveSiteTokens,
  type BlockDocument,
  type NamedClass,
} from "@nextlyhq/blocks-engine";

import { resolveSiteStyle, siteSheet } from "../../site-style";
import {
  draftedChanges,
  NO_DESIGN_CHANGES,
  publishedChanges,
  publishedSections,
  type DesignChangeMark,
  type EditorSiteStyle,
} from "../../site-style-drafts";
import { readSiteStyleRecord } from "../../site-style-record";
import {
  undefinedSharedStyleVariables,
  undefinedSharedStyleVariablesRefusal,
} from "../../site-style-storage";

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

/** A colour the site made since it last published: not live at all. */
const ACCENT = {
  id: "accent",
  name: "color.accent",
  label: "Accent",
  kind: "color",
  values: { light: "#0F766E" },
};

/** Accent's colour, as its CSS writes it: no other value of the site's CSS is this one. */
export const ACCENT_COLOUR = "#0F766E";

/** A style the site made since it last published, coloured with Accent, which is as new. */
export const CALLOUT: NamedClass = {
  id: "s-callout",
  slug: "callout",
  label: "Callout",
  orderIndex: 4,
  styles: { base: { base: { color: { $token: ACCENT.id } } } },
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

/**
 * The site once Callout and Accent, the colour it names, were made, with
 * `made` made too: Quiet note was published before, and no variable.
 */
export function siteWithNewCallout(
  made: readonly NamedClass[] = []
): EditorSiteStyle {
  return siteDrafted([NOTE], [NOTE, CALLOUT, ...made], {
    published: { tokens: [] },
    drafted: { tokens: [ACCENT] },
  });
}

/**
 * The site with `drafted` as its styles and `tokens.drafted` as its
 * variables, the `published` ones and `tokens.published` as the live ones.
 */
function siteDrafted(
  published: readonly NamedClass[],
  drafted: readonly NamedClass[],
  tokens: { published: unknown; drafted: unknown } = {
    published: null,
    drafted: null,
  }
): EditorSiteStyle {
  const live = { tokens: tokens.published, fonts: null, classes: published };
  const sections = { tokens: tokens.drafted, fonts: null, classes: drafted };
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
 *
 * Refused, as the route refuses it, where the shared styles it puts live
 * name a variable the live site would not define and did before
 * (`undefinedSharedStyleVariables`, the check the route makes), with the
 * words the editor shows: nothing is published.
 */
export function afterDesignPublish(
  stored: EditorSiteStyle,
  marks: readonly DesignChangeMark[]
): { stored: EditorSiteStyle; keys: string[] } {
  const keys = marks.map(mark => mark.key);
  const { designChanges, ...sections } = stored;
  const waiting = designChanges ?? NO_DESIGN_CHANGES;
  const after = publishedChanges(waiting, keys, sections, {
    by: "ana",
    at: "2026-12-24T09:00:00.000Z",
  });
  const unresolved = (changes: typeof waiting) => {
    const live = publishedSections(sections, changes);
    return undefinedSharedStyleVariables(undefined, {
      classes: live.classes,
      held: [],
      tokens: live.tokens,
    });
  };
  const before = new Set(unresolved(waiting));
  const added = unresolved(after).filter(id => !before.has(id));
  if (added.length > 0) {
    const refusal = undefinedSharedStyleVariablesRefusal(added);
    throw new Error(
      validationReasons(refusal.publicData).join(" ") || refusal.publicMessage
    );
  }
  return { keys, stored: { ...sections, designChanges: after } };
}

/** A validation's reasons, as the admin reads them from the route's answer. */
function validationReasons(data: unknown): string[] {
  if (typeof data !== "object" || data === null || !("errors" in data)) {
    return [];
  }
  const { errors } = data;
  return Array.isArray(errors)
    ? errors.flatMap((issue: unknown) =>
        typeof issue === "object" &&
        issue !== null &&
        "message" in issue &&
        typeof issue.message === "string"
          ? [issue.message]
          : []
      )
    : [];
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
