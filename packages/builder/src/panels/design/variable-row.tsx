/**
 * One variable's row in the Design panel: a swatch, a type specimen or a
 * kind icon, its name, its value (a colour's hex), and a ⋯ menu. Nothing on
 * the row is cut: a long name wraps onto a second line, and where the row is
 * too narrow for both, the value sits under the name. Only a name longer
 * than two lines is cut, and the row's tooltip says it whole.
 * The row opens the variable's editor beside it; F2 or the menu's Rename
 * edits the name in place in the row, and Shift+F10 or the menu key opens
 * the menu, as they do in a file list.
 *
 * A colour shows one swatch, split corner to corner, light at the top left
 * and dark at the bottom right, where its dark value differs. The row's
 * tooltip says its whole name and how widely it is used, which its name
 * says to a screen reader too.
 *
 * @module variable-row
 */
import type {
  SiteToken,
  SiteTokenSet,
  TokenKind,
  TokenMode,
} from "@nextlyhq/blocks-engine";
import { Input, Popover, PopoverTrigger } from "@nextlyhq/ui";
import { Braces, Bold, Check, Hash, Ruler, Timer, Type } from "lucide-react";
import * as React from "react";

import { useCanvasWidth } from "../../canvas/canvas-frame-context";
import { DESKTOP_PREVIEW_WIDTH } from "../../canvas/canvas-width";
import { COLOUR_SELECTION_WORDS } from "../../glossary/editor-words";
import { WIDTH_WORDS } from "../../glossary/words";
import {
  fluidRange,
  lengthInPx,
  previewTextPx,
  pxAtWidth,
  readableNumber,
  SPECIMEN_CURVE,
} from "../../styles/fluid-size";
import { colourHexOf } from "../../styles/style-colour";
import { variableValueText } from "../../styles/style-variables";

import { useRowMoves } from "./colour-move-items";
import { useColourRowChoice } from "./colour-selection";
import { markOf } from "./design-group-toggle";
import { useInPlaceField } from "./in-place-field";
import { usePanelFont } from "./panel-fonts";
import { roleVariableWords } from "./site-font-roles-model";
import { typeSizeFontStack } from "./site-text-rows";
import {
  lengthFamilyOf,
  relabelToken,
  variableGroupOf,
  variableLabelIssue,
  type VariableEntry,
} from "./tokens-studio";
import { VariableEditor, type VariableEditorProps } from "./variable-editor";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";
import { RowMenu, type RowMenuActions } from "./variable-row-menu";
import {
  ContentWidthBar,
  RadiusCorner,
  ShadowCard,
  SpacingBar,
  swatchStyle,
} from "./variable-swatch";
import { variableCountWords, type VariableReach } from "./variable-usage";
import { CountTip, type VariableUsageHere } from "./variable-usage-view";
import { CloseVariableEditor } from "./variable-value-controls";
import { isSiteDefaultWidth } from "./widths";

export interface VariableRowProps {
  entry: VariableEntry;
  tokens: SiteTokenSet;
  mode: TokenMode;
  suppliedOf: (identity: string) => SiteToken | undefined;
  readOnly: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (tokens: SiteTokenSet) => void;
  onRemoved: () => void;
  /** Adds a copy right below, and opens it. */
  onDuplicate: () => void;
  /**
   * Just added or copied, while its editor is open. `follows`: a copy never
   * saved, whose code name follows its name as it is typed. `marked` while a
   * search would hide it, so it shows marked "New" in a narrowed list.
   */
  fresh?: { readonly marked: boolean; readonly follows: boolean } | undefined;
  /** How widely it is used, where the host reads it. */
  usage: VariableUsageHere | undefined;
  /** Every variable the row stands for, together, once read. */
  reach: VariableReach | undefined;
  /**
   * Marked "Built-in": a built-in colour still listed while the site hides
   * the ones it does not use, so the author can tell why it stayed.
   */
  builtIn?: boolean;
}

/**
 * One variable: a button that opens its editor beside the row, and its ⋯.
 *
 * The button's name is the plain name followed by the values in words and
 * how widely it is used, so a screen reader hears what the swatch shows.
 */
