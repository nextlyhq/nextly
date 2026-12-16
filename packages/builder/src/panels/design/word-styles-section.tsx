"use client";

/**
 * Design › Text › "Word styles": the site's named looks for a few words,
 * which the text toolbar offers as "Word style". Each row is its name and
 * what it does ("112% of the text, Brand"); the row opens its parts in a
 * popup beside the panel, and its ⋯ menu moves it up or down the list (the
 * order the toolbar lists them in) or removes it, asking first.
 *
 * A style is a size relative to the text around the words and, optionally,
 * a color and a weight. Words wear it by its id, made from its first name
 * and kept when it is renamed, so a rename or a change of look reaches every
 * word wearing it, on every page, with nothing stored rewritten. Removing
 * one leaves those words drawn as the text around them.
 *
 * "+ Add word style" asks first, as every "+ Add" in Design does: its form
 * makes nothing until "Add word style".
 *
 * Every change writes the site's variables whole through `onChange`, as Site
 * text's rows do, so it saves, undoes and waits for Publish with them.
 *
 * @module word-styles-section
 */
import {
  usableWordStyles,
  type SiteTokenSet,
  type TokenMode,
  type WordStyle,
} from "@nextlyhq/blocks-engine";
import {
  Button,
  DropdownMenuItem,
  DropdownMenuSeparator,
  PopoverTrigger,
} from "@nextlyhq/ui";
import * as React from "react";

import {
  WORD_STYLE_DESIGN_WORDS as WORDS,
  wordStyleSummary,
} from "../../glossary/word-style-words";
import { PanelEmpty, PanelInfo } from "../panel-help";

import { AddPopover } from "./add-popover";
import { RowMenuFrame } from "./block-style-row-menu";
import { UpAndDown } from "./colour-move-items";
import { SectionHeading, type SectionFold } from "./design-group-toggle";
import { weightName } from "./font-library";
import { PopupRow } from "./site-text-panel";
import type { VariableGroup } from "./tokens-studio";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";
import { CloseVariableEditor } from "./variable-value-controls";
import { WordStyleAddForm } from "./word-style-add-form";
import { siteColorName, WordStyleEditor } from "./word-style-editor";
import {
  addWordStyle,
  changeWordStyle,
  moveWordStyle,
  removeWordStyle,
  type WordStyleDraft,
} from "./word-style-plans";

/** The section's key among the panel's folds. */
export const WORD_STYLES_FOLD = "word-styles";

export interface WordStylesSectionProps {
  readonly tokens: SiteTokenSet;
  readonly onChange: (tokens: SiteTokenSet) => void;
  readonly readOnly: boolean;
  readonly mode: TokenMode;
  readonly fold?: SectionFold | undefined;
}

/** The section where the view lists the type scale: the Text tab, or all. */
export function TypeTabWordStyles({
  groups,
  ...section
}: WordStylesSectionProps & {
  groups: readonly VariableGroup[] | undefined;
}): React.JSX.Element | null {
  if (groups !== undefined && !groups.includes("type")) return null;
  return <WordStylesSection {...section} />;
}

/** The one thing "+ Add word style" makes. */
const WORD_STYLE = [["word style", "Word style"]] as const;

export function WordStylesSection({
  tokens,
  onChange,
  readOnly,
  mode,
  fold,
}: WordStylesSectionProps): React.JSX.Element {
  const id = React.useId();
  const list = usableWordStyles(tokens.wordStyles);
  const write = (next: readonly WordStyle[]): void =>
    onChange({ ...tokens, wordStyles: next });
  return (
    <section
      className="nx-vars__group nx-word-styles"
      aria-labelledby={id}
      data-group={WORD_STYLES_FOLD}
      data-folded={fold?.folded === true ? "" : undefined}
    >
      <div className="nx-vars__group-head">
        <SectionHeading
          id={id}
          heading={WORDS.heading}
          count={list.length}
          fold={fold}
        />
        {/* What a word style is, one click away, as Design's sections say. */}
        <PanelInfo help={{ about: WORDS.about, info: WORDS.help }} />
      </div>
      {fold?.folded === true ? null : (
        <>
          {/* None yet: "+ Add word style", right under it, makes the first. */}
          {list.length === 0 ? (
            <PanelEmpty kind="word-styles" title={WORDS.empty} />
          ) : (
            <ul className="nx-vars__list">
              {list.map((style, index) => (
                <WordStyleRow
                  key={style.id}
                  style={style}
                  place={{
                    first: index === 0,
                    last: index === list.length - 1,
                  }}
                  list={list}
                  write={write}
                  tokens={tokens}
                  mode={mode}
                  readOnly={readOnly}
                />
              ))}
            </ul>
          )}
          {readOnly ? null : (
            <AddPopover
              words={WORDS.add.add}
              kinds={WORD_STYLE}
              formName={() => WORDS.add.title}
            >
              {(_kind, host) => (
                <WordStyleAddForm
                  tokens={tokens}
                  mode={mode}
                  host={host}
                  onMake={draft => {
                    const plan = addWordStyle(list, draft);
                    if ("refused" in plan) return plan;
                    write(plan.list);
                    return { id: plan.id };
                  }}
                />
              )}
            </AddPopover>
          )}
        </>
      )}
    </section>
  );
}

