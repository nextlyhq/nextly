/**
 * "+ Add color" and the one form it opens beside the panel, wherever it is
 * pressed: the Colours tab's pinned one at its foot, and each named group's
 * own at the end of its list, which files the colour in that group. It is
 * the panel's one add form (`add-popover.tsx`) over a colour's fields, so
 * nothing is written until the form's own "Add color".
 *
 * Once a colour is added, its group is opened for it. Where the panel then
 * opens the new colour's own editor (the pinned add, which knows no group,
 * shows it selected so its ⋯ and Move to group… are beside it), that editor
 * keeps the focus; otherwise focus goes to its row, or, where a search or a
 * filter hides the row, stays on the button pressed.
 *
 * @module colour-add
 */
import { tokenIdentity } from "@nextlyhq/blocks-engine";
import * as React from "react";

import { DESIGN_ADD_WORDS as WORDS } from "../../glossary/editor-words";

import { AddPopover, rowOf } from "./add-popover";
import { AddsContext, type ColourAddHost } from "./adds-host";
import { colourGroups } from "./colour-groups";
import { ColourAddEditor } from "./variable-adds";

/**
 * A group's own "+ Add color", at the end of its list: the same form as the
 * tab's pinned one, filing the colour in this group. Nothing outside a view
 * that adds.
 */
export function GroupColourAdd({
  group,
}: {
  group: string;
}): React.JSX.Element | null {
  const host = React.useContext(AddsContext);
  if (host === undefined) return null;
  return (
    <div className="nx-vars__add-rows">
      <ColourAdd {...host} into={group} />
    </div>
  );
}

/** The one kind this adds. */
const COLOUR = [["colour", "Color"]] as const;

/**
 * "+ Add color" and the form it opens. `into` is the group the colour is
 * filed in, and names the button for the group whose list it ends ("Add
 * color to Brand"), so buttons reading the same are told apart by assistive
 * technology.
 */
export function ColourAdd({
  tokens,
  current,
  suppliedOf,
  into,
  onAdd,
}: ColourAddHost & {
  /** The group whose list this button ends; absent for the pinned one. */
  into?: string | undefined;
}): React.JSX.Element {
  const { add } = WORDS.forms.colour;
  return (
    <AddPopover
      words={add}
      named={into === undefined ? undefined : `${add} to ${into}`}
      kinds={COLOUR}
      formName={() => "Add a color"}
      // The foot lays its own add out beside "New group"; a group's sits
      // alone at the end of its list.
      lineClass={
        into === undefined ? "nx-colours-foot__add" : "nx-colour-add__row"
      }
    >
      {(_kind, host) => (
        <ColourAddEditor
          tokens={tokens}
          current={current}
          suppliedOf={suppliedOf}
          group={into}
          host={host}
          onAdd={(made, another) => {
            const token = made.tokens.tokens[made.at];
            if (token === undefined) return;
            const identity = tokenIdentity(token);
            // The group it lands in, a derived one included: a first
            // colour on a site with none named joins the default group.
            const group =
              token.group ??
              colourGroups(made.tokens).find(each =>
                each.identities.includes(identity)
              )?.name;
            onAdd({
              ...made,
              group,
              from: host.from(),
              another,
            });
            const name = token.label ?? WORDS.forms.colour.title;
            host.added(
              group === undefined
                ? WORDS.added(name)
                : WORDS.addedTo(name, group),
              rowOf(identity),
              another
            );
          }}
        />
      )}
    </AddPopover>
  );
}
