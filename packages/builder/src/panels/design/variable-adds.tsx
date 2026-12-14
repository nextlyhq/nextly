/**
 * How a variable is added from the Design panel: the add rows each list ends
 * with ("+ Add spacing"…), each adding one kind or, for the other values,
 * offering a short menu of kinds, and an empty group's line; and the one
 * Add color form every "Add color" opens (`colour-add.tsx`), which makes a
 * colour as one change, in the group whose add opened it. Kept beside the
 * variables view, which draws them.
 *
 * @module variable-adds
 */
import {
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
} from "@nextlyhq/ui";
import { Plus } from "lucide-react";
import * as React from "react";

import { ColourContrastBadge } from "./colour-contrast-badge";
import { contrastPartnersOf } from "./colour-contrast-table";
import { inColourGroup, inUngroupedColours } from "./colour-groups";
import {
  addVariable,
  labelNewVariable,
  variableLabelIssue,
  type NewVariable,
  type VariableGroup,
} from "./tokens-studio";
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
 * What an add row reports: the kind to add, and the add row's own button,
 * where focus goes back to when the new row is not drawn once its editor
 * closes. The button rather than whatever has focus: chosen from a menu,
 * focus is on an item that goes with the menu.
 */
export type OnAdd = (what: NewVariable, from: HTMLElement | null) => void;

/**
 * A group's add rows, at the end of its list. Given `into`, each row is
 * named for it too: the list's own heading where a group holds a second
 * list ("Add spacing to Spacing steps"), so rows reading the same are told
 * apart by assistive technology. A named group of colours ends with the
 * Add color form's own button instead (`colour-add.tsx`).
 */
export function AddRows({
  group,
  onAdd,
  into,
}: {
  group: VariableGroup;
  onAdd: OnAdd;
  /** What the rows add to: a named group of colours, or a list's heading. */
  into?: string | undefined;
}): React.JSX.Element {
  return (
    <div className="nx-vars__add-rows">
      {ADDS[group].rows.map(spec => (
        <AddRow key={spec.label} spec={spec} onAdd={onAdd} into={into} />
      ))}
    </div>
  );
}

/** "+ Add spacing": a button for one kind, a menu for several. */
function AddRow({
  spec,
  onAdd,
  into,
}: {
  spec: AddRowSpec;
  onAdd: OnAdd;
  into: string | undefined;
}): React.JSX.Element {
  const trigger = React.useRef<HTMLButtonElement>(null);
  // The words drawn stay first in the name.
  const named = into === undefined ? undefined : `${spec.label} to ${into}`;
  const face = (
    <>
      <Plus aria-hidden="true" size={14} />
      {spec.label}
    </>
  );
  const [only] = spec.options;
  if (spec.options.length === 1 && only !== undefined) {
    return (
      <button
        type="button"
        className="nx-vars__add-row"
        aria-label={named}
        onClick={event => onAdd(only[0], event.currentTarget)}
      >
        {face}
      </button>
    );
  }
  return (
    // Not modal: a modal menu marks the panel around it aria-hidden while
    // its rows stay focusable (axe: aria-hidden-focus).
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          ref={trigger}
          type="button"
          className="nx-vars__add-row"
          aria-label={named}
        >
          {face}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="nx-vars__menu">
        {spec.options.map(([what, label]) => (
          <DropdownMenuItem
            key={what}
            onSelect={() => onAdd(what, trigger.current)}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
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

/** Why a draft can't be added, and the field it is about. */
interface DraftIssue {
  readonly issue: string;
  readonly field: "name" | "light";
}

/**
 * The site's colours with the draft added, named, valued and filed in its
 * group, as one change, so one undo takes it back; or why it can't be, in
 * words, with the field it is about. An empty name keeps the name a new
 * colour gets; with no group, none is written.
 */
function addedColour(
  tokens: SiteTokenSet | undefined,
  draft: ColourDraft
): { readonly tokens: SiteTokenSet; readonly at: number } | DraftIssue {
  const made = addVariable(tokens, "colour");
  const { at } = made;
  let next = made.tokens;
  if (draft.name.trim() !== "") {
    const issue = variableLabelIssue(next, at, draft.name);
    if (issue !== undefined) return { issue, field: "name" };
    next = labelNewVariable(next, at, draft.name);
  }
  // As a row's own edit writes it: what the site's stylesheet would refuse
  // (an empty or unsafe value) is refused here, not at the save.
  const written = valueWritten(next, at, "light", draft.light);
  if ("issue" in written) return { issue: written.issue, field: "light" };
  // With no group, listed last among the colours no group names, not in the
  // group of the colour before it.
  const added = written.tokens.tokens[at];
  const placed =
    draft.group === undefined && added !== undefined
      ? inUngroupedColours(written.tokens, tokenIdentity(added))
      : inColourGroup(written.tokens, at, draft.group);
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
  onAdd,
  onCancel,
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
  /** Hands over the site's colours with the new one added. */
  onAdd: (made: { readonly tokens: SiteTokenSet; readonly at: number }) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const id = React.useId();
  const [name, setName] = React.useState("");
  const [light, setLight] = React.useState(() => startColour(tokens));
  const [refused, setRefused] = React.useState<DraftIssue | undefined>();
  // What the colour field shows but hasn't committed yet: a colour picked
  // in its open picker, or typed and not yet left. The contrast and
  // "Add color" use what is shown, not the value from
  // before; nothing is written until "Add color".
  const [shownLight, setShownLight] = React.useState<string | null>(null);
  const lightNow = shownLight ?? light;
  // A field's reason goes once that field changes, and only then.
  const clear = (field: DraftIssue["field"]): void =>
    setRefused(was => (was?.field === field ? undefined : was));
  const issueId = `${id}-issue`;
  // The reason's id, on the field it is about.
  const reasonFor = (field: DraftIssue["field"]): string | undefined =>
    refused?.field === field ? issueId : undefined;
  const add = (): void => {
    const made = addedColour(current(), { name, light: lightNow, group });
    if ("issue" in made) {
      setRefused(made);
      return;
    }
    onAdd(made);
  };
  return (
    <div className="nx-vars-editor__body nx-colour-add" spellCheck={false}>
      <div className="nx-colour-add__title">New color</div>
      <div className="nx-vars-editor__field">
        <label className="nx-vars-editor__label" htmlFor={`${id}-name`}>
          Name
        </label>
        <Input
          id={`${id}-name`}
          autoComplete="off"
          placeholder="For example, Accent"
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
        }}
        onCommit={value => {
          setLight(value);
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
      {refused === undefined ? null : (
        <p className="nx-vars-editor__issue" id={issueId} role="status">
          {refused.issue}
        </p>
      )}
      <div className="nx-colour-add__actions">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" size="sm" onClick={add}>
          Add color
        </Button>
      </div>
    </div>
  );
}
