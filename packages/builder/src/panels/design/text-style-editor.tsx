"use client";

/**
 * A text style's parts, in the popup its row in Text → "Text styles" opens,
 * top to bottom: its Name; a live sample of the style at Desktop, Tablet
 * and Mobile; its Font (Design's font picker); its Size, one device at a
 * time through a Desktop / Tablet / Mobile switch (a type size, a typed
 * size or a fluid one); its Line height and Letter spacing (`em` unless
 * another unit is typed); its Weight (the font's own weights first); and
 * its Case as four buttons. A text style holds no color. Every part but
 * the font and the case can follow a variable, picked from the variables
 * that fit it, or hold a plain value.
 *
 * A device with no size of its own says what it draws: "Same as Desktop
 * (13)", or the nearest wider device's size where that one has its own, as
 * the page's rules cascade. Typing gives it its own; clearing the field
 * gives it up, and it follows again.
 *
 * Each change is one address-level change to the style's styles, handed to
 * the host, which stores it and keeps it as one step of undo; the fields
 * and the sample show it at once, before the store reads back.
 *
 * @module text-style-editor
 */
import {
  isTokenRef,
  tokenRef,
  DEFAULT_FLUID_RANGE,
  fluidValue,
  type FluidRangeWidths,
  type FluidSizes,
  type NodeStyles,
  type SiteTokenSet,
  type StyleLeaf,
  type StyleValue,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import {
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import * as React from "react";

import { CanvasTokenModeProvider } from "../../canvas/prefers-dark";
import {
  sameAsDevice,
  TEXT_STYLE_EDITOR_WORDS as WORDS,
  TEXT_STYLE_FROM_BLOCK_WORDS,
} from "../../glossary/editor-words";
import { SegmentChoices } from "../../inspector/segment-choices";
import { propertyVariableLeaf } from "../../inspector/style-inspector/style-value-fields";
import type { SampleRender } from "../../specimen/sample-document";
import { TextStyleSample } from "../../specimen/text-style-sample";
import {
  sharedStyleChange,
  type SharedStyleChange,
} from "../../styles/shared-style-target";
import { lineHeightFromText } from "../../styles/style-folded";

import { FontWeightItems } from "./font-choice-menu";
import { FontChoicesContext, FontFamilyField } from "./font-family-field";
import { NAMED_WEIGHTS, weightName, weightsDrawn } from "./font-library";
import { firstFamily } from "./site-font-roles-model";
import { pairWords, valueText } from "./site-text-rows";
import {
  followedSize,
  LETTER_SPACING_UNITS,
  letterSpacingParts,
  letterSpacingValue,
  partAddress,
  partAt,
  TEXT_STYLE_BASE,
  TEXT_STYLE_CASES,
  type TextStyleDevice,
  type TextStyleTier,
} from "./text-style-parts";
import { fluidRangeOf, setFluidRange } from "./tokens-studio";
import { VariableChip, VariableChoice } from "./variable-choice";
import {
  CommitInput,
  LineHeightInput,
  SizeModes,
  useDraft,
  type MadeFixedHolder,
} from "./variable-value-controls";

/** What a text style's sample is drawn from: the canvas's own inputs. */
export interface TextStyleSampleSource {
  /** The canvas's render inputs, which the sample compiles from. */
  readonly inputs: SampleRender;
  /** The canvas root, whose frame each device's sample is drawn like. */
  readonly canvasRoot?: HTMLElement | null | undefined;
}

/** A block on the open page wearing the text style, by its Layers name. */
export interface TextStyleWearer {
  readonly id: string;
  readonly name: string;
}

/** What the editor is handed. */
export interface TextStyleEditorProps {
  /** The style's id in the site's library, which its sample wears. */
  readonly id: string;
  /** The style's name, for the fields' names. */
  readonly name: string;
  /**
   * The style is still being made, and is made of what its fields show: an
   * emptied name or part is taken away rather than put back, and a refused
   * part stays refused until it is corrected, whatever else is changed.
   */
  readonly making?: boolean | undefined;
  /** What its empty name field shows, for one still being made. */
  readonly namePlaceholder?: string | undefined;
  /** Its styles as the edits on their way leave them. */
  readonly styles: NodeStyles;
  readonly tokens: SiteTokenSet | undefined;
  /** The mode the panel reads a variable's value in. */
  readonly mode?: TokenMode | undefined;
  readonly devices: readonly TextStyleDevice[];
  /**
   * Every width tier the site's sheet writes, in cascade order, which says
   * what a device with no size of its own draws. Absent, the devices'.
   */
  readonly tiers?: readonly TextStyleTier[] | undefined;
  /** Rename the style: the refusal in words, or nothing. Absent: shown only. */
  readonly onRename?:
    | ((name: string) => Promise<string | undefined>)
    | undefined;
  /**
   * What the sample is drawn from. Absent, there is no canvas to draw it
   * like, and no sample is drawn.
   */
  readonly sample?: TextStyleSampleSource | undefined;
  /** Why its parts can't be changed (a lock, a role), or `undefined`. */
  readonly heldBy: string | undefined;
  /** Store one change to its styles: the refusal in words, or nothing. */
  readonly write: (change: SharedStyleChange) => Promise<string | undefined>;
  /** Change the site's variables, for the fluid range "Fluid…" sets. */
  readonly onTokens?: ((tokens: SiteTokenSet) => void) | undefined;
  /** The two sizes each device's size was made fluid from, where it was. */
  readonly fluidSizes?: Readonly<Record<string, FluidSizes>> | undefined;
  /**
   * Store a size made fluid with the two sizes it was made from, as one
   * change, so a change of the site's fluid range can make it again: the
   * refusal in words, or nothing. Absent, only the size is written.
   */
  readonly onFluid?:
    | ((
        device: string,
        sizes: FluidSizes,
        value: string
      ) => Promise<string | undefined>)
    | undefined;
  /**
   * The blocks on the open page wearing it, listed on request, and the
   * selection of one. Absent where no page is open: nothing is offered.
   */
  readonly wearers?:
    | {
        readonly blocks: readonly TextStyleWearer[];
        readonly onSelect: (nodeId: string) => void;
      }
    | undefined;
}

/**
 * The leaf each part's variables are offered for, from the one reading the
 * style panel uses: line height and weight are unions, so each takes the
 * folded leaf over its forms, not none.
 */
const LEAVES = {
  fontSize: propertyVariableLeaf("fontSize"),
  lineHeight: propertyVariableLeaf("lineHeight"),
  fontWeight: propertyVariableLeaf("fontWeight"),
  letterSpacing: propertyVariableLeaf("letterSpacing"),
} as const;

/** A plain value as a field shows it. */
function plain(value: StyleValue | undefined): string {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "";
}

/** A part as its refusal is kept: the size's on each device apart. */
function partKey(breakpoint: string, property: string): string {
  return `${breakpoint} ${property}`;
}

/**
 * What the editor says was refused. A stored style's says the last answer
 * only, and any later change ends it. One still being made keeps each part's
 * own until that part is corrected, since it is made of what its fields show.
 */
function useRefusals(making: boolean): {
  readonly said: string | null;
  /** The id a refused part's field points at, while one is being made. */
  readonly refusedBy: (part: string) => string | undefined;
  readonly saidId: string;
  /** A part's answer: the refusal in words, or nothing. */
  readonly answer: (part: string, words: string | undefined) => void;
} {
  const saidId = React.useId();
  const [refusals, setRefusals] = React.useState<ReadonlyMap<string, string>>(
    () => new Map()
  );
  return {
    said:
      refusals.size === 0 ? null : [...new Set(refusals.values())].join(" "),
    refusedBy: part => (making && refusals.has(part) ? saidId : undefined),
    saidId,
    answer: (part, words) =>
      setRefusals(was => {
        if (words === undefined && was.size === 0) return was;
        const next = new Map(making ? was : []);
        if (words === undefined) next.delete(part);
        else next.set(part, words);
        return next;
      }),
  };
}

/** The text style's parts. */
export function TextStyleEditor(
  props: TextStyleEditorProps
): React.JSX.Element {
  const making = props.making === true;
  const refusals = useRefusals(making);
  const readOnly = props.heldBy !== undefined;
  /** Store a value at one device, or clear it with `null`. */
  const set = (
    breakpoint: string,
    property: string,
    value: StyleValue | null
  ): void => {
    if (readOnly) return;
    void props
      .write(sharedStyleChange(partAddress(breakpoint, property), value))
      .then(answer => refusals.answer(partKey(breakpoint, property), answer));
  };
  const base = (property: string): string => partKey(TEXT_STYLE_BASE, property);
  const at = (property: string): StyleValue | undefined =>
    partAt(props.styles, TEXT_STYLE_BASE, property);
  const tiers = props.tiers ?? tiersOf(props.devices);
  const sizeWords = (value: StyleValue | undefined): string =>
    pairWords(
      valueText(value, props.tokens ?? { tokens: [] }, props.mode ?? "light"),
      undefined
    );
  return (
    <div
      className="nx-vars-editor__body nx-text-styles__editor"
      spellCheck={false}
    >
      <NamePart
        name={props.name}
        placeholder={props.namePlaceholder}
        mayBeEmptied={making}
        readOnly={readOnly || props.onRename === undefined}
        onRename={name =>
          (props.onRename?.(name) ?? Promise.resolve(undefined)).then(answer =>
            refusals.answer("name", answer)
          )
        }
      />
      {props.heldBy === undefined ? null : (
        <p className="nx-inspector__note">{props.heldBy}</p>
      )}
      {props.sample === undefined ? null : (
        <DeviceSamples
          id={props.id}
          name={props.name}
          styles={props.styles}
          devices={props.devices}
          tiers={tiers}
          source={props.sample}
          sizeWords={sizeWords}
        />
      )}
      <FontPart
        value={at("fontFamily")}
        tokens={props.tokens}
        mode={props.mode ?? "light"}
        readOnly={readOnly}
        onValue={value => set(TEXT_STYLE_BASE, "fontFamily", value)}
      />
      <SizeParts
        props={props}
        tiers={tiers}
        readOnly={readOnly}
        set={set}
        sizeWords={sizeWords}
        refusedBy={device => refusals.refusedBy(partKey(device, "fontSize"))}
        onAnswer={(device, words) =>
          refusals.answer(partKey(device, "fontSize"), words)
        }
      />
      <div className="nx-text-styles__pair">
        <VariablePart
          label={WORDS.lineHeight}
          leaf={LEAVES.lineHeight}
          value={at("lineHeight")}
          tokens={props.tokens}
          readOnly={readOnly}
          onValue={value => set(TEXT_STYLE_BASE, "lineHeight", value)}
          onClear={() => set(TEXT_STYLE_BASE, "lineHeight", null)}
        >
          <LineHeightInput
            label={WORDS.lineHeight}
            value={plain(at("lineHeight"))}
            readOnly={readOnly}
            refusedBy={refusals.refusedBy(base("lineHeight"))}
            onEmptied={
              making
                ? () => set(TEXT_STYLE_BASE, "lineHeight", null)
                : undefined
            }
            onCommit={text => {
              const typed = lineHeightFromText(text);
              if (typeof typed === "string" || typeof typed === "number") {
                set(TEXT_STYLE_BASE, "lineHeight", typed);
              }
            }}
          />
        </VariablePart>
        <VariablePart
          label={WORDS.letterSpacing}
          leaf={LEAVES.letterSpacing}
          value={at("letterSpacing")}
          tokens={props.tokens}
          readOnly={readOnly}
          onValue={value => set(TEXT_STYLE_BASE, "letterSpacing", value)}
          onClear={() => set(TEXT_STYLE_BASE, "letterSpacing", null)}
        >
          <SpacingPart
            value={at("letterSpacing")}
            readOnly={readOnly}
            onValue={value => set(TEXT_STYLE_BASE, "letterSpacing", value)}
            refusedBy={refusals.refusedBy(base("letterSpacing"))}
            onRefused={words => refusals.answer(base("letterSpacing"), words)}
            onEmptied={
              making
                ? () => set(TEXT_STYLE_BASE, "letterSpacing", null)
                : undefined
            }
          />
        </VariablePart>
      </div>
      <VariablePart
        label={WORDS.weight}
        leaf={LEAVES.fontWeight}
        value={at("fontWeight")}
        tokens={props.tokens}
        readOnly={readOnly}
        onValue={value => set(TEXT_STYLE_BASE, "fontWeight", value)}
        onClear={() => set(TEXT_STYLE_BASE, "fontWeight", null)}
      >
        <WeightPart
          value={at("fontWeight")}
          font={at("fontFamily")}
          tokens={props.tokens}
          mode={props.mode ?? "light"}
          readOnly={readOnly}
          onValue={value => set(TEXT_STYLE_BASE, "fontWeight", value)}
        />
      </VariablePart>
      <CasePart
        value={at("textTransform")}
        readOnly={readOnly}
        onValue={value => set(TEXT_STYLE_BASE, "textTransform", value)}
      />
      {props.wearers === undefined ? null : (
        <WearersPart name={props.name} {...props.wearers} />
      )}
      {refusals.said === null ? null : (
        <p className="nx-vars-editor__issue" id={refusals.saidId} role="alert">
          {refusals.said}
        </p>
      )}
    </div>
  );
}

/**
 * "Show blocks that use it": the blocks on the open page wearing the style,
 * by name, each selecting its block; a line saying none do where none do.
 */
function WearersPart({
  name,
  blocks,
  onSelect,
}: {
  name: string;
  blocks: readonly TextStyleWearer[];
  onSelect: (nodeId: string) => void;
}): React.JSX.Element {
  const [shown, setShown] = React.useState(false);
  const listId = React.useId();
  return (
    <div className="nx-vars-editor__field nx-text-styles__wearers">
      <button
        type="button"
        className="nx-text-styles__wearers-toggle"
        aria-expanded={shown}
        {...(shown ? { "aria-controls": listId } : {})}
        onClick={() => setShown(open => !open)}
      >
        {TEXT_STYLE_FROM_BLOCK_WORDS.showBlocks}
      </button>
      {!shown ? null : blocks.length === 0 ? (
        <p className="nx-inspector__note" id={listId}>
          {TEXT_STYLE_FROM_BLOCK_WORDS.noBlocks}
        </p>
      ) : (
        <ul
          className="nx-text-styles__wearers-list"
          id={listId}
          aria-label={TEXT_STYLE_FROM_BLOCK_WORDS.listOf(name)}
        >
          {blocks.map(block => (
            <li key={block.id}>
              <button
                type="button"
                className="nx-text-styles__wearer"
                onClick={() => onSelect(block.id)}
              >
                {block.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The devices as the tiers they stand for, where no tiers are handed in. */
function tiersOf(devices: readonly TextStyleDevice[]): TextStyleTier[] {
  return devices.map(device => ({
    id: device.id,
    label: device.label,
    maxWidth: device.id === TEXT_STYLE_BASE ? undefined : device.preview,
  }));
}

/** The style's name, renamed when the field is left or Enter is pressed. */
function NamePart({
  name,
  placeholder,
  mayBeEmptied,
  readOnly,
  onRename,
}: {
  name: string;
  placeholder: string | undefined;
  /** Emptied, it has no name; otherwise it keeps the one it had. */
  mayBeEmptied: boolean;
  readOnly: boolean;
  /** Rename it; settled once the store has answered. */
  onRename: (name: string) => Promise<void>;
}): React.JSX.Element {
  const id = React.useId();
  const [draft, setDraft] = useDraft(name);
  // The name on its way, so Enter and then leaving the field rename once;
  // let go once the store answers, so a refused name can be tried again
  // and an undone one typed again.
  const sent = React.useRef<string | null>(null);
  const commit = (typed: string): void => {
    const next = typed.trim();
    const kept = next === "" && !mayBeEmptied;
    if (readOnly || kept || next === name) {
      setDraft(name);
      return;
    }
    if (next === sent.current) return;
    sent.current = next;
    void onRename(next).finally(() => {
      if (sent.current === next) sent.current = null;
    });
  };
  return (
    <div className="nx-vars-editor__field">
      <label className="nx-vars-editor__label" htmlFor={id}>
        {WORDS.name}
      </label>
      <Input
        id={id}
        autoComplete="off"
        value={draft}
        readOnly={readOnly}
        placeholder={placeholder}
        onChange={event => setDraft(event.currentTarget.value)}
        onBlur={event => commit(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === "Enter") commit(event.currentTarget.value);
        }}
      />
    </div>
  );
}

/**
 * The live sample: the style at each device's width, Desktop, Tablet and
 * Mobile, each line named with the device and the size it draws there,
 * drawn from the styles being edited, so it follows each change at once.
 */
function DeviceSamples({
  id,
  name,
  styles,
  devices,
  tiers,
  source,
  sizeWords,
}: {
  id: string;
  name: string;
  styles: NodeStyles;
  devices: readonly TextStyleDevice[];
  tiers: readonly TextStyleTier[];
  source: TextStyleSampleSource;
  sizeWords: (value: StyleValue | undefined) => string;
}): React.JSX.Element {
  return (
    <section
      className="nx-text-styles__sample"
      aria-label={`Sample of ${name} on each device`}
      data-text-style-sample=""
    >
      <span className="nx-vars-editor__label" aria-hidden="true">
        {WORDS.sample}
      </span>
      {devices.map(device => {
        const followed = followedSize(styles, tiers, device.id);
        const size = sizeWords(
          followed?.value ?? partAt(styles, device.id, "fontSize")
        );
        const caption = [
          device.label,
          size,
          followed === undefined ? "" : `same as ${followed.from.label}`,
        ]
          .filter(part => part !== "")
          .join(" · ");
        return (
          <div
            key={device.id}
            className="nx-text-styles__sample-line"
            data-sample-device={device.id}
          >
            <span className="nx-text-styles__sample-caption">{caption}</span>
            <TextStyleSample
              name={`${name} on ${device.label}`}
              id={id}
              styles={styles}
              width={device.preview}
              inputs={source.inputs}
              canvasRoot={source.canvasRoot}
            />
          </div>
        );
      })}
    </section>
  );
}

/**
 * Size, one device at a time: the Desktop / Tablet / Mobile switch, then the
 * chosen device's size. A device with no size of its own says what it
 * draws in its empty field; clearing a device's own size gives it up.
 */
function SizeParts({
  props,
  tiers,
  readOnly,
  set,
  sizeWords,
  refusedBy,
  onAnswer,
}: {
  props: TextStyleEditorProps;
  tiers: readonly TextStyleTier[];
  readOnly: boolean;
  set: (breakpoint: string, property: string, value: StyleValue | null) => void;
  sizeWords: (value: StyleValue | undefined) => string;
  /** The id of the reason, while a device's size is refused. */
  refusedBy: (device: string) => string | undefined;
  /** A device's size was answered: the refusal in words, or nothing. */
  onAnswer: (device: string, words: string | undefined) => void;
}): React.JSX.Element | null {
  const labelId = React.useId();
  const first = props.devices[0];
  const [chosen, choose] = React.useState(first?.id ?? TEXT_STYLE_BASE);
  // What each device's Fixed replaced, kept here rather than in its size
  // editor, which a switch to another device unmounts: back on the device,
  // Fluid still brings back the two sizes it had.
  const remembered = React.useRef(new Map<string, MadeFixedHolder>());
  const rememberedOn = (id: string): MadeFixedHolder => {
    const kept = remembered.current.get(id);
    if (kept !== undefined) return kept;
    const made: MadeFixedHolder = { current: undefined };
    remembered.current.set(id, made);
    return made;
  };
  const device =
    props.devices.find(each => each.id === chosen) ?? props.devices[0];
  if (device === undefined) return null;
  const followed = followedSize(props.styles, tiers, device.id);
  return (
    <div className="nx-vars-editor__field nx-text-styles__sizes">
      <div className="nx-text-styles__sizes-head">
        <span className="nx-vars-editor__label" id={labelId}>
          {WORDS.size}
        </span>
        {/* The switch moves read-only too, so each device's size is read. */}
        <SegmentChoices
          options={props.devices.map(each => each.id)}
          on={device.id}
          labels={Object.fromEntries(
            props.devices.map(each => [each.id, each.label])
          )}
          labelId={labelId}
          onChoose={next => {
            choose(next);
            // The field goes, and what it was refused for goes with it.
            if (props.making === true) onAnswer(device.id, undefined);
          }}
        />
      </div>
      <SizePart
        key={device.id}
        device={device}
        making={props.making === true}
        refusedBy={refusedBy(device.id)}
        value={partAt(props.styles, device.id, "fontSize")}
        placeholder={
          followed === undefined
            ? undefined
            : sameAsDevice(followed.from.label, sizeWords(followed.value))
        }
        tokens={props.tokens}
        readOnly={readOnly}
        onValue={value => set(device.id, "fontSize", value)}
        onClear={() => set(device.id, "fontSize", null)}
        onTokens={props.onTokens}
        made={props.fluidSizes?.[device.id]}
        remembered={rememberedOn(device.id)}
        onFluid={
          props.onFluid === undefined || readOnly
            ? undefined
            : (sizes, value) =>
                void props
                  .onFluid?.(device.id, sizes, value)
                  .then(answer => onAnswer(device.id, answer))
        }
      />
    </div>
  );
}

/**
 * One part that may follow a variable: the variable's chip, with Unlink,
 * while it follows one, else the plain field with the list of variables
 * that fit beside it.
 */
function VariablePart({
  label,
  labelHidden = false,
  leaf,
  value,
  tokens,
  readOnly,
  onValue,
  onClear,
  children,
}: {
  label: string;
  /** Said to assistive technology but not drawn, under a heading that says it. */
  labelHidden?: boolean;
  leaf: StyleLeaf | undefined;
  value: StyleValue | undefined;
  tokens: SiteTokenSet | undefined;
  readOnly: boolean;
  onValue: (value: StyleValue) => void;
  /**
   * Take the part's value away, so the style writes none for it: an emptied
   * field writes nothing, so this is the way back. Absent: not offered.
   */
  onClear?: (() => void) | undefined;
  children: React.ReactNode;
}): React.JSX.Element {
  const labelId = React.useId();
  const held = isTokenRef(value) ? value.$token : undefined;
  // A scaled reference's multiplier ("half of Display"), kept when another
  // variable is picked and when the part is unlinked, so the value written is
  // the one the page draws rather than the variable's own.
  const times = isTokenRef(value) ? value.times : undefined;
  return (
    <div className="nx-vars-editor__field nx-text-styles__part">
      <span
        className={labelHidden ? "nx-sr-only" : "nx-vars-editor__label"}
        id={labelId}
      >
        {label}
      </span>
      <div className="nx-text-styles__value">
        {held !== undefined && leaf !== undefined ? (
          <VariableChip
            leaf={leaf}
            tokens={tokens}
            identity={held}
            times={times}
            label={label}
            labelledBy={labelId}
            onPick={identity => onValue(tokenRef(identity, times))}
            onUnlink={onValue}
          />
        ) : (
          children
        )}
        {readOnly || leaf === undefined || held !== undefined ? null : (
          <VariableChoice
            leaf={leaf}
            tokens={tokens}
            current={held}
            label={label}
            onPick={identity => onValue(tokenRef(identity))}
          />
        )}
      </div>
      {readOnly || onClear === undefined || value === undefined ? null : (
        <ResetPart label={`Reset ${label}`} onClear={onClear} />
      )}
    </div>
  );
}

/** "Reset" beside a part holding a value, which takes it away. */
function ResetPart({
  label,
  onClear,
}: {
  label: string;
  onClear: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="nx-style-inspector__breakpoint-action"
      aria-label={label}
      onClick={onClear}
    >
      Reset
    </button>
  );
}

/**
 * The font, from Design's font picker: the site's own fonts named with the
 * font each is ("Body font (Inter)"), the families it loads, then the
 * system's, each drawn in itself, and "Manage fonts…" last.
 */
function FontPart({
  value,
  tokens,
  mode,
  readOnly,
  onValue,
}: {
  value: StyleValue | undefined;
  tokens: SiteTokenSet | undefined;
  /** The mode the panel previews in, which a font variable is read in. */
  mode: TokenMode;
  readOnly: boolean;
  onValue: (value: StyleValue) => void;
}): React.JSX.Element {
  const fonts = React.useContext(FontChoicesContext);
  const id = React.useId();
  const labelId = React.useId();
  return (
    <div className="nx-vars-editor__field nx-text-styles__part">
      <span className="nx-vars-editor__label" id={labelId}>
        {WORDS.font}
      </span>
      {readOnly ? (
        <CommitInput
          id={id}
          label={WORDS.font}
          value={fontWords(value, tokens, mode)}
          readOnly
          onCommit={() => undefined}
        />
      ) : (
        // The picker reads a font variable in the mode the panel previews,
        // as the sample draws it, so Unlink keeps the family on screen.
        <CanvasTokenModeProvider value={mode}>
          <FontFamilyField
            id={id}
            labelledBy={labelId}
            stored={value}
            tokens={tokens}
            faces={fonts?.faces}
            fromCode={fonts?.fromCode ?? []}
            onCommit={next => {
              if (next !== null) onValue(next);
            }}
            {...(fonts?.onManageFonts === undefined
              ? {}
              : { onManageFonts: fonts.onManageFonts })}
          />
        </CanvasTokenModeProvider>
      )}
    </div>
  );
}

/** A stored font in words, for a style shown but not changed. */
function fontWords(
  value: StyleValue | undefined,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode
): string {
  if (value === undefined) return "";
  return isTokenRef(value)
    ? (valueText(value, tokens ?? { tokens: [] }, mode) ?? value.$token)
    : plain(value);
}

/**
 * The stored sizes, only while they still make the size: one typed since is
 * the author's, and "Fluid…" starts from it as it reads.
 */
function sizesStillMaking(
  made: FluidSizes | undefined,
  range: FluidRangeWidths | undefined,
  size: string
): FluidSizes | undefined {
  if (made === undefined || range === undefined) return undefined;
  return fluidValue(made, range) === size ? made : undefined;
}

/** One device's size: a type size, a typed size, or a fluid one. */
function SizePart({
  device,
  making,
  refusedBy,
  value,
  placeholder,
  tokens,
  readOnly,
  onValue,
  onClear,
  onTokens,
  made,
  remembered,
  onFluid,
}: {
  device: TextStyleDevice;
  /** The style is still being made, so any device's size can be taken away. */
  making: boolean;
  /** The id of the reason, while the size typed is refused. */
  refusedBy: string | undefined;
  value: StyleValue | undefined;
  /** What the empty field says the device draws: "Same as Desktop (13)". */
  placeholder: string | undefined;
  tokens: SiteTokenSet | undefined;
  readOnly: boolean;
  onValue: (value: StyleValue) => void;
  /** Take the device's own size away, so it follows Desktop's again. */
  onClear: () => void;
  onTokens: ((tokens: SiteTokenSet) => void) | undefined;
  /** The two sizes the size was made fluid from, where it was. */
  made: FluidSizes | undefined;
  /** Where this device's Fixed keeps what it replaced, past a device switch. */
  remembered: MadeFixedHolder;
  /** Store a size made fluid with its two sizes; absent, the size alone. */
  onFluid: ((sizes: FluidSizes, value: string) => void) | undefined;
}): React.JSX.Element {
  const range = tokens === undefined ? undefined : fluidRangeOf(tokens);
  const size = plain(value);
  const sizes = sizesStillMaking(made, range, size);
  // The screen sizes a fluid size grows between: the site's, once read (the
  // field is read-only until then).
  const grownBetween = range ?? DEFAULT_FLUID_RANGE;
  // A device other than Desktop holding a size of its own can give it up,
  // by Reset or by clearing its field, and follows again.
  const own = !readOnly && device.id !== TEXT_STYLE_BASE && value !== undefined;
  const label = `Size on ${device.label}`;
  // The size field emptied and left: the field itself writes nothing for an
  // empty value, so it is read here, before the field puts its value back.
  // Where the style is still being made, Desktop's size goes too, and so does
  // what an emptied field was refused for.
  const cleared = (event: React.SyntheticEvent): void => {
    const field = event.target as HTMLInputElement;
    const clears = own || (making && !readOnly);
    if (!clears || field.tagName !== "INPUT" || field.value.trim() !== "") {
      return;
    }
    if (field.labels?.[0]?.textContent !== label) return;
    onClear();
  };
  return (
    <div
      className="nx-text-styles__device-size"
      onBlurCapture={cleared}
      onKeyDownCapture={event => {
        if (event.key === "Enter") cleared(event);
      }}
    >
      <VariablePart
        label={label}
        labelHidden
        leaf={LEAVES.fontSize}
        value={value}
        tokens={tokens}
        readOnly={readOnly}
        onValue={onValue}
      >
        {/* Fixed or Fluid, as every size editor reads: a fluid size is
            its two sizes and the sentence they make, never its code. */}
        <SizeModes
          heading={device.label}
          remembered={remembered}
          label={label}
          value={size}
          placeholder={placeholder}
          // While the site's variables are still being read there is no
          // range to grow between, so nothing is written until there is.
          readOnly={readOnly || tokens === undefined}
          refusedBy={refusedBy}
          // An empty one, put back as it was, is no size rather than a value.
          onCommit={next => {
            if (next === "") onClear();
            else onValue(next);
          }}
          css={`
            font-size: ${size};
          `}
          fluid={{
            sizes,
            value: size,
            range: grownBetween,
            onFluid: next => {
              const fluid = fluidValue(next, grownBetween);
              if (onFluid === undefined) onValue(fluid);
              else onFluid(next, fluid);
            },
            // Offered only where the site's variables can be changed.
            ...(tokens === undefined || onTokens === undefined
              ? {}
              : {
                  onRange: (next: FluidRangeWidths) =>
                    onTokens(setFluidRange(tokens, next)),
                }),
          }}
        />
      </VariablePart>
      {own ? (
        <ResetPart
          label={`Reset the size on ${device.label}`}
          onClear={onClear}
        />
      ) : null}
    </div>
  );
}

/** The select key of a part the style leaves unset, apart from every value. */
const UNSET_WEIGHT = "unset";

/** The relative weights, kept beside the named ones. */
const RELATIVE_WEIGHTS: ReadonlyArray<readonly [string, string]> = [
  ["lighter", "Lighter"],
  ["bolder", "Bolder"],
];

/** A stored weight the list names nowhere, listed by its own key. */
const STORED_WEIGHT = "stored:";

/** The select key a stored weight is listed under. */
function weightKey(value: StyleValue | undefined): string {
  if (value === undefined) return UNSET_WEIGHT;
  if (typeof value === "number" && NAMED_WEIGHTS.includes(value)) {
    return String(value);
  }
  if (
    typeof value === "string" &&
    RELATIVE_WEIGHTS.some(([key]) => key === value)
  ) {
    return value;
  }
  return `${STORED_WEIGHT}${plain(value)}`;
}

/** A weight key in words: "Semi bold 600", "Lighter", or as stored. */
function weightWords(key: string): string {
  if (key === UNSET_WEIGHT) return "Not set";
  if (key.startsWith(STORED_WEIGHT)) return key.slice(STORED_WEIGHT.length);
  const relative = RELATIVE_WEIGHTS.find(([each]) => each === key);
  return relative?.[1] ?? weightName(Number(key));
}

/**
 * The weights the style's font has files for, or `undefined` where that
 * isn't known: no font chosen, or one the site loads no file of. A font
 * role is read through its variable.
 */
function useFontWeights(
  font: StyleValue | undefined,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode
): ReadonlySet<number> | undefined {
  const fonts = React.useContext(FontChoicesContext);
  if (font === undefined || fonts?.faces === undefined) return undefined;
  const stack = isTokenRef(font)
    ? valueText(font, tokens ?? { tokens: [] }, mode)
    : plain(font);
  const family = stack === undefined ? undefined : firstFamily(stack);
  if (family === undefined) return undefined;
  return weightsDrawn(
    [...fonts.faces, ...fonts.fromCode].filter(
      face => face.family.toLowerCase() === family
    )
  );
}

/**
 * The weight, by name, from Design's weight menu: the style's font's own
 * weights first, the others under "Not in this font", then Lighter and
 * Bolder. "Not set" while the style sets none, so Regular is a choice.
 */
function WeightPart({
  value,
  font,
  tokens,
  mode,
  readOnly,
  onValue,
}: {
  value: StyleValue | undefined;
  font: StyleValue | undefined;
  tokens: SiteTokenSet | undefined;
  mode: TokenMode;
  readOnly: boolean;
  onValue: (value: StyleValue) => void;
}): React.JSX.Element {
  const own = useFontWeights(font, tokens, mode);
  const current = weightKey(value);
  const shown = weightWords(current);
  return (
    <Select
      value={current}
      disabled={readOnly}
      onValueChange={next => {
        if (next === current || next === UNSET_WEIGHT) return;
        if (next.startsWith(STORED_WEIGHT)) return;
        const relative = RELATIVE_WEIGHTS.find(([key]) => key === next);
        onValue(relative === undefined ? Number(next) : relative[0]);
      }}
    >
      <SelectTrigger
        className="nx-text-styles__select"
        aria-label={`${WORDS.weight}, ${shown}`}
      >
        <SelectValue>{shown}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {current === UNSET_WEIGHT || current.startsWith(STORED_WEIGHT) ? (
          <SelectItem value={current}>{shown}</SelectItem>
        ) : null}
        <FontWeightItems own={own} />
        <SelectSeparator />
        {RELATIVE_WEIGHTS.map(([key, words]) => (
          <SelectItem key={key} value={key}>
            {words}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Letter spacing: a number, in `em` unless another unit is typed or chosen. */
function SpacingPart({
  value,
  readOnly,
  refusedBy,
  onValue,
  onRefused,
  onEmptied,
}: {
  value: StyleValue | undefined;
  readOnly: boolean;
  /** The id of the reason, while the number typed is refused. */
  refusedBy: string | undefined;
  onValue: (value: StyleValue | null) => void;
  onRefused: (words: string) => void;
  /** The number was emptied, where that takes the spacing away. */
  onEmptied: (() => void) | undefined;
}): React.JSX.Element {
  const { amount, unit } = letterSpacingParts(value);
  const commit = (typed: string, inUnit: string): void => {
    const next = letterSpacingValue(typed, inUnit);
    if (next === undefined) {
      onRefused("Type the letter spacing as a number, such as 0.08.");
      return;
    }
    onValue(next);
  };
  return (
    <span className="nx-text-styles__spacing">
      <CommitInput
        label="Letter spacing"
        value={amount}
        readOnly={readOnly}
        refusedBy={refusedBy}
        onEmptied={onEmptied}
        onCommit={typed => commit(typed, unit)}
      />
      <PartSelect
        label="Letter spacing unit"
        value={unit}
        options={LETTER_SPACING_UNITS.map(each => [each, each] as const)}
        // The unit is the stored number's, not a refused one's.
        disabled={readOnly || amount === "" || refusedBy !== undefined}
        onChange={next => commit(amount, next)}
      />
    </span>
  );
}

/**
 * The case, as four buttons drawing what each does to "Aa": As typed,
 * Uppercase, Lowercase and Capitalize, each named so on hover and to
 * assistive technology. None is pressed while the style sets no case:
 * "As typed" writes `none`, which overrides a case the block gets from
 * elsewhere, so it must be a choice of its own.
 */
function CasePart({
  value,
  readOnly,
  onValue,
}: {
  value: StyleValue | undefined;
  readOnly: boolean;
  onValue: (value: StyleValue) => void;
}): React.JSX.Element {
  const labelId = React.useId();
  const current = TEXT_STYLE_CASES.find(([stored]) => stored === value)?.[0];
  return (
    <div className="nx-vars-editor__field nx-text-styles__case">
      <span className="nx-vars-editor__label" id={labelId}>
        {WORDS.case}
      </span>
      {/* Only for disabling the four buttons at once: the radio group
          inside is the one named group. */}
      <fieldset
        // The Fixed / Fluid switch's own fieldset, which draws nothing.
        className="nx-size-modes__switch nx-text-styles__case-buttons"
        role="presentation"
        disabled={readOnly}
      >
        <SegmentChoices
          options={TEXT_STYLE_CASES.map(([stored]) => stored)}
          on={current}
          labels={Object.fromEntries(
            TEXT_STYLE_CASES.map(([stored, drawn, name]) => [
              stored,
              // Named by its content, the drawn letters hidden from it: its
              // name is the words, never "A A".
              <>
                <span aria-hidden="true" data-case={stored}>
                  {drawn}
                </span>
                <span className="nx-sr-only">{name}</span>
              </>,
            ])
          )}
          summaries={Object.fromEntries(
            TEXT_STYLE_CASES.map(([stored, , name]) => [stored, name])
          )}
          labelId={labelId}
          onChoose={stored => {
            if (!readOnly) onValue(stored);
          }}
        />
      </fieldset>
    </div>
  );
}

/**
 * A short list a part is chosen from: the admin's select, whose list is
 * drawn above the popup it is opened in.
 */
function PartSelect<V extends string>({
  id,
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  id?: string;
  /** What the control is, said before its value: "Weight". */
  label: string;
  value: V;
  options: ReadonlyArray<readonly [V, string]>;
  onChange: (value: V) => void;
  disabled?: boolean;
}): React.JSX.Element {
  const shown = options.find(([option]) => option === value)?.[1] ?? value;
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={next => {
        const picked = options.find(([option]) => option === next);
        if (picked !== undefined && picked[0] !== value) onChange(picked[0]);
      }}
    >
      <SelectTrigger
        id={id}
        className="nx-text-styles__select"
        aria-label={`${label}, ${shown}`}
      >
        <SelectValue>{shown}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map(([option, words]) => (
          <SelectItem key={option} value={option}>
            {words}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
