/**
 * The site's kit as the style guide lists it: every color by group, the
 * Default text rows, type sizes, text styles, spacing steps, spacing,
 * radius and shadows, block styles by block type and the shared styles,
 * each in the order Design lists it, read by the same functions Design's
 * own lists are drawn with, so the two can never list a different kit.
 *
 * Pure, so what the guide lists is testable without drawing it.
 *
 * @module style-guide/style-guide-kit
 */

import {
  resolveSiteTokens,
  tokenDisplayLabel,
  tokenIdentity,
  type NamedClass,
  type SiteTokenSet,
  type TokenMode,
} from "@nextlyhq/blocks-engine";

import {
  blockLookGroups,
  type BlockLookGroup,
} from "../panels/design/block-look-rows";
import { colourGroups } from "../panels/design/colour-groups";
import {
  siteTextRowViews,
  type SiteTextRowView,
} from "../panels/design/site-text-rows";
import {
  textStyleOptions,
  type TextStyleOption,
} from "../panels/design/text-style-choice";
import {
  isSpacingStep,
  variableGroups,
  type VariableEntry,
} from "../panels/design/tokens-studio";
import {
  sharedStyleRows,
  sharedStylesOnly,
  type SharedStyleRow,
} from "../styles/shared-style-library";

/** One color: its name and its light and dark values. */
export interface GuideColour {
  readonly identity: string;
  readonly name: string;
  readonly light: string;
  /** Its own dark value; absent where dark follows light. */
  readonly dark: string | undefined;
}

export interface GuideColourGroup {
  readonly name: string;
  readonly colours: readonly GuideColour[];
}

/** The kit, section by section, in Design's order. */
export interface GuideKit {
  readonly colours: readonly GuideColourGroup[];
  readonly siteText: readonly SiteTextRowView[];
  readonly typeSizes: readonly VariableEntry[];
  readonly textStyles: readonly TextStyleOption[];
  readonly spacingSteps: readonly VariableEntry[];
  readonly spacing: readonly VariableEntry[];
  readonly radius: readonly VariableEntry[];
  readonly shadows: readonly VariableEntry[];
  readonly blockStyles: readonly BlockLookGroup[];
  readonly sharedStyles: readonly SharedStyleRow[];
}

/** Nothing marked: the guide shows the kit, not where each part came from. */
const NONE_SUPPLIED: ReadonlySet<string> = new Set();

/**
 * The kit, from the site's variables as the canvas resolves them (the
 * engine's own under the site's) and its library of styles. `hidden` are the
 * built-in colors Design leaves out while "Show built-in colors" is off.
 */
export function guideKit(
  stored: SiteTokenSet | undefined,
  library: readonly NamedClass[] | undefined,
  mode: TokenMode,
  hidden: ReadonlySet<string> = NONE_SUPPLIED
): GuideKit {
  const set = resolveSiteTokens(stored);
  const byIdentity = new Map(set.tokens.map(t => [tokenIdentity(t), t]));
  const colours = colourGroups(set).flatMap(group => {
    const listed = group.identities.flatMap(identity => {
      const token = byIdentity.get(identity);
      if (token === undefined || hidden.has(identity)) return [];
      return [
        {
          identity,
          name: tokenDisplayLabel(token),
          light: token.values.light,
          dark: token.values.dark,
        },
      ];
    });
    // A group whose every color is hidden isn't listed, as in Design.
    return listed.length === 0 ? [] : [{ name: group.name, colours: listed }];
  });
  const groups = variableGroups(set, mode);
  const entries = (group: string) =>
    groups.find(each => each.group === group)?.entries ?? [];
  const spacing = entries("spacing");
  const classes = library ?? [];
  return {
    colours,
    siteText: siteTextRowViews(set, mode, classes),
    typeSizes: entries("type"),
    textStyles: textStyleOptions(classes, set, mode),
    spacingSteps: spacing.filter(e => isSpacingStep(set, e)),
    spacing: spacing.filter(e => !isSpacingStep(set, e)),
    radius: entries("radius"),
    shadows: entries("shadows"),
    blockStyles: blockLookGroups(classes, NONE_SUPPLIED),
    sharedStyles: sharedStyleRows(sharedStylesOnly(classes), NONE_SUPPLIED),
  };
}
