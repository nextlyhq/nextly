/**
 * The mark drawn beside a block's name, in the palette and in the layers tree.
 *
 * The engine names a CONCEPT — `"columns"`, `"quote"` — and this file is the
 * only place that decides what that concept looks like. That separation is the
 * whole point of the vocabulary: art direction changes here, and no block
 * definition, no plugin and no stored document changes with it.
 *
 * Every mark is DECORATIVE. A block's name is always rendered beside it as
 * text, so an icon that announced itself would make a screen reader say the
 * same thing twice, and one announcing as an unnamed image would be worse than
 * silence. The same bargain the layers badges already strike.
 */
import {
  AudioLines,
  Blocks,
  Calendar,
  ChevronsUpDown,
  Code,
  Columns3,
  Component,
  Copy,
  FileText,
  Frame,
  Grid3x3,
  Heading,
  Image,
  Images,
  Link,
  List,
  Map,
  Minus,
  MousePointerClick,
  MoveVertical,
  PanelTop,
  PanelTopOpen,
  Quote,
  RectangleVertical,
  Repeat,
  ScanText,
  Search,
  ShoppingCart,
  Square,
  SquareCheck,
  SquareStack,
  Star,
  StretchVertical,
  Table2,
  TrendingUp,
  Type,
  User,
  Video,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type React from "react";

import { REUSE_FAMILY_WORDS, type ReuseFamily } from "../glossary/words";

/**
 * One drawing per concept in the engine's vocabulary.
 *
 * Written out rather than derived, because there is nothing to derive it from:
 * a concept and the glyph that reads as that concept are related by judgement,
 * not by rule. `blockIconsCoverTheVocabulary` in the tests is what holds this
 * table to `BLOCK_ICONS`, so a concept added to the engine and not drawn here
 * fails rather than silently falling back to the generic mark.
 *
 * **Every name here must exist at this package's DECLARED peer floor**, which
 * `package.json` puts at `lucide-react >=0.400.0` — not merely at whatever
 * version is installed while developing. Lucide renames icons and DROPS the old
 * names: `BarChart3`, `CheckSquare` and `Columns` are all gone from 0.544, and
 * `ChartColumn` and `SquareDashed` do not yet exist at 0.400. A name from
 * either end of that range makes the built shell, which keeps lucide external
 * and imports these statically, fail to link before a panel can render — every
 * block in the editor gone, for a decorative glyph.
 *
 * So a concept takes a long-standing name over the current canonical one where
 * they differ, and `everyConceptDrawsAGlyph` in the tests renders all of them.
 * Prefer that to raising the floor: widening what a host must install is a real
 * cost for every consumer, and it is not worth paying for a mark.
 */
const ICONS: Record<string, LucideIcon> = {
  // Structure
  section: PanelTop,
  container: Square,
  columns: Columns3,
  column: RectangleVertical,
  card: SquareStack,
  grid: Grid3x3,
  accordion: ChevronsUpDown,
  panel: PanelTopOpen,
  tabs: StretchVertical,
  divider: Minus,
  spacer: MoveVertical,
  // Content
  heading: Heading,
  text: Type,
  "rich-text": FileText,
  list: List,
  quote: Quote,
  code: Code,
  table: Table2,
  link: Link,
  // Media
  image: Image,
  gallery: Images,
  video: Video,
  audio: AudioLines,
  embed: Frame,
  map: Map,
  // Interactive and data
  button: MousePointerClick,
  form: SquareCheck,
  search: Search,
  loop: Repeat,
  chart: TrendingUp,
  calendar: Calendar,
  user: User,
  cart: ShoppingCart,
  star: Star,
  component: Component,
  // An entry's own content, drawn read-only inside its template: a page of
  // lines inside a frame, the content and the template around it.
  entry: ScanText,
};

/**
 * What is drawn for a block that names no icon, or names one this editor has
 * never heard of.
 *
 * The same mark for both, deliberately. An editor cannot tell a plugin author's
 * typo from a concept a newer engine added, and drawing a warning for one would
 * put a defect badge on a block that is merely newer than the editor reading
 * it. A block that draws SOMETHING keeps its row the same shape as every other,
 * which is what makes a list of them scannable at all.
 */
const FALLBACK: LucideIcon = Blocks;

/** Props for {@link BlockIconMark}. */
export interface BlockIconMarkProps {
  /** The concept the block named, if it named one. */
  readonly icon?: string;
  /** Edge length in pixels. */
  readonly size?: number;
}

/**
 * Draw a block's mark.
 *
 * `Object.hasOwn` before the lookup, because the name is a string that reached
 * here from a block definition — a plugin's, in the general case — and this
 * table inherits from `Object.prototype`. An icon named `"constructor"` or
 * `"toString"` would otherwise resolve to an inherited FUNCTION, which is then
 * used as a JSX element type and throws while rendering the panel. The same
 * hazard the rich-text renderer already guards its node tables against.
 */
export function BlockIconMark({
  icon,
  size = 16,
}: BlockIconMarkProps): React.JSX.Element {
  const Mark =
    icon !== undefined && Object.hasOwn(ICONS, icon)
      ? (ICONS[icon] ?? FALLBACK)
      : FALLBACK;
  return (
    <span className="nx-block-icon" aria-hidden="true">
      <Mark size={size} />
    </span>
  );
}

/** The concepts this editor can draw. Exported for the coverage test. */
export const DRAWN_ICONS: readonly string[] = Object.keys(ICONS);

/** Each family's icon, word and tip. */
const FAMILIES: Readonly<
  Record<
    ReuseFamily,
    { readonly Glyph: LucideIcon; readonly word: string; readonly tip: string }
  >
> = {
  linked: {
    Glyph: Link,
    word: REUSE_FAMILY_WORDS.linked,
    tip: REUSE_FAMILY_WORDS.linkedTip,
  },
  copy: {
    Glyph: Copy,
    word: REUSE_FAMILY_WORDS.copy,
    tip: REUSE_FAMILY_WORDS.copyTip,
  },
};

/** Props for {@link ReuseMark}. */
export interface ReuseMarkProps {
  /** Linked (a component, a header & footer, a template) or a copy. */
  readonly family: ReuseFamily;
  /** "Copies" in place of "Copy", over a group of them. */
  readonly plural?: boolean;
  /** The icon alone, its word kept for a screen reader. */
  readonly iconOnly?: boolean;
  /** For a row that is described by its mark. */
  readonly id?: string;
}

/**
 * The mark that says which family a reusable thing is in: an icon and a
 * word, "Linked" or "Copy", with the family's one-line tip.
 *
 * The one mark for every place an author meets a reusable thing (the Add
 * and Components panels, the block menus, the Pages panel, the overview and
 * the admin lists), so the two families read the same everywhere. The icon
 * is decorative: the word beside it says the family.
 */
export function ReuseMark({
  family,
  plural = false,
  iconOnly = false,
  id,
}: ReuseMarkProps): React.JSX.Element {
  const { Glyph, tip } = FAMILIES[family];
  const word =
    plural && family === "copy"
      ? REUSE_FAMILY_WORDS.copies
      : FAMILIES[family].word;
  return (
    <span
      className="nx-reuse-mark"
      data-family={family}
      data-icon-only={iconOnly ? "" : undefined}
      title={tip}
      id={id}
    >
      <Glyph size={11} aria-hidden="true" />
      {iconOnly ? <span className="nx-sr-only">{word}</span> : word}
    </span>
  );
}
