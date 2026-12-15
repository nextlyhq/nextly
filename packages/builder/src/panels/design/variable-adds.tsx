/**
 * How a variable is added from the Design panel: the add rows each list ends
 * with ("+ Add spacing"…), each opening the form of the one kind it adds or,
 * for the other values, a short menu of kinds first, and an empty group's
 * line; and the one Add color form every "Add color" opens
 * (`colour-add.tsx`), which makes a colour as one change, in the group whose
 * add opened it. Kept beside the variables view, which draws them.
 *
 * @module variable-adds
 */
import {
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { Input } from "@nextlyhq/ui";
import * as React from "react";

import { DESIGN_ADD_WORDS as WORDS } from "../../glossary/editor-words";

import { AddForm, AddPopover, type AddFormHost } from "./add-popover";
import { AddsContext, type AddedVariable } from "./adds-host";
import { ColourContrastBadge } from "./colour-contrast-badge";
import { contrastPartnersOf } from "./colour-contrast-table";
import { inColourGroup, inUngroupedColours } from "./colour-groups";
import {
  addVariable,
  variableLabelIssue,
  type NewVariable,
  type VariableGroup,
} from "./tokens-studio";
import { namedVariable } from "./variable-add-draft";
import { VariableAddForm } from "./variable-add-form";
import { ColourValue, valueWritten } from "./variable-editor";

/** One add row: its words, and the kinds it adds (a menu for several). */
export interface AddRowSpec {
  readonly label: string;
  readonly options: readonly [NewVariable, string][];
}

/** What each group's list ends with, and what an empty group says. */
export const ADDS: Readonly<
  Record<VariableGroup, { rows: readonly AddRowSpec[]; empty: string }>
> = {
  colours: {
    rows: [{ label: "Add color", options: [["colour", "Color"]] }],
    empty: "No colors yet.",
  },
  type: {
    rows: [{ label: "Add type size", options: [["type size", "Type size"]] }],
    empty: "No type sizes yet.",
  },
  spacing: {
    rows: [{ label: "Add spacing", options: [["spacing", "Spacing"]] }],
    empty: "No spacing yet.",
  },
  radius: {
    rows: [{ label: "Add radius", options: [["radius", "Radius"]] }],
    empty: "No radii yet.",
  },
  shadows: {
    rows: [{ label: "Add shadow", options: [["shadow", "Shadow"]] }],
    empty: "No shadows yet.",
  },
  // The site's one content width, built in: nothing to add beside it.
  content: { rows: [], empty: "" },
  fonts: {
    rows: [
      { label: "Add font", options: [["fontFamily", "Font"]] },
      { label: "Add font weight", options: [["fontWeight", "Font weight"]] },
    ],
    empty: "No font or weight variables yet.",
  },
  other: {
    rows: [
      {
        label: "Add value",
        options: [
          ["dimension", "Size"],
          ["number", "Number"],
          ["duration", "Duration"],
          ["custom", "Custom value"],
        ],
      },
    ],
    empty: "",
  },
};

/** An empty group's one line, above its add rows. */
export function EmptyGroup({ text }: { text: string }): React.JSX.Element {
  return <p className="nx-vars__empty">{text}</p>;
}

/**
 * A group's add rows, at the end of its list: each a button for one kind, or
 * a short menu of kinds, and the form it opens (`add-popover.tsx`). Given
 * `into`, each row is named for it too: the list's own heading where a group
 * holds a second list ("Add spacing to Spacing steps"), so rows reading the
 * same are told apart by assistive technology. A named group of colours ends
 * with the Add color form's own button instead (`colour-add.tsx`). Nothing
 * outside a view that adds.
 */
export function AddRows({
  group,
  into,
  addTo,
  fold = group,
  onOpen,
  onSettled,
}: {
  group: VariableGroup;
  /** The heading of the list the rows end, where the group holds two. */
  into?: string | undefined;
  /** The display group a new value is filed in, as the Spacing steps are. */
  addTo?: string | undefined;
  /** What the list keeps its fold under, opened for a new row. */
  fold?: string;
  /** A row's form opened. */
  onOpen?: (() => void) | undefined;
  /** A row's form closed, and focus is where it is going. */
  onSettled?: (() => void) | undefined;
}): React.JSX.Element | null {
  const adds = React.useContext(AddsContext);
  if (adds === undefined) return null;
  return (
    <div className="nx-vars__add-rows">
      {ADDS[group].rows.map(spec => (
        <AddPopover
          key={spec.label}
          words={spec.label}
          // The words drawn stay first in the name.
          named={into === undefined ? undefined : `${spec.label} to ${into}`}
          kinds={spec.options}
          formName={what => WORDS.forms[what].title}
          onOpen={onOpen}
          onSettled={onSettled}
        >
          {(what, host) => (
            <VariableAddForm
              what={what}
              into={addTo}
              fold={fold}
              adds={adds}
              host={host}
            />
          )}
        </AddPopover>
      ))}
    </div>
  );
}

/**
 * A colour as the add editor holds it before it is added: one value, the
 * light one. A dark value of its own is set afterwards in its own editor.
 */
interface ColourDraft {
  readonly name: string;
  readonly light: string;
  /** The named group of colours it joins; none where no group is known. */
  readonly group?: string | undefined;
}

/** Why a colour can't be added, and the field it is about. */
interface ColourIssue {
  readonly issue: string;
  readonly field: "name" | "light";
}

/**
 * The site's colours with the draft added, named, valued and filed in its
 * group, as one change, so one undo takes it back; or why it can't be, in
 * words, with the field it is about. Left unnamed it is named by its colour
 * ("Color #1D2B6B"); with no group, none is written.
 */
function addedColour(
  tokens: SiteTokenSet | undefined,
  draft: ColourDraft
): AddedVariable | ColourIssue {
  const made = addVariable(tokens, "colour");
  const { at } = made;
  if (draft.name.trim() !== "") {
    const issue = variableLabelIssue(made.tokens, at, draft.name);
    if (issue !== undefined) return { issue, field: "name" };
  }
  // As a row's own edit writes it: what the site's stylesheet would refuse
  // (an empty or unsafe value) is refused here, not at the save.
  const written = valueWritten(made.tokens, at, "light", draft.light);
  if ("issue" in written) return { issue: written.issue, field: "light" };
  // Named once it holds its colour, which an unnamed one is named by.
  const named = namedVariable(written.tokens, at, "colour", draft.name);
  if ("issue" in named) return { issue: named.issue, field: "name" };
  // With no group, listed last among the colours no group names, not in the
  // group of the colour before it.
  const added = named.tokens.tokens[at];
  const placed =
    draft.group === undefined && added !== undefined
      ? inUngroupedColours(named.tokens, tokenIdentity(added))
      : inColourGroup(named.tokens, at, draft.group);
  return { tokens: placed, at };
}

/**
 * The colour a new one starts as, before the author picks another: the
 * value a colour added from a group's own row gets, so both agree.
 */
function startColour(tokens: SiteTokenSet): string {
  const made = addVariable(tokens, "colour");
  return made.tokens.tokens[made.at]?.values.light ?? "";
}

/**
 * The Add color form: its title, its Name, its Color with its
 * contrast as one badge inside the field, then Cancel and "Add color". No
 * group is chosen here: the colour is filed in the group handed in, the one
 * whose own add opened the form. Nor a dark value: the colour's own editor
 * sets one once it is added. Nothing is written until "Add color". Why a
 * value can't be used is said under the field it is about, and goes once
 * that field changes.
 */
export function ColourAddEditor({
  tokens,
  current,
  suppliedOf,
  group,
  host,
  onAdd,
}: {
  tokens: SiteTokenSet;
  /**
   * The site's colours as they are now, which the new one is added to: the
   * latest, not the set this editor was drawn with.
   */
  current: () => SiteTokenSet;
  suppliedOf: (identity: string) => SiteToken | undefined;
  /**
   * The named group the colour is filed in: the group whose own add opened
   * the form; none from the tab's pinned add, which knows no group.
   */
  group: string | undefined;
  host: AddFormHost;
  /** Hands over the site's colours with the new one added. */
  onAdd: (made: AddedVariable, another: boolean) => void;
}): React.JSX.Element {
  const id = React.useId();
  const [name, setName] = React.useState("");
  const [light, setLight] = React.useState(() => startColour(tokens));
  const [refused, setRefused] = React.useState<ColourIssue | undefined>();
  // What the colour field shows but hasn't committed yet: a colour picked
  // in its open picker, or typed and not yet left. The contrast and
  // "Add color" use what is shown, not the value from
  // before; nothing is written until "Add color".
  const [shownLight, setShownLight] = React.useState<string | null>(null);
  const lightNow = shownLight ?? light;
  // Its box was emptied and left so: it commits nothing, but shows no colour,
  // so none is added.
  const [emptied, setEmptied] = React.useState(false);
  // A field's reason goes once that field changes, and only then.
  const clear = (field: ColourIssue["field"]): void =>
    setRefused(was => (was?.field === field ? undefined : was));
  const issueId = `${id}-issue`;
  // The reason's id, on the field it is about.
  const reasonFor = (field: ColourIssue["field"]): string | undefined =>
    refused?.field === field ? issueId : undefined;
  const add = (another: boolean): void => {
    const made = addedColour(current(), {
      name,
      light: emptied ? "" : lightNow,
      group,
    });
    if ("issue" in made) {
      setRefused(made);
      return;
    }
    onAdd(made, another);
  };
  const words = WORDS.forms.colour;
  return (
    <AddForm
      title={words.title}
      add={words.add}
      host={host}
      issue={{ id: issueId, text: refused?.issue }}
      onAdd={add}
    >
      <div className="nx-vars-editor__field">
        <label className="nx-vars-editor__label" htmlFor={`${id}-name`}>
          {WORDS.name}
        </label>
        <Input
          id={`${id}-name`}
          autoComplete="off"
          placeholder={WORDS.example(words.example)}
          value={name}
          aria-invalid={reasonFor("name") === undefined ? undefined : true}
          aria-describedby={reasonFor("name")}
          onChange={event => {
            setName(event.currentTarget.value);
            clear("name");
          }}
        />
      </div>
      {/* The colour with its contrast as one badge inside its box, at its
          right end: the ratios are in the badge's tooltip, where a table
          here crowded the narrow form. Its label is plain, with no mode
          icon: the form sets one value, and the badge judges it in light
          mode alone. */}
      <ColourValue
        label="Color"
        pickName="Pick the color"
        value={light}
        readOnly={false}
        refusedBy={reasonFor("light")}
        onPreview={text => {
          setShownLight(text);
          if (text !== null) setEmptied(text.trim() === "");
        }}
        onCommit={value => {
          setLight(value);
          setEmptied(false);
          clear("light");
        }}
        mode={null}
        end={
          <ColourContrastBadge
            colour={{ light: lightNow }}
            partners={contrastPartnersOf(undefined, tokens, suppliedOf)}
          />
        }
      />
    </AddForm>
  );
}
