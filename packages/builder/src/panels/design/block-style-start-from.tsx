/**
 * "+ New <block> style" and the small editor it opens beside the panel: a
 * name, then "Start from:", every style the block type has, each drawn as
 * itself, and "Blank", with the type's default style chosen. "Create style"
 * makes the style through the host's write and opens it in the style editor.
 *
 * Keyboard: Enter or Space on the card opens the editor with focus in the
 * name; the arrow keys move between the starts, which are one group of
 * radio buttons; Enter in the name creates; Escape closes the editor and
 * hands focus back to the card.
 *
 * @module block-style-start-from
 * @experimental Settles with the Styles tab's Block styles.
 */

import {
  newId,
  type NamedClass,
  type NodeStyles,
  type SiteTokenSet,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import { Button, Input, Popover, PopoverTrigger } from "@nextlyhq/ui";
import { Plus, X } from "lucide-react";
import * as React from "react";

import { LookSpecimen } from "../../inspector/style-inspector/look-tiles-view";
import {
  BLOCK_STYLE_WORDS,
  blankStartWords,
  defaultForWords,
  newStyleWords,
} from "../../styles/block-style-actions";
import {
  newBlockStylePlan,
  type BlockStyleStart,
} from "../../styles/block-style-plans";

import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";

/** One style a new style can start from, as "Start from:" lists it. */
export interface StartChoice {
  /** Tells the choices apart: a style's key, or "blank". */
  readonly key: string;
  readonly name: string;
  readonly start: BlockStyleStart;
  /** The type's default style, chosen when the editor opens. */
  readonly starred: boolean;
  /** "Built in" or "Your own"; absent where it isn't known. */
  readonly kind: string | undefined;
  /** The style's values laid over the base; absent, the base alone. */
  readonly styles: NodeStyles | undefined;
}

export interface NewBlockStyleProps {
  readonly blockType: string;
  /** The block type's title: "Button". */
  readonly title: string;
  /** Every style of the type, in the order the tab lists them. */
  readonly choices: readonly StartChoice[];
  /** The type's base as the site draws it, which every choice is drawn on. */
  readonly base: NodeStyles | undefined;
  /** The site's styles, against which a name is checked as it is typed. */
  readonly library: readonly NamedClass[];
  readonly tokens: SiteTokenSet | undefined;
  readonly mode: TokenMode;
  /** Make the style: the refusal in words, or nothing once made and opened. */
  readonly onCreate: (
    name: string,
    start: BlockStyleStart
  ) => Promise<string | undefined>;
}

/** The choice no style stands behind: no values of its own. */
const BLANK_KEY = "blank";

/** The dashed card that ends a type's styles, and the editor it opens. */
export function NewBlockStyle(props: NewBlockStyleProps): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const card = React.useRef<HTMLButtonElement>(null);
  const words = newStyleWords(props.title);
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      {/* The editor opens beside the card, just outside the panel. */}
      <BesidePanelAnchor row={card} />
      <PopoverTrigger asChild>
        <button
          ref={card}
          type="button"
          className="nx-block-styles__card nx-block-styles__add"
        >
          <Plus aria-hidden="true" size={14} />
          <span>{words}</span>
        </button>
      </PopoverTrigger>
      <BesidePanelContent
        className="nx-vars-editor nx-block-styles__start"
        aria-label={words}
        // Focus goes to the name, which is what the author types first.
        onOpenAutoFocus={event => event.preventDefault()}
      >
        <StartFromForm {...props} onClose={() => setOpen(false)} />
      </BesidePanelContent>
    </Popover>
  );
}

/**
 * Why a typed name can't be the new style's, or nothing: asked of the same
 * plan the write runs, so the editor refuses exactly what the write would.
 * An empty name is not refused here: "Create style" waits for one.
 */
function typedRefusal(
  props: NewBlockStyleProps,
  name: string
): string | undefined {
  if (name.trim() === "") return undefined;
  const plan = newBlockStylePlan(
    props.library,
    props.blockType,
    name,
    props.title,
    { from: BLANK_KEY },
    newId
  );
  return plan.ok ? undefined : plan.reason;
}

/** The choices with Blank last, and the one the editor opens on. */
function choicesOf(props: NewBlockStyleProps): {
  readonly all: readonly StartChoice[];
  readonly first: string;
} {
  const all: StartChoice[] = [
    ...props.choices,
    {
      key: BLANK_KEY,
      name: BLOCK_STYLE_WORDS.blank,
      start: { from: BLANK_KEY },
      starred: false,
      kind: blankStartWords(props.title),
      styles: undefined,
    },
  ];
  const first = all.find(choice => choice.starred) ?? all[0];
  return { all, first: first?.key ?? BLANK_KEY };
}