export function VariableRow({
  entry,
  tokens,
  mode,
  suppliedOf,
  readOnly,
  open,
  onOpenChange,
  onChange,
  onRemoved,
  onDuplicate,
  fresh,
  usage,
  reach,
  builtIn = false,
}: VariableRowProps): React.JSX.Element {
  const token = tokens.tokens[entry.row.at];
  const [removing, setRemoving] = React.useState(false);
  const [renaming, setRenaming] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const button = React.useRef<HTMLButtonElement>(null);
  const line = React.useRef<HTMLDivElement>(null);
  const opened = closingEndsRemove(setRemoving, onOpenChange);
  const handOff = useHandOff(opened);
  const shown = shownName(entry);
  const changing = !readOnly && token !== undefined;
  // Every row moves with Alt+Up and Alt+Down and can be dragged: a colour
  // in the colour order, any other value within its own list.
  const { move, drag } = useRowMoves(entry.row, tokens, onChange, changing);
  // A colour can be one of several chosen: Shift-click, Cmd- or Ctrl-click
  // and Shift+Up or Shift+Down choose, and a chosen row shows a tick.
  const choice = useColourRowChoice(entry.row, changing);
  const onKeyDown = rowKeys(changing, {
    rename: setRenaming,
    menu: setMenuOpen,
    move,
    choose: choice.onKey,
  });
  return (
    <li
      className="nx-vars__item"
      data-open={markOf(open)}
      data-chosen={markOf(choice.chosen)}
      {...drag}
    >
      <Popover open={open} onOpenChange={opened} modal>
        {/* The editor opens beside the whole row, the ⋯ with it, just
            outside the panel. */}
        <BesidePanelAnchor row={line} />
        <div className="nx-vars__line" ref={line}>
          <RowNameOrField
            renaming={renaming}
            onRenamed={() => setRenaming(false)}
            entry={entry}
            token={token}
            tokens={tokens}
            mode={mode}
            reach={reach}
            counted={usage !== undefined}
            marked={fresh?.marked === true}
            builtIn={builtIn}
            open={open}
            quiet={open || menuOpen}
            button={button}
            onChange={onChange}
            onKeyDown={onKeyDown}
            choice={choice}
          />
          <RowActions
            changing={changing}
            chosen={choice.chosen}
            entry={entry}
            token={token}
            tokens={tokens}
            suppliedOf={suppliedOf}
            usage={usage}
            label={shown}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            onChange={onChange}
            actions={menuActionsOf({
              setRenaming,
              setRemoving,
              onDuplicate,
              onOpenChange,
            })}
          />
        </div>
        <RowEditor
          entry={entry}
          tokens={tokens}
          suppliedOf={suppliedOf}
          readOnly={readOnly}
          onChange={onChange}
          onRemoved={onRemoved}
          removing={removing}
          isNew={fresh?.follows === true}
          usage={usage}
          handOff={handOff}
        />
      </Popover>
    </li>
  );
}

/**
 * What the row's ⋯ menu does: rename in place, copy, and open the editor,
 * at its remove step where asked.
 */
function menuActionsOf(row: {
  setRenaming: (renaming: boolean) => void;
  setRemoving: (removing: boolean) => void;
  onDuplicate: () => void;
  onOpenChange: (open: boolean) => void;
}): RowMenuActions {
  return {
    onRename: () => row.setRenaming(true),
    onDuplicate: row.onDuplicate,
    onEdit: startRemove => {
      row.setRemoving(startRemove);
      row.onOpenChange(true);
    },
  };
}

/**
 * The row's ⋯ menu, where its variable can be changed; a tick in its place
 * while the colour is one of several chosen; nothing otherwise.
 */
function RowActions({
  changing,
  chosen,
  token,
  ...menu
}: Omit<React.ComponentProps<typeof RowMenu>, "token"> & {
  changing: boolean;
  chosen: boolean;
  token: SiteToken | undefined;
}): React.JSX.Element | null {
  if (chosen) {
    return (
      <span className="nx-vars__tick" aria-hidden="true">
        <Check size={12} />
      </span>
    );
  }
  if (!changing || token === undefined) return null;
  return <RowMenu token={token} {...menu} />;
}

/**
 * The row's button, which opens its editor: named by the visible name, then
 * the values the swatch shows, so a screen reader hears both and speech
 * input still matches; its tooltip says how widely it is used.
 */
