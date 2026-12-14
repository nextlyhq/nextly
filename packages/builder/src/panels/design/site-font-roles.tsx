"use client";

/**
 * The top of Design → Type: "Body font" and "Headings font", the fonts every
 * page's text and headings are set in, on the canvas and the live site.
 *
 * Each is a row naming its role with its font ("Body font (Inter)"), drawn
 * in it, that opens Design's font list (a search; "Your site's own font",
 * for Headings "Same as body", which writes nothing; the site's own fonts;
 * the system's; "Manage fonts…"), every name drawn in its font. A pick is one
 * new token set handed to the host, as a variable edit is, so it saves,
 * merges and undoes the same way (`site-font-roles-model`). What a row writes
 * is said on hover and, while "Show CSS names" is on, under the row.
 *
 * A "Fonts" section header heads them, lined up with the panel's other
 * section headers and folding as they do, with "Manage fonts…" at its end:
 * the way to the Fonts screen, where fonts and their weights are added.
 *
 * @module site-font-roles
 */
import type {
  FontFaceDef,
  SiteTextMap,
  SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { Popover, PopoverTrigger } from "@nextlyhq/ui";
import { ChevronDown } from "lucide-react";
import * as React from "react";

import {
  EDITOR_WORDS,
  FONT_PICK_WORDS,
  FONT_ROLE_WORDS,
  fontRoleNamed,
} from "../../glossary/editor-words";
import { CssHint, CssNamesLine } from "../../inspector/css-hint";
import { BuilderPopoverContent } from "../../popups/builder-popover";

import {
  SectionHeading,
  sectionFold,
  type GroupFolds,
} from "./design-group-toggle";
import { FontChoiceList } from "./font-choice-menu";
import { usePanelFont } from "./panel-fonts";
import {
  firstFamily,
  fontRoleSetting,
  fontRoleWrites,
  roleFamilies,
  withFontRole,
  type FontRole,
  type RoleFamily,
} from "./site-font-roles-model";

export interface SiteFontRolesProps {
  /**
   * The site's variables, or `undefined` while they are being read or when
   * they could not be. Without them the header and "Manage fonts…" still
   * show, so the Fonts screen stays in reach, and the two rows do not.
   */
  readonly tokens: SiteTokenSet | undefined;
  readonly onChange: (tokens: SiteTokenSet) => void;
  readonly readOnly: boolean;
  /** The Site text rows the site's code supplies. */
  readonly supplied?: SiteTextMap | undefined;
  /** The faces the page loads, or `undefined` while they are being read. */
  readonly faces: readonly FontFaceDef[] | undefined;
  /** The faces the site's code supplies. */
  readonly fromCode: readonly FontFaceDef[];
  /** Open the site's fonts, where fonts are added. Absent, no link shows. */
  readonly onManageFonts?: (() => void) | undefined;
  /** The panel's folds, under which the section folds. Absent: it doesn't. */
  readonly folds?: GroupFolds | undefined;
  /** Whether the panel's search is on, which opens the section. */
  readonly searching?: boolean | undefined;
}

/** What the section's fold is kept under in the author's folds. */
const FONT_ROLES_FOLD = "font-roles";

/** One entry of a role's list. */
interface RoleChoice {
  readonly key: string;
  readonly group: "start" | "site" | "system";
  readonly label: string;
  /** What picking it stores, or `undefined` for the entry writing nothing. */
  readonly stack: string | undefined;
  /** The stack its name is drawn in: what it stores. */
  readonly drawn: string | undefined;
}

/** The system's own fonts, each with the fallback of its kind. */
const SYSTEM_STACKS: ReadonlyArray<readonly [string, string]> = [
  ["System UI", "system-ui, sans-serif"],
  ["Sans serif", "sans-serif"],
  ["Serif", "serif"],
  ["Monospace", "monospace"],
  ["System serif", "ui-serif, serif"],
  ["System monospace", "ui-monospace, monospace"],
  ["System rounded", "ui-rounded, sans-serif"],
];

const GROUPS: ReadonlyArray<{ group: RoleChoice["group"]; heading: string }> = [
  { group: "start", heading: "" },
  { group: "site", heading: FONT_PICK_WORDS.onThisSite },
  { group: "system", heading: FONT_PICK_WORDS.system },
];

/** What a role says while it writes nothing. */
function unsetWords(role: FontRole): string {
  return role === "body" ? FONT_ROLE_WORDS.ownFont : FONT_ROLE_WORDS.sameAsBody;
}

/** Every entry a role's list offers, in the order it lists them. */
function choicesFor(
  role: FontRole,
  families: readonly RoleFamily[]
): RoleChoice[] {
  return [
    {
      key: "start",
      group: "start",
      label: unsetWords(role),
      stack: undefined,
      drawn: undefined,
    },
    ...families.map(
      (family): RoleChoice => ({
        key: `site:${family.family.toLowerCase()}`,
        group: "site",
        label: family.family,
        stack: family.stack,
        drawn: family.stack,
      })
    ),
    ...SYSTEM_STACKS.map(
      ([label, stack]): RoleChoice => ({
        key: `system:${stack}`,
        group: "system",
        label,
        stack,
        drawn: stack,
      })
    ),
  ];
}

/** A stack as two equal stacks compare: no spacing, no case. */
function normalised(stack: string): string {
  return stack
    .replace(/\s*,\s*/g, ",")
    .trim()
    .toLowerCase();
}

/**
 * The entry a stack is: the one storing it, else the one naming the same
 * first family, since the first family in a stack is the author's choice.
 */
function choiceOf(
  stack: string,
  choices: readonly RoleChoice[]
): RoleChoice | undefined {
  const exact = choices.find(
    choice =>
      choice.stack !== undefined &&
      normalised(choice.stack) === normalised(stack)
  );
  if (exact !== undefined) return exact;
  const first = firstFamily(stack);
  return choices.find(
    choice => choice.stack !== undefined && firstFamily(choice.stack) === first
  );
}

/** What a role's row shows: its entry, and its words. */
interface RoleShown {
  readonly current: RoleChoice | undefined;
  readonly words: string;
  /** The stack the row's specimen is drawn in, when one can be drawn. */
  readonly drawn: string | undefined;
}

/** A role as its row shows it. */
function shownOf(
  tokens: SiteTokenSet,
  role: FontRole,
  choices: readonly RoleChoice[]
): RoleShown {
  const setting = fontRoleSetting(tokens, role);
  if (setting.kind === "unset") {
    return { current: choices[0], words: unsetWords(role), drawn: undefined };
  }
  if (setting.kind === "mixed") {
    return { current: undefined, words: "Set per heading", drawn: undefined };
  }
  const current = choiceOf(setting.stack, choices);
  return {
    current,
    words: current?.label ?? `${setting.stack} · not on this site`,
    drawn: /var\s*\(/i.test(setting.stack) ? undefined : setting.stack,
  };
}

/** The Fonts header, with "Manage fonts…" at its end, over the two rows. */
export function SiteFontRoles({
  tokens,
  onChange,
  readOnly,
  supplied,
  faces,
  fromCode,
  onManageFonts,
  folds,
  searching = false,
}: SiteFontRolesProps): React.JSX.Element {
  const headingId = React.useId();
  const families = React.useMemo(
    () => roleFamilies(faces ?? [], fromCode),
    [faces, fromCode]
  );
  // Every face the site has, for the names drawn in their own fonts.
  const known = React.useMemo(
    () => [...(faces ?? []), ...fromCode],
    [faces, fromCode]
  );
  const fold = sectionFold(folds, FONT_ROLES_FOLD, searching);
  return (
    <section
      className="nx-vars__group nx-font-roles"
      aria-labelledby={headingId}
      // Which group this is, for the panel finding the tab's first group.
      data-group={FONT_ROLES_FOLD}
      data-folded={fold?.folded === true ? "" : undefined}
    >
      {/* The panel's own section header, so it lines up with the others;
          "Manage fonts…" stands in the summary's place while folded. */}
      <div className="nx-vars__group-head">
        <SectionHeading
          id={headingId}
          heading={EDITOR_WORDS.fonts}
          count={2}
          fold={fold}
        />
        {/* Shown read-only too: the Fonts screen is where a site's fonts are
            seen, as the link under the rows showed them before. The mark is
            where focus returns when that screen closes. */}
        {onManageFonts === undefined ? null : (
          <button
            type="button"
            className="nx-vars__link nx-font-roles__manage"
            onClick={onManageFonts}
            data-fonts-manage=""
          >
            {FONT_PICK_WORDS.manage}
          </button>
        )}
      </div>
      {/* The rows need the site's variables; until they are read, or when
          they cannot be, the header above is all that shows. */}
      {tokens === undefined || fold?.folded === true
        ? null
        : (["body", "heading"] as const).map(role => (
            <FontRoleRow
              key={role}
              role={role}
              tokens={tokens}
              choices={choicesFor(role, families)}
              faces={known}
              readOnly={readOnly}
              onPick={stack =>
                onChange(withFontRole(tokens, role, stack, supplied))
              }
              onManageFonts={onManageFonts}
            />
          ))}
    </section>
  );
}

/** One role's row and its list. */
function FontRoleRow({
  role,
  tokens,
  choices,
  faces,
  readOnly,
  onPick,
  onManageFonts,
}: {
  role: FontRole;
  tokens: SiteTokenSet;
  choices: readonly RoleChoice[];
  faces: readonly FontFaceDef[];
  readOnly: boolean;
  onPick: (stack: string | undefined) => void;
  onManageFonts: (() => void) | undefined;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const namesId = React.useId();
  const label = FONT_ROLE_WORDS[role];
  const shown = shownOf(tokens, role, choices);
  // The role named with its font, as every font picker names it.
  const named = fontRoleNamed(role, shown.words);
  // The specimen in the font itself, through its preview-only name.
  const family = usePanelFont(shown.drawn, faces);
  const face = (
    <>
      <span
        className="nx-font-roles__specimen"
        aria-hidden="true"
        style={family === undefined ? undefined : { fontFamily: family }}
      >
        Aa
      </span>
      <span className="nx-font-roles__text" aria-hidden="true">
        <span className="nx-font-roles__name">{label}</span>
        <span className="nx-font-roles__value" title={shown.words}>
          {shown.words}
        </span>
      </span>
      {/* The row's name, in one element: the role with the font it shows,
          "Body font (Inter)". Text rather than an aria-label, which would
          have to hold every drawn word, the "Aa" included. */}
      <span className="nx-sr-only">{named}</span>
    </>
  );
  if (readOnly) {
    return (
      <div className="nx-font-roles__row" data-font-role={role}>
        {face}
      </div>
    );
  }
  return (
    <div className="nx-font-roles__item">
      <Popover open={open} onOpenChange={setOpen} modal={false}>
        <CssHint writes={fontRoleWrites(tokens, role)}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="nx-font-roles__row"
              data-font-role={role}
              aria-haspopup="listbox"
              aria-expanded={open}
            >
              {face}
              <ChevronDown aria-hidden="true" size={14} />
            </button>
          </PopoverTrigger>
        </CssHint>
        <CssNamesLine id={namesId} names={["font-family"]} />
        <BuilderPopoverContent
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="nx-font-pick__popover nx-font-roles__popover"
          onOpenAutoFocus={event => event.preventDefault()}
        >
          <FontChoiceList
            choices={choices}
            currentKey={shown.current?.key}
            onPick={choice => {
              setOpen(false);
              onPick(choice.stack);
            }}
            label={named}
            groups={GROUPS}
            faces={faces}
            onManageFonts={
              onManageFonts === undefined
                ? undefined
                : () => {
                    setOpen(false);
                    onManageFonts();
                  }
            }
          />
        </BuilderPopoverContent>
      </Popover>
    </div>
  );
}
