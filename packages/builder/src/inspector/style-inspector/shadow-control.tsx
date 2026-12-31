"use client";

/**
 * The shadow control: a shadow built with fields rather than typed as CSS.
 *
 * Each layer has "Across", "Down", "Blur" and "Spread", each a slider beside
 * a size with its unit menu; a Color (a colour variable or a colour of its
 * own, through the colour picker) beside its opacity slider in percent; and
 * "Inside the block". "+ Add layer" adds another, and a layer can be moved
 * and removed. A preview card shows the result in light, and in dark where a
 * colour it uses has a dark value: a variable drawn at an opacity follows its
 * dark value too.
 *
 * "Edit as CSS" shows the shadow as the CSS it is stored as. Typed CSS is
 * read back into the fields where it can be; where it cannot, it is kept
 * exactly as typed, said to be shown as CSS, and still checked.
 *
 * Given `onPreview`, as a shadow variable is, the whole shadow is offered to
 * be drawn as any of its fields is typed or its colour picked, a shadow CSS
 * would draw nothing for never among them, and every write says the edit is
 * over first.
 *
 * Given `live` instead, as a block's own shadow is, a slider writes as it is
 * dragged, at most once a frame, and the whole drag is one step of the
 * history (`live-gesture.ts`), as the Style tab's other drags are.
 *
 * ONE control for every shadow: a shadow variable in Design and a block's
 * shadow in its Style tab both draw it, so the two never offer different
 * ways to build the same thing.
 *
 * @module shadow-control
 */