function RowTrigger({
  entry,
  token,
  tokens,
  mode,
  reach,
  counted,
  marked,
  builtIn,
  open,
  quiet,
  button,
  onKeyDown,
  choice,
}: {
  entry: VariableEntry;
  token: SiteToken | undefined;
  tokens: SiteTokenSet;
  mode: TokenMode;
  reach: VariableReach | undefined;
  /** The row's part in choosing several colours. */
  choice: ReturnType<typeof useColourRowChoice>;
  /** Whether the host counts usage, so an unread count says so. */
  counted: boolean;
  marked: boolean;
  /** Marked "Built-in"; see {@link VariableRowProps.builtIn}. */
  builtIn: boolean;
  open: boolean;
  /** The tooltip stays closed: the editor or the menu is open. */
  quiet: boolean;
  button: React.RefObject<HTMLButtonElement | null>;
  onKeyDown: ((event: React.KeyboardEvent<HTMLElement>) => void) | undefined;
}): React.JSX.Element {
  return (
    <CountTip
      name={shownName(entry)}
      reach={reach}
      counted={counted}
      quiet={quiet}
    >
      <PopoverTrigger asChild>
        <button
          ref={button}
          type="button"
          className="nx-vars__row"
          data-variable-key={entry.row.key}
          data-kind={entry.row.kind}
          // Drawn as chosen while its editor is open. Its own mark: the
          // row's tooltip sets `data-state` too, over the popover's.
          data-open={markOf(open)}
          onKeyDown={onKeyDown}
          onClick={choice.onClick}
          {...choice.mark}
        >
          <RowFace
            entry={entry}
            token={token}
            tokens={tokens}
            mode={mode}
            marked={marked}
            builtIn={builtIn}
          />
          {/* The row's whole name, in one element: its visible name first,
              then what the hidden swatch and chips show. Text rather than an
              aria-label, which must hold every drawn word, the decorative
              ones included; one element, so no browser puts a space before
              its commas. */}
          <span className="nx-sr-only">
            {rowLabel({
              entry,
              token,
              tokens,
              mode,
              reach,
              marked,
              builtIn,
              chosen: choice.chosen,
            })}
          </span>
        </button>
      </PopoverTrigger>
    </CountTip>
  );
}

/** The variable's editor, in the popover beside its row. */
function RowEditor({
  handOff,
  usage,
  ...editor
}: Omit<VariableEditorProps, "usage"> & {
  usage: VariableUsageHere | undefined;
  handOff: ReturnType<typeof useHandOff>;
}): React.JSX.Element {
  return (
    <BesidePanelContent
      className="nx-vars-editor"
      aria-label={`${editor.readOnly ? "" : "Edit "}${editor.entry.label}`}
      onCloseAutoFocus={handOff.onCloseAutoFocus}
    >
      <CloseVariableEditor.Provider value={handOff.close}>
        <VariableEditor
          {...editor}
          {...(usage === undefined ? {} : { usage })}
        />
      </CloseVariableEditor.Provider>
    </BesidePanelContent>
  );
}

/**
 * A row's own keys, as a file list has them: F2 renames in place, and
 * Shift+F10 or the menu key opens its ⋯ menu. None on a row that cannot
 * change.
 */
function rowKeys(
  changing: boolean,
  on: {
    /** Starts renaming in place; called with `true`. */
    rename: (renaming: true) => void;
    /** Opens the row's ⋯ menu; called with `true`. */
    menu: (open: true) => void;
    /** A row's move one place up or down, by Alt+Up and Alt+Down. */
    move?: ((by: -1 | 1) => void) | undefined;
    /** A colour's choosing keys; says whether it took the key. */
    choose?: (event: React.KeyboardEvent<HTMLElement>) => boolean;
  }
): ((event: React.KeyboardEvent<HTMLElement>) => void) | undefined {
  if (!changing) return undefined;
  return event => {
    if (on.choose?.(event) === true) return;
    const by = moveBy(event);
    if (by !== undefined && on.move !== undefined) {
      event.preventDefault();
      on.move(by);
      return;
    }
    const menu =
      event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
    if (event.key !== "F2" && !menu) return;
    event.preventDefault();
    if (menu) on.menu(true);
    else on.rename(true);
  };
}

/** Which way Alt+Up or Alt+Down moves a row, or nothing for any other key. */
function moveBy(event: React.KeyboardEvent): -1 | 1 | undefined {
  if (!event.altKey) return undefined;
  if (event.key === "ArrowUp") return -1;
  return event.key === "ArrowDown" ? 1 : undefined;
}