/** The editor's name, starts and buttons, fresh each time it opens. */
function StartFromForm(
  props: NewBlockStyleProps & { readonly onClose: () => void }
): React.JSX.Element {
  const { all, first } = choicesOf(props);
  const [name, setName] = React.useState("");
  const [picked, setPicked] = React.useState(first);
  // A start that left the site while the editor was open (an undo, another
  // tab's removal) is no longer offered: the default is chosen again, and
  // shown chosen, rather than a start the author can't see.
  const chosen = all.some(choice => choice.key === picked) ? picked : first;
  const [refusal, setRefusal] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  const nameId = React.useId();
  const issueId = React.useId();
  const legendId = React.useId();
  const group = React.useId();
  React.useEffect(() => input.current?.focus(), []);
  const issue = refusal ?? typedRefusal(props, name) ?? null;
  const start = all.find(choice => choice.key === chosen)?.start;
  const create = async (): Promise<void> => {
    if (busy || name.trim() === "" || issue !== null || start === undefined) {
      return;
    }
    setBusy(true);
    try {
      const refused = await props.onCreate(name, start);
      if (refused === undefined) props.onClose();
      else setRefusal(refused);
    } catch {
      // A write that failed rather than refused is said as one that could
      // not be stored, and the editor stays open to try again.
      setRefusal(BLOCK_STYLE_WORDS.notSaved);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="nx-vars-editor__body nx-block-styles__start-body"
      onSubmit={event => {
        event.preventDefault();
        void create();
      }}
    >
      <div className="nx-block-styles__start-head">
        <p className="nx-vars-editor__label nx-block-styles__start-title">
          {newStyleWords(props.title)}
        </p>
        <button
          type="button"
          className="nx-vars__icon-button"
          aria-label={BLOCK_STYLE_WORDS.close}
          onClick={props.onClose}
        >
          <X aria-hidden="true" size={14} />
        </button>
      </div>
      <div className="nx-vars-editor__field">
        <label className="nx-vars-editor__label" htmlFor={nameId}>
          {BLOCK_STYLE_WORDS.name}
        </label>
        <Input
          ref={input}
          id={nameId}
          value={name}
          placeholder={BLOCK_STYLE_WORDS.namePlaceholder}
          aria-invalid={issue === null ? undefined : true}
          aria-describedby={issue === null ? undefined : issueId}
          readOnly={busy}
          onChange={event => {
            setName(event.target.value);
            setRefusal(null);
          }}
        />
        {issue === null ? null : (
          <p className="nx-vars-editor__issue" id={issueId} role="alert">
            {issue}
          </p>
        )}
      </div>
      <fieldset
        className="nx-block-styles__start-from"
        aria-labelledby={legendId}
      >
        <legend id={legendId} className="nx-vars-editor__label">
          {BLOCK_STYLE_WORDS.startFrom}
        </legend>
        {all.map(choice => (
          <StartOption
            key={choice.key}
            choice={choice}
            blockTitle={props.title}
            group={group}
            checked={choice.key === chosen}
            onChoose={() => {
              setPicked(choice.key);
              // A refusal was for the start given; another may be made.
              setRefusal(null);
            }}
            blockType={props.blockType}
            base={props.base}
            tokens={props.tokens}
            mode={props.mode}
          />
        ))}
      </fieldset>
      <div className="nx-vars-editor__actions">
        {/* The outline button at Create's height, as every builder
            popup's Cancel is. */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onClose}
        >
          {BLOCK_STYLE_WORDS.cancel}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={busy || name.trim() === "" || issue !== null}
        >
          {BLOCK_STYLE_WORDS.create}
        </Button>
      </div>
    </form>
  );
}

/** One start: its radio, the style drawn on the block, its name and kind. */
function StartOption({
  choice,
  blockTitle,
  group,
  checked,
  onChoose,
  blockType,
  base,
  tokens,
  mode,
}: {
  readonly choice: StartChoice;
  /** The block type's title: "Button". */
  readonly blockTitle: string;
  readonly group: string;
  readonly checked: boolean;
  readonly onChoose: () => void;
  readonly blockType: string;
  readonly base: NodeStyles | undefined;
  readonly tokens: SiteTokenSet | undefined;
  readonly mode: TokenMode;
}): React.JSX.Element {
  const nameId = React.useId();
  const badgeId = React.useId();
  const kindId = React.useId();
  const described = [
    choice.starred ? badgeId : "",
    choice.kind === undefined ? "" : kindId,
  ]
    .filter(id => id !== "")
    .join(" ");
  return (
    <label
      className="nx-block-styles__start-option"
      data-checked={checked ? "" : undefined}
    >
      {/* Named by its name alone, described by its badge and kind: the drawn
          sample's words are for sight only. */}
      <input
        type="radio"
        className="nx-block-styles__start-radio"
        name={group}
        value={choice.key}
        checked={checked}
        onChange={onChoose}
        aria-labelledby={nameId}
        aria-describedby={described === "" ? undefined : described}
      />
      <span className="nx-block-styles__preview" aria-hidden="true">
        <LookSpecimen
          blockType={blockType}
          base={base}
          styles={choice.styles}
          tokens={tokens}
          mode={mode}
        />
      </span>
      <span className="nx-block-styles__start-words">
        <span className="nx-block-styles__start-name">
          <span id={nameId}>{choice.name}</span>
          {choice.starred ? (
            <span className="nx-block-styles__badge" id={badgeId}>
              {`★ ${defaultForWords(blockTitle)}`}
            </span>
          ) : null}
        </span>
        {choice.kind === undefined ? null : (
          <span className="nx-block-styles__start-kind" id={kindId}>
            {choice.kind}
          </span>
        )}
      </span>
    </label>
  );
}
