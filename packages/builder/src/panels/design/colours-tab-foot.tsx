/**
 * The Colours tab's foot, pinned under its list: "+ Add color", which opens
 * the add editor beside it, "New group", and the "Show built-in colors"
 * switch. "+ Add color" here adds to any group, folded or not, as each
 * group's own add row adds to that group.
 *
 * Drawn inside the colour groups' host, which "New group" and the groups'
 * names are read from.
 *
 * @module colours-tab-foot
 */
import type { SiteToken, SiteTokenSet } from "@nextlyhq/blocks-engine";
import { Popover } from "@nextlyhq/ui";
import { Plus } from "lucide-react";
import * as React from "react";

import { ColourGroupHostContext, NewGroupButton } from "./colour-group-ui";
import { colourGroups } from "./colour-groups";
import { ColoursTabEnd } from "./colours-of-view";
import type { VariableGroup } from "./tokens-studio";
import { ColourAddEditor } from "./variable-adds";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";

/** What a pinned add hands back: the colours with the new one, and where. */
export interface PinnedAdd {
  readonly tokens: SiteTokenSet;
  readonly at: number;
  readonly group: string | undefined;
}

/** The foot, on the Colours tab only. */
export function ColoursTabFoot({
  groups,
  tokens,
  readOnly,
  suppliedOf,
  startGroup,
  onSetting,
  onAdd,
}: {
  groups: readonly { readonly group: VariableGroup }[];
  tokens: SiteTokenSet;
  readOnly: boolean;
  suppliedOf: (identity: string) => SiteToken | undefined;
  /** The group the add editor's menu starts on. */
  startGroup: string | undefined;
  /** Writes the built-in colours setting, saved at once. */
  onSetting: (tokens: SiteTokenSet) => void;
  onAdd: (added: PinnedAdd) => void;
}): React.JSX.Element | null {
  if (!groups.some(group => group.group === "colours")) return null;
  return (
    <div className="nx-colours-foot">
      {readOnly ? null : (
        <div className="nx-colours-foot__adds">
          <PinnedColourAdd
            tokens={tokens}
            suppliedOf={suppliedOf}
            startGroup={startGroup}
            onAdd={onAdd}
          />
          <NewGroupButton />
        </div>
      )}
      <ColoursTabEnd
        groups={groups}
        tokens={tokens}
        readOnly={readOnly}
        onChange={onSetting}
      />
    </div>
  );
}

/**
 * "+ Add color" and the add editor it opens beside the panel. Nothing is
 * written until the editor's own "Add color"; Cancel, Escape or a click
 * outside leave the colours as they were.
 */
function PinnedColourAdd({
  tokens,
  suppliedOf,
  startGroup,
  onAdd,
}: {
  tokens: SiteTokenSet;
  suppliedOf: (identity: string) => SiteToken | undefined;
  startGroup: string | undefined;
  onAdd: (added: PinnedAdd) => void;
}): React.JSX.Element {
  const host = React.useContext(ColourGroupHostContext);
  const [open, setOpen] = React.useState(false);
  const line = React.useRef<HTMLDivElement>(null);
  // Once a colour is added, focus goes to its row, not back to this button.
  const added = React.useRef(false);
  const names = [
    ...colourGroups(tokens).map(group => group.name),
    ...(host?.pending ?? []),
  ];
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <BesidePanelAnchor row={line} />
      <div className="nx-colours-foot__add" ref={line}>
        <button
          type="button"
          className="nx-vars__add-row"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            added.current = false;
            setOpen(true);
          }}
        >
          <Plus aria-hidden="true" size={14} />
          Add color
        </button>
      </div>
      <BesidePanelContent
        className="nx-vars-editor"
        aria-label="Add a color"
        onCloseAutoFocus={event => {
          if (added.current) event.preventDefault();
        }}
      >
        {open ? (
          <ColourAddEditor
            tokens={tokens}
            suppliedOf={suppliedOf}
            groups={names}
            startGroup={startGroup}
            onCancel={() => setOpen(false)}
            onAdd={made => {
              added.current = true;
              const group = made.tokens.tokens[made.at]?.group;
              onAdd({ ...made, group });
              setOpen(false);
            }}
          />
        ) : null}
      </BesidePanelContent>
    </Popover>
  );
}