/**
 * The row's name as a screen reader hears it: the visible name, "new" while
 * it is marked so, "site default" for Content width, the values the swatch
 * shows, and how widely it is used.
 */
function rowLabel({
  entry,
  token,
  tokens,
  mode,
  reach,
  marked,
  builtIn,
  chosen = false,
}: {
  entry: VariableEntry;
  token: SiteToken | undefined;
  tokens: SiteTokenSet;
  mode: TokenMode;
  reach: VariableReach | undefined;
  marked: boolean;
  builtIn: boolean;
  /** One of several colours chosen, said after its name. */
  chosen?: boolean;
}): string {
  const fresh = marked ? ", new" : "";
  const supplied = builtIn ? ", built-in" : "";
  const byDefault = isSiteDefaultWidth(entry.row)
    ? `, ${WIDTH_WORDS.siteDefault.toLowerCase()}`
    : "";
  const selected = chosen ? COLOUR_SELECTION_WORDS.chosenSuffix : "";
  return `${shownName(entry)}${selected}${fresh}${supplied}${byDefault}${describe(entry, token, tokens, mode)}${countWords(reach)}`;
}

/**
 * What the row draws: its preview, its name, and its value, or "New" in
 * the value's place while the editor beside it shows the value.
 */
function RowFace({
  entry,
  token,
  tokens,
  mode,
  marked,
  builtIn,
}: {
  entry: VariableEntry;
  token: SiteToken | undefined;
  tokens: SiteTokenSet;
  mode: TokenMode;
  marked: boolean;
  builtIn: boolean;
}): React.JSX.Element {
  return (
    <>
      <RowLead entry={entry} token={token} tokens={tokens} mode={mode} />
      {/* The name and its value wrap as one: the value goes under the name
          where the row has no room for both. */}
      <span className="nx-vars__words">
        <RowName entry={entry} />
        {builtIn ? (
          <span className="nx-vars__built-in" aria-hidden="true">
            Built-in
          </span>
        ) : null}
        {isSiteDefaultWidth(entry.row) ? (
          <span className="nx-vars__built-in" aria-hidden="true">
            {WIDTH_WORDS.siteDefault}
          </span>
        ) : null}
        {marked ? (
          <span className="nx-vars__new" aria-hidden="true">
            New
          </span>
        ) : (
          <RowTail entry={entry} token={token} tokens={tokens} mode={mode} />
        )}
      </span>
    </>
  );
}

/**
 * The row's name, and its kind where another row shares the name: drawn
 * only, since the row's screen-reader name starts with the same words.
 */
function RowName({ entry }: { entry: VariableEntry }): React.JSX.Element {
  return (
    <span className="nx-vars__name" aria-hidden="true">
      {entry.label}
      {entry.kindWord === undefined ? null : (
        <span className="nx-vars__name-kind">{` · ${entry.kindWord}`}</span>
      )}
    </span>
  );
}

/**
 * The name, edited in place in the row. Enter or leaving the field keeps
 * it, Escape cancels; Enter and Escape hand focus back to the row. A name
 * that cannot be used keeps the field open on Enter, saying why; leaving
 * the field then cancels, so nothing half-typed is kept. The code name
 * stays as it is, so CSS that uses it keeps working.
 */