/** One row: its button, its ⋯ menu, and its popup. */
function WordStyleRow({
  style,
  place,
  list,
  write,
  tokens,
  mode,
  readOnly,
}: {
  style: WordStyle;
  place: { first: boolean; last: boolean };
  list: readonly WordStyle[];
  write: (next: readonly WordStyle[]) => void;
  tokens: SiteTokenSet;
  mode: TokenMode;
  readOnly: boolean;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);
  const [menu, setMenu] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | undefined>();
  // What the popup's fields show: the stored style, or a change refused as
  // it stands. One draft, so a later part's change carries the refused one
  // with it and stays refused until it is corrected.
  const [draft, setDraft] = React.useState<WordStyleDraft>(style);
  // Started again from the stored style when that changes (an undo, another
  // author's save); by its content, as the list reads the styles afresh.
  const stored = JSON.stringify(style);
  React.useEffect(() => {
    setDraft(JSON.parse(stored) as WordStyleDraft);
    setRefusal(undefined);
  }, [stored]);
  const line = React.useRef<HTMLDivElement>(null);
  const row = React.useRef<HTMLButtonElement>(null);
  const refusalId = `${React.useId()}-refused`;
  const summary = wordStyleSummary(
    style,
    typeof style.color === "object"
      ? siteColorName(tokens, style.color.$token)
      : undefined,
    style.weight === undefined ? undefined : weightName(style.weight)
  );
  const move = (by: -1 | 1): void => write(moveWordStyle(list, style.id, by));
  // Every way the popup closes: a change still refused was never saved, so
  // it goes with the popup and the next opening shows the stored style.
  const close = (): void => {
    setOpen(false);
    setRemoving(false);
    setRefusal(undefined);
    setDraft(JSON.parse(stored) as WordStyleDraft);
  };
  const change = (next: WordStyleDraft): void => {
    setDraft(next);
    const plan = changeWordStyle(list, style.id, next);
    if ("refused" in plan) {
      setRefusal(plan.refused);
      return;
    }
    setRefusal(undefined);
    write(plan.list);
  };
  return (
    <PopupRow open={open} onOpen={next => (next ? setOpen(true) : close())}>
      <BesidePanelAnchor row={line} />
      <div className="nx-vars__line" ref={line}>
        <PopoverTrigger asChild>
          <button
            ref={row}
            type="button"
            className="nx-vars__row nx-word-styles__row"
            data-word-style={style.id}
            data-open={open ? "" : undefined}
            onKeyDown={event => {
              if (readOnly || !event.altKey) return;
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              move(event.key === "ArrowUp" ? -1 : 1);
            }}
          >
            <span className="nx-vars__name" title={style.name}>
              {style.name}
            </span>
            <span className="nx-word-styles__summary" title={summary}>
              {summary}
            </span>
          </button>
        </PopoverTrigger>
        {readOnly ? null : (
          <RowMenuFrame
            name={style.name}
            open={menu}
            onOpenChange={setMenu}
            returnTo={row}
          >
            {handOff => (
              <>
                <UpAndDown
                  first={place.first}
                  last={place.last}
                  onMove={move}
                />
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={handOff(() => {
                    setRemoving(true);
                    setOpen(true);
                  })}
                >
                  {WORDS.remove}
                </DropdownMenuItem>
              </>
            )}
          </RowMenuFrame>
        )}
      </div>
      <BesidePanelContent
        className="nx-vars-editor nx-word-styles__editor"
        aria-label={readOnly ? style.name : WORDS.edit(style.name)}
      >
        <CloseVariableEditor.Provider value={close}>
          <div className="nx-vars-editor__body" spellCheck={false}>
            <p className="nx-vars-editor__label">{style.name}</p>
            <WordStyleEditor
              style={draft}
              tokens={tokens}
              mode={mode}
              readOnly={readOnly}
              refusal={
                refusal === undefined
                  ? undefined
                  : { id: refusalId, text: refusal }
              }
              onChange={change}
            />
            {readOnly ? null : (
              <RemoveStep
                name={style.name}
                asking={removing}
                onAsk={() => setRemoving(true)}
                onKeep={() => setRemoving(false)}
                onRemove={() => {
                  close();
                  write(removeWordStyle(list, style.id));
                }}
              />
            )}
          </div>
        </CloseVariableEditor.Provider>
      </BesidePanelContent>
    </PopupRow>
  );
}

/**
 * Remove, asking first: what goes, and what the words wearing it draw as
 * then. Keep takes the focus as the question opens, so Enter backs out.
 */
function RemoveStep({
  name,
  asking,
  onAsk,
  onKeep,
  onRemove,
}: {
  name: string;
  asking: boolean;
  onAsk: () => void;
  onKeep: () => void;
  onRemove: () => void;
}): React.JSX.Element {
  const keep = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);
  if (!asking) {
    return (
      <div className="nx-vars-editor__actions">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="nx-vars-editor__button nx-vars-editor__remove"
          onClick={onAsk}
        >
          {WORDS.removeGo(name)}…
        </Button>
      </div>
    );
  }
  return (
    <div
      className="nx-vars-editor__confirm"
      role="group"
      aria-label={WORDS.removeGo(name)}
    >
      <p>{WORDS.removeAsk(name)}</p>
      <div className="nx-vars-editor__actions">
        <Button
          ref={keep}
          type="button"
          variant="outline"
          size="sm"
          className="nx-vars-editor__button"
          onClick={onKeep}
        >
          {WORDS.keep}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          className="nx-vars-editor__button"
          onClick={onRemove}
        >
          {WORDS.removeGo(name)}
        </Button>
      </div>
    </div>
  );
}
