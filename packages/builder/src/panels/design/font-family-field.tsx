/**
 * The inspector's Font control: choose from what the site can draw.
 *
 * Choose-only, with no box to type a family into. A typed name is a guess the
 * page may not be able to keep: a family the site has no file for renders in
 * whatever the reader's device has, and nothing says so. The list offers three
 * kinds of choice, each of which the published page can draw:
 *
 * - the site's font variables, stored as a reference so a change to the
 *   variable reaches every block using it;
 * - the families the site has files for, stored as the family followed by the
 *   generic family of its category, so a reader still gets a sensible face
 *   while the file loads;
 * - the system families, which every browser resolves.
 *
 * Every choice is drawn in itself. A value stored before, or written by the
 * API, that is none of these is shown as it is and can be cleared.
 *
 * A font variable chosen shows in green, as every value from a variable does,
 * with what it is in its tooltip and "Unlink" beside it, which keeps its
 * family as a plain one.
 *
 * @module font-family-field
 */
import {
  GENERIC_FONT_FAMILIES,
  isTokenRef,
  readFamilyList,
  resolveSiteTokens,
  tokenDisplayLabel,
  tokenIdentity,
  type FontFaceDef,
  type SiteTokenSet,
  type StyleValue,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import { Popover, PopoverTrigger } from "@nextlyhq/ui";
import { ChevronDown } from "lucide-react";
import * as React from "react";

import { useCanvasTokenMode } from "../../canvas/prefers-dark";
import {
  FONT_PICK_WORDS,
  FONT_ROLE_WORDS,
  fontRoleNamed,
} from "../../glossary/editor-words";
import { InheritedValue } from "../../inspector/style-inspector/inherited-value";
import { ValueWithSource } from "../../inspector/style-inspector/source-tag";
import { BuilderPopoverContent } from "../../popups/builder-popover";
import { variableFor, type SiteVariable } from "../../styles/style-colour";

import { FontChoiceList } from "./font-choice-menu";
import { familyStack, siteFamilies } from "./font-library";
import { usePanelFont } from "./panel-fonts";
import { fontRoleOfVariable } from "./site-font-roles-model";
import {
  focusAfterUnlink,
  UnlinkButton,
  VariableTipped,
  variableTip,
} from "./variable-choice";

// The site's fonts, kept beside the previews' loading that reads them too.
export { FontChoicesContext, type FontChoices } from "./font-choices";

export interface FontFamilyFieldProps {
  /** The control's id, so its label can point at it. */
  id?: string;
  /** The id of the element naming the property. */
  labelledBy?: string;
  /** What the block stores now. */
  stored: StyleValue | undefined;
  /** The site's variables, whose font variables are offered first. */
  tokens: SiteTokenSet | undefined;
  /**
   * The faces the page loads, or `undefined` while the site's style is being
   * read. Families with files are offered from them.
   */
  faces: readonly FontFaceDef[] | undefined;
  /** The faces the site's code supplies, which the editor cannot remove. */
  fromCode: readonly FontFaceDef[];
  /** Store a choice, or `null` to clear the property. */
  onCommit: (value: StyleValue | null) => void;
  /**
   * Draws the family the keyboard or the pointer is on in the open list,
   * before anything is stored; `null` once the list closes, said before a
   * pick's commit. Absent, nothing is drawn until a family is picked.
   */
  onPreview?: (value: StyleValue | null) => void;
  /** Open Design's fonts, where fonts are added. Absent, no link shows. */
  onManageFonts?: () => void;
}

/** Whether a stored value is one this control can show: none, a stack, a reference. */
export function fontFamilyShowable(stored: StyleValue | undefined): boolean {
  return (
    stored === undefined || typeof stored === "string" || isTokenRef(stored)
  );
}

/** One entry in the list. */
interface FontChoice {
  readonly key: string;
  readonly group: ChoiceGroup;
  readonly label: string;
  /** The stack the entry is drawn in, when one can be drawn. */
  readonly drawn: string | undefined;
  /** What picking it stores. */
  readonly value: StyleValue;
}

type ChoiceGroup = "variables" | "site" | "system";

/**
 * The sections, as every font picker in Design lists them: the site's own
 * fonts first (its Body and Headings fonts, named with the font each is,
 * and any other font it keeps by name), then the families it has files
 * for, then the system's.
 */
const GROUPS: ReadonlyArray<{ group: ChoiceGroup; heading: string }> = [
  { group: "variables", heading: FONT_ROLE_WORDS.ownFont },
  { group: "site", heading: FONT_PICK_WORDS.onThisSite },
  { group: "system", heading: FONT_PICK_WORDS.system },
];

/** The generic families in an author's words, the common ones first. */
const GENERIC_LABELS: Readonly<Record<string, string>> = {
  "system-ui": "System UI",
  "sans-serif": "Sans serif",
  serif: "Serif",
  monospace: "Monospace",
  cursive: "Cursive",
  fantasy: "Fantasy",
  "ui-sans-serif": "System sans serif",
  "ui-serif": "System serif",
  "ui-monospace": "System monospace",
  "ui-rounded": "System rounded",
  math: "Math",
  emoji: "Emoji",
  fangsong: "Fangsong",
};

/**
 * The families every browser resolves: exactly the generic keywords the
 * engine accepts, so no value it stores reads as unknown here. One without
 * words of its own is shown as written.
 */
const SYSTEM: ReadonlyArray<{ label: string; value: string }> = [
  ...Object.keys(GENERIC_LABELS).filter(value =>
    GENERIC_FONT_FAMILIES.includes(value)
  ),
  ...GENERIC_FONT_FAMILIES.filter(value => !(value in GENERIC_LABELS)),
].map(value => ({ label: GENERIC_LABELS[value] ?? value, value }));

/** A stack that draws, or nothing for one that only resolves on the page. */
function drawable(stack: string): string | undefined {
  return /var\s*\(/i.test(stack) ? undefined : stack;
}

/**
 * The font a stack draws, in an author's words: its first family, as the
 * site's fonts spell it, or a generic family's name ("Serif"). Nothing for
 * a stack that only resolves on the page.
 */
function fontWords(stack: string): string | undefined {
  const reading = readFamilyList(stack);
  if (reading.kind !== "families") return undefined;
  const first = reading.parts[0];
  if (first === undefined) return undefined;
  return first.kind === "generic"
    ? (GENERIC_LABELS[first.part.name] ?? first.part.name)
    : first.part.name;
}

/**
 * A font variable's name in the list: the Body and Headings fonts with the
 * font each is ("Body font (Inter)"), any other by its own name.
 */
function variableWords(identity: string, label: string, value: string): string {
  const role = fontRoleOfVariable(identity);
  return role === undefined ? label : fontRoleNamed(role, fontWords(value));
}

/** Every entry the control offers, in the order it lists them. */
function choicesFor(
  tokens: SiteTokenSet | undefined,
  faces: readonly FontFaceDef[] | undefined,
  fromCode: readonly FontFaceDef[],
  /** The mode the canvas draws in, whose value a variable is shown by. */
  mode: TokenMode
): FontChoice[] {
  const variables: FontChoice[] =
    tokens === undefined
      ? []
      : resolveSiteTokens(tokens)
          .tokens.filter(token => token.kind === "fontFamily")
          .map(token => {
            const identity = tokenIdentity(token);
            // What the canvas draws: a variable's dark value in dark mode.
            const value =
              mode === "dark"
                ? (token.values.dark ?? token.values.light)
                : token.values.light;
            return {
              key: `variable:${identity}`,
              group: "variables",
              label: variableWords(identity, tokenDisplayLabel(token), value),
              drawn: drawable(value),
              value: { $token: identity },
            };
          });
  const site: FontChoice[] = siteFamilies(faces ?? [], fromCode).map(family => {
    const stack = familyStack(family.family, family.category);
    return {
      key: `site:${family.key}`,
      group: "site",
      label: family.family,
      drawn: stack,
      value: stack,
    };
  });
  const system: FontChoice[] = SYSTEM.map(entry => ({
    key: `system:${entry.value}`,
    group: "system",
    label: entry.label,
    drawn: entry.value,
    value: entry.value,
  }));
  return [...variables, ...site, ...system];
}

/** A stack written the way two equal stacks compare: no spacing, no case. */
function normalised(stack: string): string {
  return stack
    .replace(/\s*,\s*/g, ",")
    .trim()
    .toLowerCase();
}

/**
 * The entry a stored value is, or nothing when it is none of them.
 *
 * A family stored without its generic, or with another one, is still that
 * family: the first name in a stack is the author's choice.
 */
/**
 * The font variable (by its identity) the family reaching the field comes
 * through, where one does: the field shows that variable's value, and names
 * it by the variable. Lent by the field's row.
 */
export const InheritedFontVariable: React.Context<
  { readonly identity: string } | undefined
> = React.createContext<{ readonly identity: string } | undefined>(undefined);

/**
 * The family reaching this block from another tier, shown greyed while none
 * is chosen here: named as the list names it where the site offers it, and
 * as written where it does not.
 */
function useInheritedFamily(
  choices: readonly FontChoice[]
): string | undefined {
  const inherited = React.useContext(InheritedValue);
  const variable = React.useContext(InheritedFontVariable);
  if (inherited === undefined) return undefined;
  // A font variable reaching the field by name, as the list names it ("Body
  // font (Inter)"): its value alone can't say which, where two hold the same.
  const named =
    variable === undefined
      ? undefined
      : choices.find(choice => choice.key === `variable:${variable.identity}`);
  return (named ?? currentChoice(inherited, choices))?.label ?? inherited;
}

function currentChoice(
  stored: StyleValue | undefined,
  choices: readonly FontChoice[]
): FontChoice | undefined {
  if (stored === undefined) return undefined;
  if (isTokenRef(stored)) {
    return choices.find(
      choice =>
        isTokenRef(choice.value) && choice.value.$token === stored.$token
    );
  }
  if (typeof stored !== "string") return undefined;
  const exact = choices.find(
    choice =>
      typeof choice.value === "string" &&
      normalised(choice.value) === normalised(stored)
  );
  if (exact !== undefined) return exact;
  const reading = readFamilyList(stored);
  if (reading.kind !== "families") return undefined;
  const first = reading.parts[0]?.part.name.toLowerCase();
  return choices.find(
    choice => choice.group === "site" && choice.key === `site:${first ?? ""}`
  );
}

/** The stored value in words, for one the list does not hold. */
function storedText(stored: StyleValue): string {
  if (isTokenRef(stored)) return stored.$token;
  return typeof stored === "string" ? stored : JSON.stringify(stored);
}

export function FontFamilyField({
  id,
  labelledBy,
  stored,
  tokens,
  faces,
  fromCode,
  onCommit,
  onPreview,
  onManageFonts,
}: FontFamilyFieldProps): React.JSX.Element {
  const mode = useCanvasTokenMode();
  const choices = React.useMemo(
    () => choicesFor(tokens, faces, fromCode, mode),
    [tokens, faces, fromCode, mode]
  );
  const current = currentChoice(stored, choices);
  const unknown = stored !== undefined && current === undefined;
  const { open, setOpen, close, activeProps, manage } = useFontList(
    onPreview,
    onManageFonts
  );
  // The trigger, which stays when Unlink makes the family plain: focus
  // returns to it from the Unlink that goes.
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const inheritedFamily = useInheritedFamily(choices);
  const shownValue = shownFamily(unknown, stored, current, inheritedFamily);
  const held = useHeldFont(stored, tokens);
  // Every face the site has, for the names drawn in their own fonts.
  const known = React.useMemo(
    () => [...(faces ?? []), ...fromCode],
    [faces, fromCode]
  );

  return (
    <div
      className="nx-font-pick"
      data-unknown={unknown ? "" : undefined}
      data-bound={held === undefined ? undefined : ""}
    >
      <Popover open={open} onOpenChange={setOpen} modal={false}>
        {/* What a held font variable is, in the trigger's tooltip. */}
        <VariableTipped
          tip={
            held === undefined
              ? undefined
              : variableTip(held, shownValue, tokens)
          }
        >
          <PopoverTrigger asChild>
            <FontTrigger
              ref={triggerRef}
              id={id}
              labelledBy={labelledBy}
              open={open}
              shownValue={shownValue}
              placeholder={current === undefined && !unknown}
              drawn={current?.drawn}
              faces={known}
            />
          </PopoverTrigger>
        </VariableTipped>
        {/* Aligned to the control's right edge: the list may be wider than
            the control, and the inspector sits at the window's right edge. */}
        <BuilderPopoverContent
          align="end"
          sideOffset={4}
          className="nx-font-pick__popover"
          onOpenAutoFocus={event => event.preventDefault()}
        >
          <FontList
            choices={choices}
            current={current}
            faces={known}
            onPick={choice => {
              close();
              onCommit(choice.value);
            }}
            {...activeProps}
            onManageFonts={manage}
          />
        </BuilderPopoverContent>
      </Popover>
      {held === undefined ? null : (
        <UnlinkButton
          label="Font"
          // The family the variable gives in the mode the canvas shows, kept
          // as a plain one in one commit.
          onUnlink={() => {
            onCommit(held.value);
            focusAfterUnlink(() => triggerRef.current);
          }}
        />
      )}
    </div>
  );
}

/**
 * Whether the list is open, and the preview of what it is on: the family the
 * author moves to is drawn, and the list closing, by a pick or not, ends the
 * drawing, before a pick's commit.
 */
function useFontList(
  onPreview: ((value: StyleValue | null) => void) | undefined,
  onManageFonts: (() => void) | undefined
): {
  open: boolean;
  setOpen: (open: boolean) => void;
  close: () => void;
  activeProps: { onActive?: (choice: FontChoice) => void };
  /** "Manage fonts…", which closes the list first; absent without a way. */
  manage: (() => void) | undefined;
} {
  const [open, show] = React.useState(false);
  const setOpen = (next: boolean): void => {
    show(next);
    // Closed without a pick: what is stored is drawn again.
    if (!next) onPreview?.(null);
  };
  const close = (): void => setOpen(false);
  return {
    open,
    setOpen,
    close,
    activeProps:
      onPreview === undefined
        ? {}
        : { onActive: choice => onPreview(choice.value) },
    manage:
      onManageFonts === undefined
        ? undefined
        : () => {
            close();
            onManageFonts();
          },
  };
}

/**
 * What the trigger says: the choice in force, a stored value the list does
 * not hold as it is, or the family reaching the field from elsewhere.
 */
function shownFamily(
  unknown: boolean,
  stored: StyleValue | undefined,
  current: FontChoice | undefined,
  inheritedFamily: string | undefined
): string {
  if (unknown && stored !== undefined) {
    return `${storedText(stored)} · not on this site`;
  }
  return current?.label ?? inheritedFamily ?? "Default";
}

/** Ids that describe an element, joined, or `undefined` for none. */
function describedBy(
  ...ids: readonly (string | undefined)[]
): string | undefined {
  const joined = ids.filter(Boolean).join(" ");
  return joined === "" ? undefined : joined;
}

/**
 * What opens the list: the choice in force, drawn in itself, or the inherited
 * family greyed as a placeholder. Handed the popover's trigger props.
 */
function FontTrigger({
  id,
  labelledBy,
  open,
  shownValue,
  placeholder,
  drawn,
  faces,
  ...trigger
}: React.ComponentProps<"button"> & {
  labelledBy: string | undefined;
  open: boolean;
  shownValue: string;
  placeholder: boolean;
  drawn: string | undefined;
  faces: readonly FontFaceDef[];
}): React.JSX.Element {
  // The choice in force, drawn in its own font, as the list draws it.
  const family = usePanelFont(drawn, faces);
  return (
    <button
      {...trigger}
      type="button"
      id={id}
      className="nx-font-pick__trigger"
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-label={`Font, ${shownValue}`}
      // The label's words, and the tooltip's while it shows: the tooltip
      // hands its id in through the trigger props, and the label's alone
      // would replace it.
      aria-describedby={describedBy(trigger["aria-describedby"], labelledBy)}
    >
      {/* Where an inherited family comes from, after it in the box:
          "Inter from site ⌄". */}
      <ValueWithSource>
        <span
          className="nx-font-pick__value"
          data-placeholder={placeholder ? "" : undefined}
          style={family === undefined ? undefined : { fontFamily: family }}
        >
          {shownValue}
        </span>
      </ValueWithSource>
      <ChevronDown aria-hidden="true" size={14} />
    </button>
  );
}

/**
 * The font variable a field holds, as the canvas shows it, or `undefined` for
 * a family, none, or a variable the site no longer has.
 */
function useHeldFont(
  stored: StyleValue | undefined,
  tokens: SiteTokenSet | undefined
): SiteVariable | undefined {
  const mode = useCanvasTokenMode();
  return isTokenRef(stored)
    ? variableFor(stored.$token, tokens, mode)
    : undefined;
}

/**
 * The open list: a search, the three sections, each name drawn in its own
 * font, and the link to Design's fonts.
 */
function FontList({
  choices,
  current,
  faces,
  onPick,
  onActive,
  onManageFonts,
}: {
  choices: readonly FontChoice[];
  current: FontChoice | undefined;
  faces: readonly FontFaceDef[];
  onPick: (choice: FontChoice) => void;
  /** The author moved onto `choice`, by key or pointer. */
  onActive?: (choice: FontChoice) => void;
  onManageFonts: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <FontChoiceList
      choices={choices}
      currentKey={current?.key}
      onPick={onPick}
      {...(onActive === undefined ? {} : { onActive })}
      label="Fonts"
      groups={GROUPS}
      faces={faces}
      onManageFonts={onManageFonts}
    />
  );
}