function RenameField({
  entry,
  token,
  tokens,
  onChange,
  onDone,
  row,
}: {
  entry: VariableEntry;
  token: SiteToken;
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
  onDone: () => void;
  row: React.RefObject<HTMLButtonElement | null>;
}): React.JSX.Element {
  const id = React.useId();
  const [name, setName] = React.useState(entry.label);
  const [issue, setIssue] = React.useState<string | undefined>();
  // Once: Enter's own close takes the field away, and the blur that follows
  // must not keep or cancel a second time.
  const { field, done } = useInPlaceField();
  const finish = (refocus: boolean): void => {
    done.current = true;
    onDone();
    // Back on the row once it is drawn again in the field's place.
    if (refocus) window.setTimeout(() => row.current?.focus(), 0);
  };
  const keep = (refocus: boolean): boolean => {
    if (name.trim() === entry.label) {
      finish(refocus);
      return true;
    }
    const refused = variableLabelIssue(tokens, entry.row.at, name);
    if (refused !== undefined) {
      setIssue(refused);
      return false;
    }
    onChange(relabelToken(tokens, entry.row.at, name));
    finish(refocus);
    return true;
  };
  const said = `${id}-said`;
  return (
    <span className="nx-vars__rename">
      <RowLead entry={entry} token={token} tokens={tokens} mode="light" />
      <Input
        ref={field}
        className="nx-vars__rename-field"
        aria-label={`Name of ${entry.label}`}
        autoComplete="off"
        spellCheck={false}
        value={name}
        aria-invalid={issue === undefined ? undefined : true}
        aria-describedby={issue === undefined ? undefined : said}
        onChange={event => {
          setName(event.currentTarget.value);
          setIssue(undefined);
        }}
        onKeyDown={event => {
          if (event.key === "Enter") {
            event.preventDefault();
            keep(true);
          } else if (event.key === "Escape") {
            // Only the field: the canvas keeps its selection.
            event.preventDefault();
            event.stopPropagation();
            finish(true);
          }
        }}
        onBlur={() => {
          if (done.current) return;
          if (!keep(false)) finish(false);
        }}
      />
      {issue === undefined ? null : (
        <span className="nx-vars__rename-issue" id={said} role="status">
          {issue}
        </span>
      )}
    </span>
  );
}

/**
 * A colour's one swatch: its light value, split corner to corner with its
 * dark value at the bottom right where the two differ. An unwritten colour,
 * which the page does not carry, draws the empty swatch.
 */
function ColourSwatch({
  entry,
  token,
}: {
  entry: VariableEntry;
  token: SiteToken | undefined;
}): React.JSX.Element {
  const written = entry.row.written && token !== undefined;
  const light = written
    ? colourHexOf(token.values.light, undefined)
    : undefined;
  const dark =
    written && token.values.dark !== undefined
      ? colourHexOf(token.values.dark, undefined)
      : undefined;
  const split =
    light !== undefined &&
    dark !== undefined &&
    light.toLowerCase() !== dark.toLowerCase();
  return (
    <span
      className="nx-vars__swatch nx-vars__swatch--main"
      aria-hidden="true"
      data-split={split ? "" : undefined}
      style={{
        ...swatchStyle(light),
        ...(split ? { "--nx-swatch-dark": dark } : {}),
      }}
    />
  );
}

/**
 * The row's button, or while it is renamed in place, the name field that
 * takes its place.
 */
function RowNameOrField({
  renaming,
  onRenamed,
  onChange,
  ...row
}: React.ComponentProps<typeof RowTrigger> & {
  renaming: boolean;
  onRenamed: () => void;
  onChange: (tokens: SiteTokenSet) => void;
}): React.JSX.Element {
  const { entry, token, tokens, button } = row;
  if (!renaming || token === undefined) return <RowTrigger {...row} />;
  return (
    <RenameField
      entry={entry}
      token={token}
      tokens={tokens}
      onChange={onChange}
      onDone={onRenamed}
      row={button}
    />
  );
}

/** The editor's open change, a close leaving the remove step behind. */
function closingEndsRemove(
  setRemoving: (removing: boolean) => void,
  onOpenChange: (open: boolean) => void
): (open: boolean) => void {
  return open => {
    if (!open) setRemoving(false);
    onOpenChange(open);
  };
}

/**
 * Closing a row's editor for a control that sends the author elsewhere: the
 * editor closes without handing focus back to the row, which would take it
 * from the place the author was sent to.
 */
function useHandOff(onOpenChange: (open: boolean) => void): {
  close: () => void;
  onCloseAutoFocus: (event: Event) => void;
} {
  const handingOff = React.useRef(false);
  const close = React.useCallback(() => {
    handingOff.current = true;
    onOpenChange(false);
  }, [onOpenChange]);
  const onCloseAutoFocus = React.useCallback((event: Event) => {
    if (!handingOff.current) return;
    handingOff.current = false;
    event.preventDefault();
  }, []);
  return { close, onCloseAutoFocus };
}

/** The row's count in words, after its name and values, once it is read. */
function countWords(reach: VariableReach | undefined): string {
  return reach === undefined ? "" : `. ${variableCountWords(reach)}`;
}

/**
 * The row's name as it is read: its label, and its kind when another row is
 * shown under the same name.
 */
function shownName(entry: VariableEntry): string {
  return entry.kindWord === undefined
    ? entry.label
    : `${entry.label} · ${entry.kindWord}`;
}

