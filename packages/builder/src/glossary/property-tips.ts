/**
 * What each style setting does, in an author's words: the line a setting's
 * tooltip opens with, before the CSS it writes.
 *
 * Keyed by catalog property. The engine catalog's own `summary` notes stay
 * what they are, documentation of the CSS for plugin authors; none of them is
 * shown in the panel, and the glossary's test keeps each tip apart from its
 * note.
 *
 * @module glossary/property-tips
 */
import { GAP_WORDS } from "./words";

/** The plain tooltip of each style property, by catalog key. */
export const PROPERTY_TIPS: Readonly<Record<string, string>> = {
  // Spacing
  margin: "Space around the block, outside its edges.",
  padding: "Space inside the block's edges.",

  // Layout
  boxSizing: "Whether the width you set includes the padding and border.",
  display: "How the block arranges what's inside it.",
  flexDirection:
    "Whether the blocks inside run across in a row or down in a column.",
  flexWrap: "Whether the blocks inside move to a new line when a row is full.",
  justifyContent: "How the blocks inside spread along their row or column.",
  alignItems: "How the blocks inside line up across their row or column.",
  alignContent: "How the lines of blocks spread out once they wrap.",
  gap: GAP_WORDS.hint,
  rowGap: GAP_WORDS.hint,
  columnGap: GAP_WORDS.hint,
  gridTemplateColumns: "How wide each column of the grid is.",
  gridTemplateRows: "How tall each row of the grid is.",
  gridAutoFlow:
    "Whether new blocks fill the grid row by row or column by column.",
  justifyItems: "Where each block inside sits across its column.",

  // Size
  width: "How wide the block is.",
  height: "How tall the block is.",
  minWidth: "The narrowest this block may get.",
  minHeight: "The shortest this block may get.",
  maxWidth: "The widest this block may get.",
  maxHeight: "The tallest this block may get.",
  aspectRatio: "The block's shape, as its width to its height.",
  objectFit: "How the picture fills its space.",
  objectPosition: "Which part of the picture stays in view when it's cropped.",
  overflow: "What happens to content too big for the block.",
  flexGrow: "How much of the row's spare room this block takes.",
  flexShrink: "How much this block gives up when the row runs out of room.",
  flexBasis: "The block's size in the row before spare room is shared out.",
  alignSelf: "How this block lines up in its parent, whatever the parent says.",
  justifySelf:
    "Where this block sits across its grid column, whatever the parent says.",
  order:
    "Where this block comes among the blocks beside it. Lower comes first.",

  // Text
  fontFamily: "The font this text uses.",
  fontSize: "How big the text is.",
  fontWeight: "How bold the text is.",
  lineHeight: "The space between lines of text.",
  letterSpacing: "The space between letters.",
  wordSpacing: "Extra space between words.",
  textAlign: "Line text up left, center or right.",
  textTransform: "Show the text in capitals or lower case, whatever was typed.",
  fontStyle: "Upright or slanted (italic) text.",
  textDecoration: "A line under, over or through the text.",
  textShadow: "A shadow behind the text.",

  // A list's marks, an accordion's icon, a button's icon
  listStyleType: "The mark beside each item of the list.",
  disclosureIcon: "The icon beside each item's title.",
  disclosurePosition: "Whether the icon comes before or after each title.",
  iconSize: "How big the icon is.",
  iconGap: "The gap between the icon and the text.",

  // Color and background
  color: "The color of the text.",
  linkColor: "The color of links in this block.",
  linkColorHover:
    "The color of links in this block with the pointer over them.",
  backgroundColor: "The color behind the block's content.",
  background: "A picture behind the block's content, and how it's placed.",
  backgroundGradient: "A smooth blend between colors.",

  // Border and shadow
  border:
    "A line around the block's edges: how thick, its style and its color.",
  borderRadius: "How rounded the block's corners are.",
  outline:
    "A line just outside the border that takes no room, like a focus ring.",
  boxShadow: "A shadow around the block.",

  // Effects
  opacity: "How solid the block is, from 0 (clear) to 100 percent.",
  filter: "Effects such as blur or brightness.",
  mixBlendMode: "How the block's colors mix with what's behind it.",
  transform: "Move, scale or turn the block without moving what's around it.",
  cursor: "The pointer's shape over the block, such as a hand or a cross.",
  transition: "How smoothly a change animates.",
  appear: "An animation as the block comes into view or the page loads.",

  // Position
  position:
    "Take the block out of its usual place: nudge it, pin it, or make it stay while scrolling.",
  containerType:
    "Lets the blocks inside change with this block's width, not the screen's.",

  // A Menu's links, dropdowns, ☰ button and phone menu
  menuGap: "The gap between the links.",
  menuAlign: "Where the links sit in their row.",
  menuLinkColor: "The color of the links' words.",
  menuLinkBackground: "The color behind each link.",
  menuLinkHoverColor: "The color of a link's words with the pointer over it.",
  menuLinkHoverBackground: "The color behind a link with the pointer over it.",
  menuLinkFocusColor:
    "The color of a link's words when the keyboard reaches it.",
  menuLinkFocusBackground: "The color behind a link the keyboard reaches.",
  menuLinkPressedColor: "The color of a link's words while it's pressed.",
  menuLinkPressedBackground: "The color behind a link while it's pressed.",
  menuFocusRing: "The ring that shows which link or button the keyboard is on.",
  menuCurrentColor: "The color of the link to the page a visitor is on.",
  menuCurrentBackground:
    "The color behind the link to the page a visitor is on.",
  menuCurrentWeight: "How bold the link to the page a visitor is on looks.",
  menuAreaColor:
    "The color of the link to the section of the site a visitor is in, such as Blog while they read a post.",
  menuAreaBackground:
    "The color behind the link to the section of the site a visitor is in, such as Blog while they read a post.",
  menuAreaWeight:
    "How bold the link to the section of the site a visitor is in looks, such as Blog while they read a post.",
  menuDropdownBackground: "The color behind a dropdown.",
  menuDropdownCorners: "The rounding of a dropdown's corners.",
  menuDropdownShadow: "The shadow under a dropdown.",
  menuDropdownPadding: "Space inside a dropdown, around its links.",
  menuButtonColor: "The color of the ☰ button's icon and words.",
  menuButtonBackground: "The color behind the ☰ button.",
  menuButtonCorners: "The rounding of the ☰ button's corners.",
  menuButtonPadding: "Space inside the ☰ button.",
  menuPanelColor: "The color of the phone menu's words.",
  menuPanelBackground: "The color behind the phone menu.",
  menuPanelPadding: "Space inside the phone menu, around its links.",
};

/**
 * A style setting's plain tooltip. A property with none of its own, such as
 * one a newer engine adds before its words are written here, says its own
 * label: never the engine's note.
 */
export function propertyTip(property: string, label: string): string {
  return PROPERTY_TIPS[property] ?? label;
}