import {
  checkTokenKind,
  getStyleProperty,
  isTokenRef,
  tokenRef,
  type SiteTokenSet,
  type StyleValue,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import { Button, Slider, Switch } from "@nextlyhq/ui";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import * as React from "react";

import { SizeValue } from "../../panels/design/variable-value-controls";
import { useLiveGesture, type LiveGesture } from "../../shared/live-gesture";
import {
  NEW_SHADOW_LAYER,
  readShadow,
  SHADOW_COLOUR_LEAF,
  shadowFollowsDark,
  shadowPreview,
  writeShadow,
  type ShadowColour,
  type ShadowLayer,
} from "../../styles/shadow-css";
import { variableFor } from "../../styles/style-colour";
import {
  styleControlsFor,
  type StyleControl,
} from "../../styles/style-controls";
import { CssHint, CssNamesLine } from "../css-hint";

import { ColourField } from "./style-colour-field";
import { TypesLiveContext } from "./style-field-surroundings";

/** What a shadow control is given by the place that draws it. */
export interface ShadowControlProps {
  /** What it is called: "Light", "Dark", or the field's own name. */
  readonly label: string;
  /** The stored CSS; empty where nothing is set. */
  readonly value: string;
  readonly tokens: SiteTokenSet | undefined;
  readonly readOnly: boolean;
  /**
   * The declaration a value writes, shown on hover over each field. Absent
   * where the field around the control already says it, as a block's does.
   */
  readonly writesOf?: ((css: string) => string) | undefined;
  /** The CSS names printed inline while "Show CSS names" is on. */
  readonly names?: readonly string[] | undefined;
  /** The id of a reason the host shows, while it refuses the value. */
  readonly refusedBy?: string | undefined;
  /** Writes the new CSS: `none` once the last layer is removed. */
  readonly onCommit: (css: string) => void;
  /**
   * Draws the shadow as it is being edited, before it is written; `null` once
   * the edit ends, said before the write. Absent, a field writes when it is
   * left.
   */
  readonly onPreview?: ((css: string | null) => void) | undefined;
  /**
   * Whether a slider writes as it is dragged, so the canvas follows it, the
   * drag one undo step: where the place writes as it is typed, as a block's
   * Style tab does. Ignored where `onPreview` is given, which draws a value
   * without writing it.
   */
  readonly live?: boolean | undefined;
}

/**
 * The drag a slider writes through as it moves, where the control is live;
 * absent, a slider previews as it moves and writes once it settles.
 */
const SliderGesture = React.createContext<LiveGesture | undefined>(undefined);

/**
 * A field's preview of the layer it is part of: the layer with that field's
 * value in it, or `null` once the field's edit ends.
 */
type LayerPreview = (layer: ShadowLayer | null) => void;

/** What the CSS view says where the CSS can't be fields. */
const KEPT_AS_CSS = "Shown as CSS because it can't be shown as fields";

/**
 * The colour picker a layer's Colour is chosen with: a block panel colour
 * control, offering every colour variable the site has, with no contrast
 * partner, since a shadow sits behind no text of its own.
 */
const SHADOW_COLOUR_CONTROL = shadowColourControl();

function shadowColourControl():
  | (StyleControl & { leaf: typeof SHADOW_COLOUR_LEAF })
  | undefined {
  const outline = getStyleProperty("outline");
  if (outline === undefined) return undefined;
  const control = styleControlsFor(outline).controls.find(
    candidate => candidate.leaf.kind === "color"
  );
  return control === undefined
    ? undefined
    : { ...control, leaf: SHADOW_COLOUR_LEAF };
}

/** Why a shadow can't be written, in a sentence, or nothing. */
function shadowRefusal(css: string): string | undefined {
  const mismatch = checkTokenKind("shadow", css);
  return mismatch === undefined ? undefined : `This shadow ${mismatch}.`;
}

export function ShadowControl(props: ShadowControlProps): React.JSX.Element {
  const { label, value, tokens, readOnly, names } = props;
  const id = React.useId();
  const reading = readShadow(value, tokens);
  const [asCss, setAsCss] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | undefined>();
  const gesture = useLiveGesture();
  const live = props.live === true && props.onPreview === undefined;
  // The stored CSS as last drawn, read when a write is made rather than when
  // the handler making it was: a drag's write waits for a frame, and the
  // value it is compared with is the one stored by then.
  const stored = React.useRef(value);
  stored.current = value;
  // Every write is checked first: a field can make a shadow CSS draws
  // nothing for, a negative blur among them, and typed CSS can be anything.
  const write = (css: string): boolean => {
    // The edit is over, written or not.
    props.onPreview?.(null);
    const refused = shadowRefusal(css);
    setRefusal(refused);
    if (refused !== undefined) return false;
    if (css !== stored.current) {
      props.onCommit(css);
      // Written before it is drawn again: a slider's release writes its last
      // place, and Radix then commits the same place, which writes nothing.
      stored.current = css;
    }
    return true;
  };
  // A shadow being edited, drawn where it is one CSS would draw; the canvas
  // keeps the last that was.
  const preview =
    props.onPreview === undefined
      ? undefined
      : (css: string | null): void => {
          if (css === null) props.onPreview?.(null);
          else if (shadowRefusal(css) === undefined) props.onPreview?.(css);
        };
  const showsCss = asCss || reading.kind === "css";
  return (
    <SliderGesture.Provider value={live ? gesture : undefined}>
      <div className="nx-shadow" role="group" aria-label={label}>
        <ShadowPreviews
          layers={reading.kind === "layers" ? reading.layers : undefined}
          value={value}
          tokens={tokens}
        />
        {showsCss ? (
          <CssView
            id={id}
            label={label}
            value={value}
            readOnly={readOnly}
            kept={reading.kind === "css"}
            refusal={refusal}
            refusedBy={props.refusedBy}
            onPreview={preview}
            onCommit={typed => {
              // Read back into the fields where it can be; kept as CSS where not.
              if (write(typed) && readShadow(typed, tokens).kind === "layers") {
                setAsCss(false);
              }
            }}
          />
        ) : (
          <LayerList
            layers={reading.kind === "layers" ? reading.layers : []}
            tokens={tokens}
            readOnly={readOnly}
            writesOf={props.writesOf}
            refusal={refusal}
            refusalId={`${id}-said`}
            onLayers={layers => write(writeShadow(layers, tokens))}
            onPreview={
              preview === undefined
                ? undefined
                : layers =>
                    preview(
                      layers === null ? null : writeShadow(layers, tokens)
                    )
            }
            onEditAsCss={() => {
              // The fields go, and what one of them refused goes with them.
              setRefusal(undefined);
              setAsCss(true);
            }}
          />
        )}
        {names === undefined ? null : (
          <CssNamesLine id={`${id}-css`} names={names} />
        )}
      </div>
    </SliderGesture.Provider>
  );
}

/**
 * The preview cards: the shadow in light, and in dark where a colour it uses
 * has a dark value, each on the site's own background for that mode.
 */
function ShadowPreviews({
  layers,
  value,
  tokens,
}: {
  layers: readonly ShadowLayer[] | undefined;
  value: string;
  tokens: SiteTokenSet | undefined;
}): React.JSX.Element {
  const modes: TokenMode[] =
    layers !== undefined && shadowFollowsDark(layers, tokens)
      ? ["light", "dark"]
      : ["light"];
  return (
    <div className="nx-shadow__previews" aria-hidden="true">
      {modes.map(mode => (
        <span key={mode} className="nx-shadow__preview">
          <span
            className="nx-shadow__card"
            data-mode={mode}
            style={{
              // CSS the fields can't show is drawn as it is.
              boxShadow:
                layers === undefined
                  ? value
                  : shadowPreview(layers, tokens, mode),
              background: variableFor("color.background", tokens, mode)?.swatch,
            }}
          />
          <span className="nx-shadow__mode">
            {mode === "light" ? "Light" : "Dark"}
          </span>
        </span>
      ))}
    </div>
  );
}

/** The shadow as the CSS it is stored as, in one field. */
function CssView({
  id,
  label,
  value,
  readOnly,
  kept,
  refusal,
  refusedBy,
  onPreview,
  onCommit,
}: {
  id: string;
  label: string;
  value: string;
  readOnly: boolean;
  /** Whether it is CSS because the fields can't show it. */
  kept: boolean;
  refusal: string | undefined;
  refusedBy: string | undefined;
  onPreview: ((css: string | null) => void) | undefined;
  onCommit: (typed: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = React.useState(value);
  const [shown, setShown] = React.useState(value);
  if (shown !== value) {
    setShown(value);
    setDraft(value);
  }
  const saidId = `${id}-said`;
  const commit = (text: string): void => {
    const typed = text.trim();
    if (!readOnly && typed !== "") onCommit(typed);
    // Nothing to write: the edit is over all the same.
    else onPreview?.(null);
  };
  return (
    <div className="nx-shadow__css">
      <textarea
        className="nx-shadow__css-field nx-vars-editor__mono"
        aria-label={`${label} as CSS`}
        rows={3}
        spellCheck={false}
        readOnly={readOnly}
        value={draft}
        aria-invalid={
          refusal === undefined && refusedBy === undefined ? undefined : true
        }
        aria-describedby={refusal === undefined ? refusedBy : saidId}
        onChange={event => {
          const typed = event.currentTarget.value;
          setDraft(typed);
          if (!readOnly && typed.trim() !== "") onPreview?.(typed.trim());
        }}
        onBlur={event => commit(event.currentTarget.value)}
        onKeyDown={event => {
          // Enter commits; Shift+Enter is a new line, for a long shadow.
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            commit(event.currentTarget.value);
          }
        }}
      />
      {kept ? <p className="nx-shadow__note">{KEPT_AS_CSS}</p> : null}
      {refusal === undefined ? null : (
        <p className="nx-shadow__refusal" id={saidId} role="alert">
          {refusal}
        </p>
      )}
    </div>
  );
}

/** Every layer's fields, then "+ Add layer" and "Edit as CSS". */
function LayerList({
  layers,
  tokens,
  readOnly,
  writesOf,
  refusal,
  refusalId,
  onLayers,
  onPreview,
  onEditAsCss,
}: {
  layers: readonly ShadowLayer[];
  tokens: SiteTokenSet | undefined;
  readOnly: boolean;
  writesOf: ((css: string) => string) | undefined;
  refusal: string | undefined;
  refusalId: string;
  onLayers: (layers: readonly ShadowLayer[]) => void;
  /** Draws the layers as one is edited; `null` ends it. */
  onPreview: ((layers: readonly ShadowLayer[] | null) => void) | undefined;
  onEditAsCss: () => void;
}): React.JSX.Element {
  const writes = writesOf?.(writeShadow(layers, tokens));
  const change = (at: number, layer: ShadowLayer): void =>
    onLayers(layers.map((each, index) => (index === at ? layer : each)));
  const move = (at: number, by: -1 | 1): void => {
    const next = [...layers];
    const [moved] = next.splice(at, 1);
    if (moved !== undefined) next.splice(at + by, 0, moved);
    onLayers(next);
  };
  return (
    <>
      {layers.map((layer, index) => (
        <LayerFields
          // Layers have no identity of their own; their place is it.
          key={index}
          index={index}
          count={layers.length}
          layer={layer}
          tokens={tokens}
          readOnly={readOnly}
          writes={writes}
          onChange={next => change(index, next)}
          onPreview={
            onPreview === undefined
              ? undefined
              : next =>
                  onPreview(
                    next === null
                      ? null
                      : layers.map((each, at) => (at === index ? next : each))
                  )
          }
          onMove={by => move(index, by)}
          onRemove={() => onLayers(layers.filter((_, at) => at !== index))}
        />
      ))}
      {refusal === undefined ? null : (
        <p className="nx-shadow__refusal" id={refusalId} role="alert">
          {refusal}
        </p>
      )}
      {readOnly ? null : (
        <div className="nx-shadow__actions">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="nx-vars-editor__button"
            onClick={() => onLayers([...layers, NEW_SHADOW_LAYER])}
          >
            + Add layer
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="nx-vars-editor__button"
            onClick={onEditAsCss}
          >
            Edit as CSS
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * The sizes a layer has, each with its field's label and its slider's reach
 * in px: a blur reaches from none, an offset and a spread either way.
 */
const SIZES = [
  ["x", "Across", -64, 64],
  ["y", "Down", -64, 64],
  ["blur", "Blur", 0, 128],
  ["spread", "Spread", -64, 64],
] as const;

/** One layer: its four sizes, its Colour and Inside, and its actions. */
function LayerFields({
  index,
  count,
  layer,
  tokens,
  readOnly,
  writes,
  onChange,
  onPreview,
  onMove,
  onRemove,
}: {
  index: number;
  count: number;
  layer: ShadowLayer;
  tokens: SiteTokenSet | undefined;
  readOnly: boolean;
  writes: string | undefined;
  onChange: (layer: ShadowLayer) => void;
  /** Draws the layer as one of its fields is edited; `null` ends it. */
  onPreview: LayerPreview | undefined;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const name = `Layer ${String(index + 1)}`;
  return (
    <div className="nx-shadow__layer" role="group" aria-label={name}>
      <div className="nx-shadow__layer-head">
        <span className="nx-shadow__layer-name">{name}</span>
        {readOnly ? null : (
          <LayerActions
            name={name.toLowerCase()}
            first={index === 0}
            last={index === count - 1}
            onMove={onMove}
            onRemove={onRemove}
          />
        )}
      </div>
      <div className="nx-shadow__sizes">
        {SIZES.map(([part, label, least, most]) => (
          <Hinted key={part} writes={writes}>
            <SizeSlider
              label={label}
              value={layer[part] ?? "0"}
              least={least}
              most={most}
              readOnly={readOnly}
              onCommit={typed => onChange({ ...layer, [part]: typed })}
              onPreview={
                onPreview === undefined
                  ? undefined
                  : (typed: string | null) =>
                      onPreview(
                        typed === null ? null : { ...layer, [part]: typed }
                      )
              }
            />
            <SizeValue
              label={label}
              value={layer[part] ?? ""}
              // An unset blur or spread draws as 0.
              placeholder="0"
              readOnly={readOnly}
              onCommit={typed => onChange({ ...layer, [part]: typed })}
              {...(onPreview === undefined
                ? {}
                : {
                    onPreview: (typed: string | null) =>
                      onPreview(
                        typed === null ? null : { ...layer, [part]: typed }
                      ),
                  })}
            />
          </Hinted>
        ))}
      </div>
      <Hinted writes={writes}>
        <LayerColour
          layer={name.toLowerCase()}
          colour={layer.colour}
          tokens={tokens}
          readOnly={readOnly}
          // A colour picked anew keeps the layer's opacity.
          onColour={colour =>
            onChange({ ...layer, colour: atOpacity(colour, layer.colour) })
          }
          {...(onPreview === undefined
            ? {}
            : {
                onPreviewColour: (colour: ShadowColour | undefined) =>
                  onPreview({
                    ...layer,
                    colour: atOpacity(colour, layer.colour),
                  }),
              })}
        />
        <OpacitySlider
          layer={name.toLowerCase()}
          colour={layer.colour}
          readOnly={readOnly}
          onCommit={colour => onChange({ ...layer, colour })}
          onPreview={
            onPreview === undefined
              ? undefined
              : (colour: ShadowColour | undefined | null) =>
                  onPreview(colour === null ? null : { ...layer, colour })
          }
        />
      </Hinted>
      <Hinted writes={writes}>
        <label className="nx-shadow__inside">
          <Switch
            aria-label="Inside the block"
            checked={layer.inset}
            disabled={readOnly}
            onCheckedChange={inset => onChange({ ...layer, inset })}
          />
          <span aria-hidden="true">Inside the block</span>
        </label>
      </Hinted>
    </div>
  );
}

/** A size as a number and its unit, or `undefined` where it is no plain size. */
function measured(value: string): { amount: number; unit: string } | undefined {
  const found = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))([a-z%]*)$/i.exec(value.trim());
  if (found === null) return undefined;
  const amount = Number(found[1]);
  // A bare zero is a size in any unit: the slider moves it in px.
  const unit = found[2] === "" ? "px" : (found[2] ?? "px");
  return Number.isFinite(amount) ? { amount, unit } : undefined;
}

/**
 * How many px one of a unit stands for, where a slider's reach is set in px,
 * or `undefined` for a unit it doesn't move: a size in %, a viewport unit or
 * a print unit keeps its number field alone.
 */
function pxPer(unit: string): number | undefined {
  // Units are case-insensitive in CSS: `0.25REM` is a rem.
  const named = unit.toLowerCase();
  if (named === "px") return 1;
  return named === "rem" || named === "em" ? 16 : undefined;
}

/**
 * A slider's value while it is dragged: what the thumb shows and the preview
 * draws, and the handlers that keep it. Only a drag previews; a key moves the
 * value and writes it in one step. Radix tells a key's commit before its
 * change, so a key's change, which comes with no drag held, is left alone
 * rather than starting a preview nothing ends.
 *
 * Where the control is live ({@link SliderGesture}), a drag writes instead of
 * previewing: each move at the next frame, and letting go writes where the
 * thumb stopped in the same run, so the drag is one undo step. Radix then
 * commits the value let go at, which the control has written already. A
 * cancelled pointer puts back what the drag wrote.
 */
function useSliderDrag<T>(
  preview: ((value: T | null) => void) | undefined,
  commit: (value: T) => void,
  valueOf: (thumb: number) => T
): {
  moving: number | undefined;
  onPointerDown: () => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onLostPointerCapture: () => void;
  onValueChange: (values: number[]) => void;
  onValueCommit: (values: number[]) => void;
} {
  const [moving, setMoving] = React.useState<number | undefined>(undefined);
  const dragging = React.useRef(false);
  const gesture = React.useContext(SliderGesture);
  // Where a live drag's thumb last moved to.
  const last = React.useRef<number | undefined>(undefined);
  const endDrag = (cancelled = false): void => {
    if (!dragging.current) return;
    dragging.current = false;
    setMoving(undefined);
    if (gesture === undefined) {
      preview?.(null);
      return;
    }
    const at = last.current;
    last.current = undefined;
    if (cancelled) gesture.cancel();
    else gesture.end(at === undefined ? undefined : () => commit(valueOf(at)));
  };
  return {
    moving,
    onPointerDown: () => {
      dragging.current = true;
      last.current = undefined;
    },
    // A drag let go where it began commits nothing, so its end is said here:
    // the preview ends and the thumb shows the stored value again. A drag
    // that moved commits after this, with nothing left to end.
    onPointerUp: () => {
      endDrag();
    },
    // A touch or a pen drag cancelled sends no release: the drag ends
    // committing nothing, and what a live drag wrote is put back.
    onPointerCancel: () => {
      endDrag(true);
    },
    // The pointer lost with no release ends the drag where it stands.
    onLostPointerCapture: () => {
      endDrag();
    },
    onValueChange: ([next]) => {
      if (!dragging.current || next === undefined) return;
      setMoving(next);
      if (gesture === undefined) {
        preview?.(valueOf(next));
        return;
      }
      last.current = next;
      gesture.move(() => commit(valueOf(next)));
    },
    onValueCommit: ([next]) => {
      const dragged = dragging.current;
      dragging.current = false;
      setMoving(undefined);
      if (gesture === undefined) {
        if (dragged) preview?.(null);
        if (next !== undefined) commit(valueOf(next));
        return;
      }
      last.current = undefined;
      if (dragged)
        gesture.end(
          next === undefined ? undefined : () => commit(valueOf(next))
        );
      else if (next !== undefined) commit(valueOf(next));
    },
  };
}

/**
 * A size's slider beside its field: the number moves and the unit stays. It
 * reaches across the usual range for the part, in the size's own unit; a
 * size typed beyond it still shows, the thumb held at the end. Drawn as the
 * thumb moves where the control previews, and written once it settles.
 */
function SizeSlider({
  label,
  value,
  least,
  most,
  readOnly,
  onCommit,
  onPreview,
}: {
  label: string;
  value: string;
  least: number;
  most: number;
  readOnly: boolean;
  onCommit: (value: string) => void;
  onPreview: ((value: string | null) => void) | undefined;
}): React.JSX.Element {
  const size = measured(value);
  const unit = size?.unit ?? "px";
  const per = pxPer(unit) ?? 1;
  // Reaching as far as the size set, where it was typed beyond the usual
  // range: the thumb then shows it, and a step moves it by one, not to the
  // end of the range.
  const amount = size?.amount ?? 0;
  // The widest reach this field has shown, kept while its unit stays: a size
  // typed past the usual range, stepped in once, can be stepped back out.
  const reach = React.useRef({ unit, min: least / per, max: most / per });
  if (reach.current.unit !== unit) {
    reach.current = { unit, min: least / per, max: most / per };
  }
  reach.current = {
    unit,
    min: Math.min(reach.current.min, amount),
    max: Math.max(reach.current.max, amount),
  };
  const { min, max } = reach.current;
  const written = (amount: number): string =>
    `${String(Number(amount.toFixed(4)))}${unit}`;
  const drag = useSliderDrag(onPreview, onCommit, written);
  const at = drag.moving ?? amount;
  return (
    <Slider
      className="nx-shadow__slider"
      value={[at]}
      min={min}
      max={max}
      step={per === 1 ? 1 : 0.0625}
      // A size through a function or a variable has no number to move, and
      // one in a unit with no reach set keeps its field alone.
      disabled={readOnly || size === undefined || pxPer(unit) === undefined}
      onPointerDown={drag.onPointerDown}
      onPointerUp={drag.onPointerUp}
      onPointerCancel={drag.onPointerCancel}
      onLostPointerCapture={drag.onLostPointerCapture}
      onValueChange={drag.onValueChange}
      onValueCommit={drag.onValueCommit}
      thumbs={[
        {
          "aria-label": `${label} slider`,
          "aria-valuetext": written(at),
        },
      ]}
    />
  );
}

/**
 * A colour with the opacity another had, as a colour picked anew keeps it;
 * "None" (transparent) has nothing to draw at an opacity, so takes none.
 */
function atOpacity(
  colour: ShadowColour | undefined,
  before: ShadowColour | undefined
): ShadowColour | undefined {
  if (colour === undefined || before?.opacity === undefined) return colour;
  if (colour.kind === "raw" && colour.value.toLowerCase() === "transparent") {
    return colour;
  }
  return { ...colour, opacity: before.opacity };
}

/**
 * A layer colour's opacity, 0 to 100 percent, beside its Color: 100 draws
 * the colour whole. Held while the layer sets no colour, which has none to
 * draw at an opacity.
 */
function OpacitySlider({
  layer,
  colour,
  readOnly,
  onCommit,
  onPreview,
}: {
  layer: string;
  colour: ShadowColour | undefined;
  readOnly: boolean;
  onCommit: (colour: ShadowColour | undefined) => void;
  /** Draws the colour at an opacity as the thumb moves; `null` ends it. */
  onPreview: ((colour: ShadowColour | undefined | null) => void) | undefined;
}): React.JSX.Element {
  const id = React.useId();
  const withOpacity = (opacity: number): ShadowColour | undefined =>
    colour === undefined
      ? undefined
      : opacity >= 100
        ? withoutOpacity(colour)
        : { ...colour, opacity };
  const drag = useSliderDrag(onPreview, onCommit, withOpacity);
  const at = drag.moving ?? colour?.opacity ?? 100;
  return (
    <div className="nx-shadow__opacity">
      <span className="nx-vars-editor__label" id={`${id}-label`}>
        Opacity
      </span>
      <Slider
        className="nx-shadow__slider"
        value={[at]}
        min={0}
        max={100}
        step={1}
        disabled={readOnly || colour === undefined}
        aria-labelledby={`${id}-label`}
        onPointerDown={drag.onPointerDown}
        onPointerUp={drag.onPointerUp}
        onPointerCancel={drag.onPointerCancel}
        onLostPointerCapture={drag.onLostPointerCapture}
        onValueChange={drag.onValueChange}
        onValueCommit={drag.onValueCommit}
        thumbs={[
          {
            "aria-label": `Opacity of ${layer}'s color`,
            "aria-valuetext": `${String(at)} percent`,
          },
        ]}
      />
      <span className="nx-shadow__opacity-value" aria-hidden="true">
        {`${String(at)}%`}
      </span>
    </div>
  );
}

/** A colour drawn whole: the same colour with no opacity of its own. */
function withoutOpacity(colour: ShadowColour): ShadowColour {
  const { opacity: _opacity, ...whole } = colour;
  return whole;
}

/** A field with the declaration it writes on hover, where one is said. */
function Hinted({
  writes,
  children,
}: {
  writes: string | undefined;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <CssHint writes={writes}>
      <div className="nx-shadow__field">{children}</div>
    </CssHint>
  );
}

/** Move up, Move down and Remove, named for the layer. */
function LayerActions({
  name,
  first,
  last,
  onMove,
  onRemove,
}: {
  name: string;
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}): React.JSX.Element {
  return (
    <span className="nx-shadow__layer-actions">
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={first}
        aria-label={`Move ${name} up`}
        onClick={() => onMove(-1)}
      >
        <ArrowUp aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={last}
        aria-label={`Move ${name} down`}
        onClick={() => onMove(1)}
      >
        <ArrowDown aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={`Remove ${name}`}
        onClick={onRemove}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    </span>
  );
}

/**
 * A layer's Colour, through the block panel's own colour picker: the site's
 * colour variables first, then a colour of its own.
 */
function LayerColour({
  layer,
  colour,
  tokens,
  readOnly,
  onColour,
  onPreviewColour,
}: {
  /** The layer's name, which the picker's controls are named for. */
  layer: string;
  colour: ShadowColour | undefined;
  tokens: SiteTokenSet | undefined;
  readOnly: boolean;
  onColour: (colour: ShadowColour | undefined) => void;
  /**
   * Draws a colour typed or picked before it is written. Given, the field
   * types live into it, and its commit still writes once.
   */
  onPreviewColour?: (colour: ShadowColour | undefined) => void;
}): React.JSX.Element {
  const id = React.useId();
  const stored = storedColour(colour);
  return (
    <div className="nx-shadow__colour">
      <label className="nx-vars-editor__label" id={`${id}-label`} htmlFor={id}>
        Color
      </label>
      {readOnly || SHADOW_COLOUR_CONTROL === undefined ? (
        <input
          id={id}
          className="nx-vars-editor__mono"
          readOnly
          value={typeof stored === "string" ? stored : ""}
        />
      ) : (
        <TypesLive on={onPreviewColour !== undefined}>
          <ColourField
            id={id}
            labelledBy={`${id}-label`}
            control={SHADOW_COLOUR_CONTROL}
            stored={stored}
            actionName={layer}
            tokens={tokens}
            prefersDark={false}
            pairedColour={undefined}
            obscuredBy={undefined}
            describedBy={undefined}
            onCommit={next => {
              onColour(colourOf(next));
              return "applied";
            }}
            {...(onPreviewColour === undefined
              ? {}
              : {
                  onType: (next: StyleValue | null) => {
                    onPreviewColour(colourOf(next));
                    return "applied" as const;
                  },
                })}
          />
        </TypesLive>
      )}
    </div>
  );
}

/**
 * Fields drawn as typing live where `on`, as a previewed shadow's are, and as
 * the panel around them says otherwise.
 */
function TypesLive({
  on,
  children,
}: {
  on: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return on ? (
    <TypesLiveContext.Provider value={true}>
      {children}
    </TypesLiveContext.Provider>
  ) : (
    <>{children}</>
  );
}

/** A layer's colour as the colour picker stores one. */
function storedColour(
  colour: ShadowColour | undefined
): StyleValue | undefined {
  if (colour === undefined) return undefined;
  return colour.kind === "variable" ? tokenRef(colour.identity) : colour.value;
}

/** What the colour picker chose, as a layer's colour. */
function colourOf(value: StyleValue | null): ShadowColour | undefined {
  if (isTokenRef(value)) return { kind: "variable", identity: value.$token };
  return typeof value === "string" && value.trim() !== ""
    ? { kind: "raw", value: value.trim() }
    : undefined;
}