/** The value a variable shows for the preview mode, falling back to light. */
function valueFor(token: SiteToken | undefined, mode: TokenMode): string {
  if (token === undefined) return "";
  return mode === "dark"
    ? (token.values.dark ?? token.values.light)
    : token.values.light;
}

/** The row's leading preview: a swatch, a type specimen, or a kind icon. */
function RowLead({
  entry,
  token,
  tokens,
  mode,
}: {
  entry: VariableEntry;
  token: SiteToken | undefined;
  tokens: SiteTokenSet;
  mode: TokenMode;
}): React.JSX.Element {
  const width = useCanvasWidth();
  const kind = entry.row.kind;
  if (kind === "color") return <ColourSwatch entry={entry} token={token} />;
  if (entry.row.name.startsWith("font-size.")) {
    return (
      <TypeSpecimen
        value={valueFor(token, mode)}
        stack={typeSizeFontStack(tokens, entry.row.identity, mode)}
        width={width}
      />
    );
  }
  // A radius draws one corner wearing it; a shadow, a small card in it.
  if (lengthFamilyOf(entry.row) === "radius") {
    return <RadiusCorner value={valueFor(token, mode)} width={width} />;
  }
  if (kind === "shadow") return <ShadowCard value={valueFor(token, mode)} />;
  const Icon = KIND_ICONS[kind];
  return (
    <span
      className="nx-vars__kind"
      aria-hidden="true"
      data-variable-icon={lengthFamilyOf(entry.row) ?? kind}
    >
      <Icon size={14} />
    </span>
  );
}

/**
 * A type size's "Aa", in the font text of that size is drawn in and at a
 * size in the same order as the type sizes: a fluid size is measured at the
 * canvas's width, so a fluid H1 previews larger than a smaller fixed H3.
 */
function TypeSpecimen({
  value,
  stack,
  width,
}: {
  value: string;
  stack: string | undefined;
  width: number;
}): React.JSX.Element {
  const family = usePanelFont(stack);
  // A value that cannot be measured draws at body size, as before.
  const px =
    previewTextPx(value, width, SPECIMEN_CURVE) ??
    previewTextPx("16px", width, SPECIMEN_CURVE);
  return (
    <span
      className="nx-vars__specimen"
      aria-hidden="true"
      style={{
        fontSize: `${String(px)}px`,
        ...(family === undefined ? {} : { fontFamily: family }),
      }}
    >
      Aa
    </span>
  );
}

const KIND_ICONS: Readonly<
  Record<TokenKind, React.ComponentType<{ size?: number }>>
> = {
  color: Hash,
  dimension: Ruler,
  fontFamily: Type,
  fontWeight: Bold,
  number: Hash,
  shadow: Hash,
  duration: Timer,
  custom: Braces,
};

/** The row's value: a colour's hex, or a chip for any other kind. */
function RowTail({
  entry,
  token,
  tokens,
  mode,
}: {
  entry: VariableEntry;
  token: SiteToken | undefined;
  tokens: SiteTokenSet;
  mode: TokenMode;
}): React.JSX.Element | null {
  const width = useCanvasWidth();
  if (token === undefined) return null;
  const own = valueFor(token, mode);
  if (entry.row.kind === "color") {
    return (
      <span className="nx-vars__hex" aria-hidden="true">
        {colourText(own, tokens, mode)}
      </span>
    );
  }
  // A Body or Headings font's own variable says what its role draws, as
  // the role's rows and the Fonts screen do, its value kept on hover.
  const role = roleVariableWords(tokens, entry.row.identity);
  const words = role ?? tailWords(entry, own);
  const chip = (
    <span
      className="nx-vars__chip"
      aria-hidden="true"
      // The whole value on hover when the chip says it in other words; the
      // row's name says it to a screen reader.
      title={role === undefined ? tailTitle(entry, own) : own}
    >
      {words}
    </span>
  );
  const group = variableGroupOf(entry.row);
  // A width draws a bar inside the screen's, at the canvas's width.
  if (group === "content") {
    const px = pxAtWidth(own, width);
    return (
      <span className="nx-vars__tail" aria-hidden="true">
        {px === undefined ? null : <ContentWidthBar px={px} screen={width} />}
        {chip}
      </span>
    );
  }
  if (group !== "spacing" || entry.row.kind !== "dimension") return chip;
  // A spacing draws a bar as long as its value, a fluid one to its largest.
  return (
    <span className="nx-vars__tail" aria-hidden="true">
      <SpacingBar value={own} width={width} />
      {chip}
    </span>
  );
}

