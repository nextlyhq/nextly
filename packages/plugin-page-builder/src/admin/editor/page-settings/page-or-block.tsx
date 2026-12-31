"use client";

/**
 * The right panel's "Page settings | Block" choice, over what it chooses
 * between.
 *
 * With nothing selected the panel is the page's settings. Selecting a block
 * shows the block, and choosing Page settings then shows the page's settings
 * with the block still selected on the canvas, so a look at the page never
 * costs the author their place. The choice is made for the selection it was
 * made beside: selecting another block, or asking for one of a block's
 * settings (a check's fix, a list's sort), shows Block again.
 *
 * The block's panel stays drawn, hidden, while the page's settings show, so
 * its open tab, its search and anything half typed in it are there on the
 * way back.
 *
 * A pair of toggle buttons in a named group, as the top bar's
 * "Page | Details" is: neither is a tab of the other, since what Block shows
 * has tabs of its own.
 *
 * @module admin/editor/page-settings/page-or-block
 */
import { EDITOR_WORDS, type EditorState } from "@nextlyhq/builder/shell";
import { useState, type JSX, type ReactNode } from "react";

import { useGroupFolds } from "../shared/group-folds";

import { PanelFoldsContext } from "./panel-section";

/** Why Block waits, said on its button while nothing is selected. */
const NO_BLOCK = "Select a block on the page first";

/** The editor, as far as the choice reads it: what is selected, or asked for. */
type ChoiceEditor = Pick<
  EditorState,
  "selection" | "settingAsked" | "sortFieldAsked"
>;

/**
 * What Page settings was chosen beside: the blocks selected, and the latest
 * setting asked for. Not the selection's own identity, which every edit of
 * the document renews: an edit finishing as the author leaves a field would
 * then take Page settings away again.
 */
function chosenBeside(editor: ChoiceEditor): string {
  return JSON.stringify([
    editor.selection.ids,
    editor.settingAsked?.seq ?? null,
    editor.sortFieldAsked?.seq ?? null,
  ]);
}

interface PageOrBlockProps {
  editor: ChoiceEditor;
  /**
   * The page's settings, drawn while they are chosen beside a selected
   * block. Absent where the panel offers no choice: a component, a saved
   * section, a template or a set, and a header or footer selected or edited
   * in place.
   */
  pageSettings?: ReactNode;
  /** Page settings was chosen, so the block's controls leave the screen. */
  onShowPage?: () => void;
  /**
   * The inspector, which draws the page's settings itself while nothing is
   * selected.
   */
  children: ReactNode;
}

export function PageOrBlock({
  editor,
  pageSettings,
  onShowPage,
  children,
}: PageOrBlockProps): JSX.Element {
  const folds = useGroupFolds(undefined);
  const beside = chosenBeside(editor);
  const [chosen, setChosen] = useState<string | null>(null);
  // Dropped as the selection moves on, so coming back to the same block
  // later shows the block rather than a choice made long before.
  if (chosen !== null && chosen !== beside) setChosen(null);

  const offered = pageSettings !== undefined;
  const hasBlock = editor.selection.ids.length > 0;
  const pageBesideBlock = offered && hasBlock && chosen === beside;
  return (
    <PanelFoldsContext.Provider value={folds}>
      <div className="nx-pb-page-or-block">
        {offered ? (
          <Choice
            page={!hasBlock || pageBesideBlock}
            hasBlock={hasBlock}
            onPage={() => {
              setChosen(beside);
              onShowPage?.();
            }}
            onBlock={() => setChosen(null)}
          />
        ) : null}
        {pageBesideBlock ? (
          <div className="nx-inspector" data-empty="page-settings">
            {pageSettings}
          </div>
        ) : null}
        <div className="nx-pb-page-or-block__panel" hidden={pageBesideBlock}>
          {children}
        </div>
      </div>
    </PanelFoldsContext.Provider>
  );
}

/** The two buttons, the pressed one naming what the panel shows. */
function Choice({
  page,
  hasBlock,
  onPage,
  onBlock,
}: {
  page: boolean;
  hasBlock: boolean;
  onPage: () => void;
  onBlock: () => void;
}): JSX.Element {
  return (
    <div
      role="group"
      aria-label={EDITOR_WORDS.panelShows}
      className="nx-pb-page-or-block__choice"
    >
      <button
        type="button"
        aria-pressed={page}
        className="nx-pb-page-or-block__option"
        onClick={() => {
          if (!page) onPage();
        }}
      >
        {EDITOR_WORDS.pageSettings}
      </button>
      <button
        type="button"
        aria-pressed={!page}
        // Held, not removed, so the pair keeps its place, and it says why.
        aria-disabled={!hasBlock || undefined}
        title={hasBlock ? undefined : NO_BLOCK}
        className="nx-pb-page-or-block__option"
        onClick={() => {
          if (page && hasBlock) onBlock();
        }}
      >
        {EDITOR_WORDS.block}
      </button>
    </div>
  );
}
