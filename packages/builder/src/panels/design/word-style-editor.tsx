"use client";

/**
 * A word style's parts, in the popup its row in Text › "Word styles" opens
 * and in the form "+ Add word style" opens, top to bottom: a sample line
 * with a few words in the style, then its Name, its Size as a percent of the
 * text around the words, its Color (one of the site's colors, a color of its
 * own, or none), and its Weight (or the text's own).
 *
 * There is no typed size in px: a style's words grow and shrink with the
 * text they sit in, on a phone as on a desktop.
 *
 * Each part is handed up as the whole style as it would stand; the host
 * judges it and stores it, or says why not, and the field keeps what was
 * typed, marked, until it is corrected.
 *
 * @module word-style-editor
 */
import {
  isTokenRef,
  resolveSiteTokens,
  STYLE_CATALOG,
  tokenDisplayLabel,
  tokenIdentity,
  tokenRef,
  wordStyleClassName,
  WORD_STYLE_SIZE_RANGE,
  type SiteTokenSet,
  type StyleLeaf,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import * as React from "react";

import { wordStylePreviewCss } from "../../canvas/format-word-style";
import { WORD_STYLE_DESIGN_WORDS as WORDS } from "../../glossary/word-style-words";

import { NAMED_WEIGHTS, weightName } from "./font-library";
import { VariableChoice } from "./variable-choice";
import { ColourValue } from "./variable-editor";
import type { WordStyleDraft } from "./word-style-plans";

/** The catalog's leaf for a text color, which offers the color variables. */
const COLOR_LEAF: StyleLeaf | undefined = (() => {
  const entry = STYLE_CATALOG.find(each => each.property === "color");
  const shape = entry?.shape;
  return shape !== undefined && "cssProperty" in shape ? shape : undefined;
})();

/** The weight choice that leaves the text's own weight. */
const TEXT_WEIGHT = "text";

/**
 * A site color's name, as Design lists it, by its identity; `undefined` for
 * one the site no longer has.
 */
export function siteColorName(
  tokens: SiteTokenSet | undefined,
  identity: string
): string | undefined {
  const token = resolveSiteTokens(tokens).tokens.find(
    each => tokenIdentity(each) === identity
  );
  return token === undefined ? undefined : tokenDisplayLabel(token);
}

/** What the editor is handed. */
export interface WordStyleEditorProps {
  readonly style: WordStyleDraft;
  readonly tokens: SiteTokenSet | undefined;
  readonly mode: TokenMode;
  readonly readOnly: boolean;
  /** What the empty name field shows, for a style still being made. */
  readonly namePlaceholder?: string | undefined;
  /** Why the last change was refused, and the line's id, if it was. */
  readonly refusal?: { readonly id: string; readonly text: string } | undefined;
  /** The style as one part changed leaves it. */
  readonly onChange: (next: WordStyleDraft) => void;
}

/** A style's parts, each changed on its own. */
export function WordStyleEditor(
  props: WordStyleEditorProps
): React.JSX.Element {
  const { style, onChange } = props;
  return (
    <>
      <Sample {...props} />
      <NameField {...props} onName={name => onChange({ ...style, name })} />
      <SizeField {...props} onSize={size => onChange({ ...style, size })} />
      <ColorField
        {...props}
        onColor={color => {
          const { color: _was, ...rest } = style;
          onChange(color === undefined ? rest : { ...rest, color });
        }}
      />
      <WeightField
        {...props}
        onWeight={weight => {
          const { weight: _was, ...rest } = style;
          onChange(weight === undefined ? rest : { ...rest, weight });
        }}
      />
      {props.refusal === undefined ? null : (
        <p className="nx-vars-editor__issue" id={props.refusal.id} role="alert">
          {props.refusal.text}
        </p>
      )}
    </>
  );
}

/**
 * A line of text with a few words in the style, drawn at the panel's own
 * text size, so the words stand out from it as they will on a page. Drawn by
 * the site sheet's own rules over the site's variables, declared on the
 * sample alone (`wordStylePreviewCss`), the style standing in under the id
 * `sample`, so a site color and a `var()` color look as they will.
 */
function Sample({
  style,
  tokens,
  mode,
}: WordStyleEditorProps): React.JSX.Element {
  // A class of the sample's own, so its rules reach no other sample.
  const scope = `nx-word-styles__sample-${React.useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const css = wordStylePreviewCss(
    {
      ...(tokens ?? { tokens: [] }),
      wordStyles: [{ ...style, id: SAMPLE_ID, name: SAMPLE_NAME }],
    },
    `.${scope}`,
    // The canvas's preview mode, which Design's colors follow.
    mode
  );
  return (
    <>
      {css === "" ? null : <style>{css}</style>}
      <p className={`nx-word-styles__sample ${scope}`} aria-hidden="true">
        {WORDS.sample}{" "}
        <span className={wordStyleClassName(SAMPLE_ID)}>
          {WORDS.sampleWords}
        </span>{" "}
        {WORDS.sampleAfter}
      </p>
    </>
  );
}

/** The id and name the sample's style stands in under. */
const SAMPLE_ID = "sample";
const SAMPLE_NAME = "Sample";

/** A text field that hands its value up when left or on Enter. */
function useCommitted(
  value: string,
  onCommit: (typed: string) => void
): {
  readonly draft: string;
  readonly field: Pick<
    React.InputHTMLAttributes<HTMLInputElement>,
    "value" | "onChange" | "onBlur" | "onKeyDown"
  >;
} {
  const [draft, setDraft] = React.useState(value);
  React.useEffect(() => setDraft(value), [value]);
  const commit = (typed: string): void => {
    if (typed !== value) onCommit(typed);
  };
  return {
    draft,
    field: {
      value: draft,
      onChange: event => setDraft(event.currentTarget.value),
      onBlur: event => commit(event.currentTarget.value),
      onKeyDown: event => {
        if (event.key === "Enter") commit(event.currentTarget.value);
      },
    },
  };
}

/** The style's name. Renaming keeps every word that wears it. */
function NameField({
  style,
  readOnly,
  namePlaceholder,
  refusal,
  onName,
}: WordStyleEditorProps & { onName: (name: string) => void }) {
  const id = React.useId();
  const { field } = useCommitted(style.name, onName);
  return (
    <div className="nx-vars-editor__field">
      <label className="nx-vars-editor__label" htmlFor={id}>
        {WORDS.name}
      </label>
      <Input
        id={id}
        autoComplete="off"
        readOnly={readOnly}
        placeholder={namePlaceholder}
        maxLength={60}
        aria-describedby={refusal?.id}
        {...field}
      />
    </div>
  );
}

/**
 * The size, as a percent of the text around the words: a whole number, with
 * the unit said beside it rather than typed.
 */
function SizeField({
  style,
  readOnly,
  refusal,
  onSize,
}: WordStyleEditorProps & { onSize: (size: number) => void }) {
  const id = React.useId();
  const unitId = React.useId();
  const { min, max } = WORD_STYLE_SIZE_RANGE;
  const { draft, field } = useCommitted(String(style.size), typed =>
    onSize(typed.trim() === "" ? Number.NaN : Number(typed))
  );
  const out = !(Number(draft) >= min && Number(draft) <= max);
  return (
    <div className="nx-vars-editor__field">
      <label className="nx-vars-editor__label" htmlFor={id}>
        {WORDS.size}
      </label>
      <span className="nx-word-styles__size">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          autoComplete="off"
          readOnly={readOnly}
          aria-describedby={[unitId, refusal?.id].filter(Boolean).join(" ")}
          aria-invalid={out ? true : undefined}
          {...field}
        />
        <span id={unitId} className="nx-word-styles__unit">
          {WORDS.sizeUnit}
        </span>
      </span>
    </div>
  );
}

/**
 * The color: one of the site's colors (◇), a color of its own typed or
 * picked, or none, which leaves the text's own.
 */
function ColorField({
  style,
  tokens,
  readOnly,
  onColor,
}: WordStyleEditorProps & {
  onColor: (color: WordStyleDraft["color"]) => void;
}) {
  const held = isTokenRef(style.color) ? style.color.$token : undefined;
  return (
    <div className="nx-word-styles__color">
      <ColorShown
        style={style}
        tokens={tokens}
        readOnly={readOnly}
        onColor={onColor}
      />
      {readOnly || COLOR_LEAF === undefined ? null : (
        <VariableChoice
          leaf={COLOR_LEAF}
          tokens={tokens ?? { tokens: [] }}
          current={held}
          label={WORDS.color}
          onPick={identity => onColor(tokenRef(identity))}
        />
      )}
      {readOnly || style.color === undefined ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="nx-vars-editor__button"
          onClick={() => onColor(undefined)}
        >
          {WORDS.noColor}
        </Button>
      )}
    </div>
  );
}

/**
 * The color as it stands: the site color's name, or a field for the style's
 * own color (empty for none).
 */
function ColorShown({
  style,
  tokens,
  readOnly,
  onColor,
}: Pick<WordStyleEditorProps, "style" | "tokens" | "readOnly"> & {
  onColor: (color: WordStyleDraft["color"]) => void;
}) {
  if (isTokenRef(style.color)) {
    const held = style.color.$token;
    return (
      <p className="nx-vars-editor__field">
        <span className="nx-vars-editor__label">{WORDS.color}</span>
        <span>{siteColorName(tokens, held) ?? held}</span>
      </p>
    );
  }
  return (
    <ColourValue
      label={WORDS.color}
      // A plain label: a style has one color, not one per mode.
      mode={null}
      value={typeof style.color === "string" ? style.color : ""}
      readOnly={readOnly}
      onCommit={value => onColor(value.trim() === "" ? undefined : value)}
    />
  );
}

/** The weight, or the text's own. */
function WeightField({
  style,
  readOnly,
  onWeight,
}: WordStyleEditorProps & { onWeight: (weight: number | undefined) => void }) {
  const labelId = React.useId();
  const current =
    style.weight === undefined ? TEXT_WEIGHT : String(style.weight);
  const shown =
    style.weight === undefined ? WORDS.sameWeight : weightName(style.weight);
  return (
    <div className="nx-vars-editor__field">
      <span className="nx-vars-editor__label" id={labelId}>
        {WORDS.weight}
      </span>
      <Select
        value={current}
        disabled={readOnly}
        onValueChange={next =>
          onWeight(next === TEXT_WEIGHT ? undefined : Number(next))
        }
      >
        <SelectTrigger aria-label={`${WORDS.weight}, ${shown}`}>
          <SelectValue>{shown}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={TEXT_WEIGHT}>{WORDS.sameWeight}</SelectItem>
          {NAMED_WEIGHTS.map(weight => (
            <SelectItem key={weight} value={String(weight)}>
              {weightName(weight)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
