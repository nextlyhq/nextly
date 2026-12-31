/**
 * The Visitor words screen's contract: where it is, the permission it asks,
 * the route it reads and saves through, and what that route answers. Read by
 * the plugin's declaration, the route and the screen, so the three cannot
 * disagree.
 *
 * No React and no admin imports here: the server reads this module too.
 *
 * @module visitor-words-contract
 */
import type { VisitorWords } from "./utils/visitor-words";

/**
 * The plugin's admin slug, which core derives from its name; the plugin's
 * contribution ids are written with it too.
 */
const FORMS_ADMIN_SLUG = "nextlyhq-plugin-form-builder";

/** The permission that lets a person change the words visitors see. */
export const EDIT_FORM_WORDS = {
  action: "edit",
  resource: "form-words",
} as const;

/** That permission, as the role screen and a menu entry spell it. */
export const EDIT_FORM_WORDS_PERMISSION: string = `${EDIT_FORM_WORDS.action}-${EDIT_FORM_WORDS.resource}`;

/** The screen: its path under the plugin, and its component. */
export const VISITOR_WORDS_PAGE: {
  readonly path: "visitor-words";
  readonly component: "@nextlyhq/plugin-form-builder/admin#VisitorWordsPage";
} = {
  path: "visitor-words",
  component: "@nextlyhq/plugin-form-builder/admin#VisitorWordsPage",
};

/** Where the screen is, for a link or a menu entry. */
export const VISITOR_WORDS_PAGE_HREF: string = `/admin/plugins/${FORMS_ADMIN_SLUG}/${VISITOR_WORDS_PAGE.path}`;

/** The route the screen reads (`GET ?language=`) and saves (`PUT`) through. */
export const VISITOR_WORDS_ROUTE_PATH = "/visitor-words";

/** One word, as the screen shows it for one language. */
export interface VisitorWordRow {
  readonly key: keyof VisitorWords;
  /** What visitors read while nothing is saved: the site's or the plugin's. */
  readonly fallback: string;
  /** Whether that is a word the site's developer set in code. */
  readonly fromCode: boolean;
  /** The word saved for this language, or `""` for none. */
  readonly saved: string;
}

/** The route's answer: one language's words, and what else can be chosen. */
export interface VisitorWordsRead {
  /** The site's languages, its default first. */
  readonly languages: readonly string[];
  /** The language these words are for. */
  readonly language: string;
  /**
   * The version of the stored words this read saw, sent back with a save so
   * someone else's save in between is not overwritten; `null` before any.
   */
  readonly version: string | null;
  readonly words: readonly VisitorWordRow[];
}

/** A save: one language's words, every one; a blank word is the default. */
export interface VisitorWordsSave {
  readonly language: string;
  readonly version: string | null;
  readonly words: Readonly<Partial<Record<keyof VisitorWords, string>>>;
}

/** What a save that someone else's save overtook is told. */
export const VISITOR_WORDS_STALE_MESSAGE =
  "Someone else saved these words; reload to see their changes.";
