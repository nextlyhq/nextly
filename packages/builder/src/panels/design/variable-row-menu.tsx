/**
 * A variable row's ⋯ menu: Rename, Duplicate, its moves (a colour's with
 * Move to group…), the dark value, and Remove or, for a variable the site's
 * code supplies, Reset to built-in.
 *
 * Drawn as every Design ⋯ menu is ({@link design-menu-item}).
 *
 * Remove opens the row's editor at its confirm rather than removing from the
 * menu, so the one removal there is, with its check of where the variable
 * is used, is the one that runs. The menu is told when an item hands focus
 * to something else (the name field, an editor) so closing it does not take
 * focus back to the ⋯.
 *
 * @module variable-row-menu
 */
import type { SiteToken, SiteTokenSet } from "@nextlyhq/blocks-engine";
import { DropdownMenuSeparator } from "@nextlyhq/ui";
import { Copy, Moon, Pencil, RotateCcw, Trash2 } from "lucide-react";
import * as React from "react";

import { RowMenuFrame } from "./block-style-row-menu";
import { ColourMoveItems, ValueMoveItems } from "./colour-move-items";
import { DesignMenuItem } from "./design-menu-item";
import {
  clearDarkValue,
  setTokenValue,
  type VariableEntry,
} from "./tokens-studio";
import { partsOf, removalPlan, resetParts } from "./variable-removal";
import type { VariableUsageHere } from "./variable-usage-view";

/** What the row does for the menu's items that leave the menu. */
export interface RowMenuActions {
  /** Edit the name in place in the row. */
  readonly onRename: () => void;
  /** Add a copy right below, and open it. */
  readonly onDuplicate: () => void;
  /** Open the row's editor; `removing` starts its Remove. */
  readonly onEdit: (removing: boolean) => void;
}

/** Why Reset to built-in is grayed: there is nothing of the site's own. */
const RESET_NOTHING = "Already the built-in value";

/** The kinds a dark value is offered on: what reads differently in dark. */
const DARK_KINDS: ReadonlySet<string> = new Set(["color", "shadow"]);

export function RowMenu({
  entry,
  token,
  tokens,
  suppliedOf,
  usage,
  label,
  open,
  onOpenChange,
  onChange,
  actions,
}: {
  entry: VariableEntry;
  token: SiteToken;
  tokens: SiteTokenSet;
  suppliedOf: (identity: string) => SiteToken | undefined;
  usage: VariableUsageHere | undefined;
  /** The row's name as it is read, for the ⋯ button's own name. */
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (tokens: SiteTokenSet) => void;
  actions: RowMenuActions;
}): React.JSX.Element {
  const plan = removalPlan(
    entry,
    partsOf(entry, token, tokens, suppliedOf),
    usage
  );
  return (
    // The ⋯ and its menu as every Design row draws them; an item that hands
    // focus elsewhere says so through `handOff`.
    <RowMenuFrame name={label} open={open} onOpenChange={onOpenChange}>
      {handOff => (
        <>
          <DesignMenuItem icon={Pencil} onSelect={handOff(actions.onRename)}>
            Rename
          </DesignMenuItem>
          <DesignMenuItem icon={Copy} onSelect={handOff(actions.onDuplicate)}>
            Duplicate
          </DesignMenuItem>
          {/* Its own line above it, as a kind of action of its own. */}
          {entry.row.kind === "color" ? (
            <ColourMoveItems
              row={entry.row}
              tokens={tokens}
              onChange={onChange}
            />
          ) : (
            <ValueMoveItems
              row={entry.row}
              tokens={tokens}
              onChange={onChange}
            />
          )}
          <DarkValueItem
            entry={entry}
            token={token}
            tokens={tokens}
            onChange={onChange}
            handOff={handOff}
            onEdit={actions.onEdit}
          />
          <DropdownMenuSeparator />
          <RemoveItems
            plan={plan}
            tokens={tokens}
            onChange={onChange}
            onRemove={handOff(() => actions.onEdit(true))}
          />
        </>
      )}
    </RowMenuFrame>
  );
}

/**
 * The dark value's item, after a line of its own: Remove dark value where
 * the variable has one, Add dark value on a kind that reads differently in
 * dark, and nothing otherwise.
 */
function DarkValueItem({
  entry,
  token,
  tokens,
  onChange,
  handOff,
  onEdit,
}: {
  entry: VariableEntry;
  token: SiteToken;
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
  handOff: (then: () => void) => () => void;
  onEdit: RowMenuActions["onEdit"];
}): React.JSX.Element | null {
  const at = entry.row.at;
  if (token.values.dark !== undefined) {
    // Offered on any kind that holds one, as an import can leave on a size,
    // so it can be taken away; it is used until it is.
    return (
      <>
        <DropdownMenuSeparator />
        <DesignMenuItem
          icon={Moon}
          onSelect={() => onChange(clearDarkValue(tokens, at))}
        >
          Remove dark value
        </DesignMenuItem>
      </>
    );
  }
  if (!DARK_KINDS.has(entry.row.kind)) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DesignMenuItem
        icon={Moon}
        onSelect={handOff(() => {
          // Starts as light, so nothing changes until the author picks the
          // dark value in the editor that opens.
          onChange(setTokenValue(tokens, at, "dark", token.values.light));
          onEdit(false);
        })}
      >
        Add dark value
      </DesignMenuItem>
    </>
  );
}

/**
 * What ends the menu: Reset to built-in for a variable the site's code
 * supplies, grayed while nothing of the site's own is set, and Remove, last
 * and in the danger color, for one the site made.
 */
function RemoveItems({
  plan,
  tokens,
  onChange,
  onRemove,
}: {
  plan: ReturnType<typeof removalPlan>;
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const builtIn = plan.removable.length === 0;
  const unchanged = plan.changed.length === 0;
  return (
    <>
      {unchanged && !builtIn ? null : (
        <DesignMenuItem
          icon={RotateCcw}
          reason={unchanged ? RESET_NOTHING : undefined}
          onSelect={() => onChange(resetParts(tokens, plan.changed))}
        >
          Reset to built-in
        </DesignMenuItem>
      )}
      {builtIn ? null : (
        <DesignMenuItem icon={Trash2} danger onSelect={onRemove}>
          {plan.label}
        </DesignMenuItem>
      )}
    </>
  );
}
