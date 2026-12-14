/**
 * "+ Add color" and the one form it opens beside the panel, wherever it is
 * pressed: the Colours tab's pinned one at its foot, and each named group's
 * own at the end of its list, which files the colour in that group. Nothing
 * is written until the form's own "Add color"; Cancel, Escape or a click
 * outside leave the colours as they were, so no "New colour" is left behind
 * by an author who changed their mind.
 *
 * Once a colour is added, its group is opened for it. Where the panel then
 * opens the new colour's own editor (the pinned add, which knows no group,
 * shows it selected so its ⋯ and Move to group… are beside it), that editor
 * keeps the focus; otherwise focus goes to its row, or, where a search or a
 * filter hides the row, stays on the button pressed. A line read out says
 * what was added either way.
 *
 * @module colour-add
 */
import {
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { Popover } from "@nextlyhq/ui";
import { Plus } from "lucide-react";
import * as React from "react";

import { colourGroups } from "./colour-groups";
import { ColourAddEditor } from "./variable-adds";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";

/** What an add hands back: the colours with the new one, and where. */
export interface PinnedAdd {
  readonly tokens: SiteTokenSet;
  readonly at: number;
  readonly group: string | undefined;
  /** The "+ Add color" pressed, where focus goes back when no row takes it. */
  readonly from: HTMLElement | null;
}

/** What every Add color in the view adds with, handed down by the view. */
export interface ColourAddHost {
  readonly tokens: SiteTokenSet;
  /** The site's colours as they are now, which an add builds on. */
  readonly current: () => SiteTokenSet;
  readonly suppliedOf: (identity: string) => SiteToken | undefined;
  readonly onAdd: (added: PinnedAdd) => void;
}

/**
 * The view's add host, for a group's own Add color, drawn deep in the list;
 * absent outside a view that adds colours.
 */
export const ColourAddContext: React.Context<ColourAddHost | undefined> =
  React.createContext<ColourAddHost | undefined>(undefined);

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
  const host = React.useContext(ColourAddContext);
  if (host === undefined) return null;
  return (
    <div className="nx-vars__add-rows">
      <ColourAdd {...host} into={group} />
    </div>
  );
}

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
  const [open, setOpen] = React.useState(false);
  const [said, setSaid] = React.useState("");
  const line = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  // The row key of the colour just added, which focus goes to.
  const added = React.useRef<string | null>(null);
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <BesidePanelAnchor row={line} />
      {/* The foot lays its own add out beside "New group"; a group's sits
          alone at the end of its list. */}
      <div
        className={
          into === undefined ? "nx-colours-foot__add" : "nx-colour-add__row"
        }
        ref={line}
      >
        <button
          ref={button}
          type="button"
          className="nx-vars__add-row"
          aria-label={into === undefined ? undefined : `Add color to ${into}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            added.current = null;
            setSaid("");
            setOpen(true);
          }}
        >
          <Plus aria-hidden="true" size={14} />
          Add color
        </button>
        <span className="nx-sr-only" role="status">
          {said}
        </span>
      </div>
      <BesidePanelContent
        className="nx-vars-editor"
        aria-label="Add a color"
        onCloseAutoFocus={event => {
          const key = added.current;
          event.preventDefault();
          // Closed without adding (Cancel, Escape, a click outside): focus
          // goes back to this button, which opened it but isn't the
          // popover's own trigger, so nothing else would put it there.
          if (key === null) {
            button.current?.focus();
            return;
          }
          // Once the panel has drawn the new row in its opened group. Where
          // the panel opened the row's own editor, the editor has the focus
          // and keeps it.
          window.setTimeout(() => {
            const row =
              button.current?.ownerDocument.querySelector<HTMLElement>(
                `[data-variable-key="${CSS.escape(key)}"]`
              );
            if (row?.hasAttribute("data-open") === true) return;
            (row ?? button.current)?.focus();
          }, 0);
        }}
      >
        {open ? (
          <ColourAddEditor
            tokens={tokens}
            current={current}
            suppliedOf={suppliedOf}
            group={into}
            onCancel={() => setOpen(false)}
            onAdd={made => {
              const token = made.tokens.tokens[made.at];
              // The group it lands in, a derived one included: a first
              // colour on a site with none named joins the default group.
              const group =
                token === undefined
                  ? undefined
                  : (token.group ??
                    colourGroups(made.tokens).find(each =>
                      each.identities.includes(tokenIdentity(token))
                    )?.name);
              added.current = token === undefined ? null : tokenIdentity(token);
              const name = token?.label ?? "New color";
              setSaid(
                group === undefined
                  ? `${name} added`
                  : `${name} added to ${group}`
              );
              onAdd({ ...made, group, from: button.current });
              setOpen(false);
            }}
          />
        ) : null}
      </BesidePanelContent>
    </Popover>
  );
}
