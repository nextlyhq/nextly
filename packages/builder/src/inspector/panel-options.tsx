"use client";

/**
 * The block panel's own items, in the block's "⋯" menu at the top of the
 * panel: Expand all and Collapse all fold every section of the tab that is
 * showing, and Show CSS names prints what each control writes under its
 * label.
 *
 * @module panel-options
 */
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@nextlyhq/ui";
import * as React from "react";

import { useCssNames } from "./css-names-context";
import { withTabFold } from "./panel-folds";
import { usePanelFolds } from "./panel-folds-context";
import { useSearchFolds, useSettingsMatch } from "./settings-filter";

/** The panel's items for the tab that is showing, inside a menu's content. */
export function PanelOptionItems({ tab }: { tab: string }): React.JSX.Element {
  const { change } = usePanelFolds();
  const cssNames = useCssNames();
  const match = useSettingsMatch();
  const searchFolds = useSearchFolds();
  // While filtered, the menu folds what the filter shows, and the author's
  // own folds wait for it to be cleared.
  const foldAll = (open: boolean) =>
    match.active
      ? searchFolds.set(tab, { kind: "all", open })
      : change(current => withTabFold(current, tab, open));
  return (
    <>
      {/* Inset by the column "Show CSS names" keeps for its check mark,
          so the three items' words start at one edge. */}
      <DropdownMenuItem inset onSelect={() => foldAll(true)}>
        Expand all
      </DropdownMenuItem>
      <DropdownMenuItem inset onSelect={() => foldAll(false)}>
        Collapse all
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {/* For developers: each control's CSS property names, printed
          small under its label. */}
      <DropdownMenuCheckboxItem
        checked={cssNames.shown}
        onCheckedChange={shown => cssNames.set(shown === true)}
      >
        Show CSS names
      </DropdownMenuCheckboxItem>
    </>
  );
}