/**
 * A colour's value as its row shows it: its hex for the mode shown, in
 * capitals as designers write it, or the value as written where it names
 * something no hex can say.
 */
function colourText(
  own: string,
  tokens: SiteTokenSet,
  mode: TokenMode
): string {
  return colourHexOf(own, tokens, mode)?.toUpperCase() ?? own;
}

/**
 * What the value chip says: a type size in px beside its line height
 * ("36 / 1.2", a fluid one by the sizes it reaches, "32 → 48 px / 1.17"), so
 * the type scale reads in one unit whatever each size is written in; a fluid
 * length's range ("Fluid · 16–20px"); a font size alone in px; the content
 * width in px, as the block panel's Boxed option measures it; or the value
 * in the picker's words. The value as written is the chip's tooltip.
 */
export function tailWords(entry: VariableEntry, own: string): string {
  const range = fluidRange(own);
  if (entry.lineHeight !== undefined) {
    // A fixed size is said in px here; a fluid one goes through the picker's
    // words, which read where the clamp actually comes to on small and large
    // screens, so the chip never says a bound it never reaches or turns a
    // shrinking size around.
    const size = range === undefined ? sizePx(own) : undefined;
    return size === undefined
      ? chipText(entry, own)
      : `${size} / ${bare(entry.lineHeight.value)}`;
  }
  if (range !== undefined) {
    return `Fluid · ${String(Math.round(range.minPx))}–${String(Math.round(range.maxPx))}px`;
  }
  if (lengthFamilyOf(entry.row) === "font-size") {
    const size = sizePx(own);
    if (size !== undefined) return `${size}px`;
  }
  if (variableGroupOf(entry.row) === "content") {
    const px = pxAtWidth(own, DESKTOP_PREVIEW_WIDTH);
    if (px !== undefined) return `${String(Math.round(px))}px`;
  }
  return chipText(entry, own);
}

/**
 * The value as written, for a hover, wherever `tailWords` says it in other
 * words ("Fluid · 16–20px", "18 / 1.5" for 1.125rem); nothing where the words
 * already are the value as written. The panel's chip and the style guide's
 * rows both take it from here, so neither loses the written value.
 */
export function tailTitle(
  entry: VariableEntry,
  own: string
): string | undefined {
  return tailWords(entry, own) === chipText(entry, own, "raw")
    ? undefined
    : own;
}

/**
 * "16 / 26" for a type size with its line height, or the value itself, in
 * the picker's words: "Fluid" for a length that changes with the page, whose
 * whole `clamp()` crowded the name out of the row. `raw` keeps the value as
 * written, to tell whether the words shortened it.
 */
function chipText(
  entry: VariableEntry,
  own: string,
  form: "words" | "raw" = "words"
): string {
  const text =
    form === "raw"
      ? own
      : variableValueText({
          name: entry.row.name,
          kind: entry.row.kind,
          value: own,
        });
  if (entry.lineHeight === undefined) return text;
  return `${bare(text)} / ${bare(entry.lineHeight.value)}`;
}

/** A fixed size's px as a number, as designers write a type scale. */
function sizePx(value: string): string | undefined {
  const px = lengthInPx(value);
  return px === undefined ? undefined : readableNumber(px);
}

/** A px value without its unit, as designers write a type scale. */
function bare(value: string): string {
  return value.trim().replace(/^(-?\d*\.?\d+)px$/, "$1");
}

/** The row's values in words, for the button's accessible name. */
function describe(
  entry: VariableEntry,
  token: SiteToken | undefined,
  tokens: SiteTokenSet,
  mode: TokenMode
): string {
  if (token === undefined) return "";
  // A colour row shows both its swatches, so both values are said whatever
  // the preview; every other row shows the preview mode's value, so that is
  // the one said, read through the same projection the row draws with.
  if (entry.row.kind === "color") {
    const dark = token.values.dark;
    return `, light ${token.values.light}, dark ${dark ?? "same as light"}`;
  }
  if (entry.lineHeight !== undefined) {
    const line = valueFor(tokens.tokens[entry.lineHeight.at], mode);
    return `, size ${valueFor(token, mode)}, line height ${line}`;
  }
  return `, ${valueFor(token, mode)}`;
}
