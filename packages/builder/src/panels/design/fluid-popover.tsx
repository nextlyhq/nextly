/**
 * A fluid size's parts: its two sizes, "On small screens" and "On large
 * screens", the sentence that says what they make ("16px at 360px, growing
 * to 20px at 1280px"), "Change range", and the site's two screen sizes the
 * sizes grow between, "Starts growing at" and "Stops growing at".
 *
 * Two ways in. A variable's size has a Fixed / Fluid switch, and on Fluid
 * its two sizes are written as each is left ({@link FluidSizeFields}).
 * Default text and a text style offer "Fluid…" ({@link FluidButton}), which
 * opens the two sizes in place and stores them with "Make fluid". A value
 * written by hand starts from its nearest two sizes, and making it fluid
 * converts it.
 *
 * "Change range" opens the site's screen sizes in a popup beside the editor
 * it is pressed in: the same fields as the Text tab's box, so the range has
 * one control wherever it is changed.
 *
 * @module fluid-popover
 */
import { isFluidSize } from "@nextlyhq/blocks-engine";
import {
  Button,
  Input,
  Popover,
  PopoverAnchor,
  PopoverTrigger,
} from "@nextlyhq/ui";
import * as React from "react";

import { boxInFrameViewport } from "../../canvas/geometry-dom";
import { FLUID_WORDS, fluidSentence } from "../../editor-words";
import { BuilderPopoverContent } from "../../popups/builder-popover";
import {
  DEFAULT_FLUID_RANGE,
  lengthInPx,
  nearestFluidSizes,
  type FluidRangeWidths,
  type FluidSizes,
} from "../../styles/fluid-size";

/** What a size field needs to offer Fluid. */
export interface FluidHook {
  /** The sizes the value was made from, where it was made fluid. */
  readonly sizes: FluidSizes | undefined;
  /** The value as stored, to start from where it has no sizes. */
  readonly value: string;
  readonly onFluid: (sizes: FluidSizes) => void;
  /** The site's fluid range. */
  readonly range?: FluidRangeWidths;
  /** Change the site's fluid range, from "Change range". */
  readonly onRange?: (range: FluidRangeWidths) => void;
}

/**
 * The sizes to start from: the stored ones; else a plain length's own size
 * at both ends; else what the value comes to at the range's two ends; else
 * 16px at both ends, for a value no fluid size can grow from (a zero, a
 * negative, a percentage).
 */
export function startingSizes(
  hook: Pick<FluidHook, "sizes" | "value">,
  range: FluidRangeWidths
): FluidSizes {
  if (hook.sizes !== undefined) return hook.sizes;
  // A plain length grows from exactly its size, unrounded.
  const fixed = lengthInPx(hook.value);
  if (fixed !== undefined && isFluidSize(fixed)) {
    return { small: fixed, large: fixed };
  }
  const nearest = nearestFluidSizes(hook.value, range);
  if (
    nearest !== undefined &&
    isFluidSize(nearest.small) &&
    isFluidSize(nearest.large)
  ) {
    return nearest;
  }
  return { small: 16, large: 16 };
}

/**
 * A typed size in px, or `undefined` for what is not one: the engine's one
 * bound, which a reader of stored sizes holds them to as well.
 */
function sizeOf(text: string): number | undefined {
  const value = Number(text.trim());
  return text.trim() !== "" && isFluidSize(value) ? value : undefined;
}

/** Both typed sizes, once each is one. */
function readySizes(small: string, large: string): FluidSizes | undefined {
  const sizes = { small: sizeOf(small), large: sizeOf(large) };
  return sizes.small !== undefined && sizes.large !== undefined
    ? { small: sizes.small, large: sizes.large }
    : undefined;
}

/** A number field with its unit, px, beside it. */
function PxInput({
  id,
  value,
  readOnly,
  invalid,
  describedBy,
  onChange,
  onCommit,
}: {
  id: string;
  value: string;
  readOnly: boolean;
  invalid?: boolean;
  describedBy?: string | undefined;
  onChange: (text: string) => void;
  /** The field was left, or Enter pressed in it. */
  onCommit?: () => void;
}): React.JSX.Element {
  return (
    <span className="nx-fluid__px">
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        readOnly={readOnly}
        value={value}
        aria-invalid={invalid === true ? true : undefined}
        aria-describedby={describedBy}
        onChange={event => onChange(event.currentTarget.value)}
        onBlur={onCommit}
        onKeyDown={event => {
          if (event.key === "Enter") onCommit?.();
        }}
      />
      <span className="nx-fluid__unit" aria-hidden="true">
        px
      </span>
    </span>
  );
}

/** "On small screens" and "On large screens", side by side. */
function SizePair({
  small,
  large,
  readOnly,
  onSmall,
  onLarge,
  onCommit,
}: {
  small: string;
  large: string;
  readOnly: boolean;
  onSmall: (text: string) => void;
  onLarge: (text: string) => void;
  onCommit?: () => void;
}): React.JSX.Element {
  const id = React.useId();
  const field = (
    end: "small" | "large",
    label: string,
    value: string,
    onChange: (text: string) => void
  ): React.JSX.Element => (
    <div className="nx-fluid__size">
      <label className="nx-vars-editor__label" htmlFor={`${id}-${end}`}>
        {label}
      </label>
      <PxInput
        id={`${id}-${end}`}
        value={value}
        readOnly={readOnly}
        onChange={onChange}
        {...(onCommit === undefined ? {} : { onCommit })}
      />
    </div>
  );
  return (
    <div className="nx-fluid__sizes">
      {field("small", FLUID_WORDS.onSmall, small, onSmall)}
      {field("large", FLUID_WORDS.onLarge, large, onLarge)}
    </div>
  );
}

/**
 * A stored size's two sizes as the fields show them, until the stored ones
 * change underneath (an undo, a change of range), which replaces both.
 */
function useSizeDrafts(
  start: FluidSizes
): [
  { small: string; large: string },
  React.Dispatch<React.SetStateAction<{ small: string; large: string }>>,
] {
  const stored = `${String(start.small)} ${String(start.large)}`;
  const [drafts, setDrafts] = React.useState(() => ({
    small: String(start.small),
    large: String(start.large),
  }));
  const [shown, setShown] = React.useState(stored);
  if (shown !== stored) {
    setShown(stored);
    setDrafts({ small: String(start.small), large: String(start.large) });
  }
  return [drafts, setDrafts];
}

/**
 * A fluid variable's two sizes, each written as it is left, the sentence
 * they make, and "Change range". Read-only, the sizes can still be read and
 * copied, and the range is not offered.
 */
export function FluidSizeFields({
  hook,
  readOnly,
}: {
  hook: FluidHook;
  readOnly: boolean;
}): React.JSX.Element {
  const range = hook.range ?? DEFAULT_FLUID_RANGE;
  const start = startingSizes(hook, range);
  const [drafts, setDrafts] = useSizeDrafts(start);
  const ready = readySizes(drafts.small, drafts.large);
  const commit = (): void => {
    if (readOnly || ready === undefined) return;
    if (ready.small !== start.small || ready.large !== start.large) {
      hook.onFluid(ready);
    }
  };
  return (
    <div
      className="nx-fluid nx-fluid--set"
      role="group"
      aria-label="Fluid size"
    >
      <SizePair
        small={drafts.small}
        large={drafts.large}
        readOnly={readOnly}
        onSmall={text => setDrafts(current => ({ ...current, small: text }))}
        onLarge={text => setDrafts(current => ({ ...current, large: text }))}
        onCommit={commit}
      />
      <p className="nx-fluid__said" role="status">
        {ready === undefined
          ? FLUID_WORDS.typeTwo
          : fluidSentence(ready.small, ready.large, range)}
      </p>
      {readOnly || hook.onRange === undefined ? null : (
        <RangeLink range={range} onRange={hook.onRange} />
      )}
    </div>
  );
}

/** "Fluid…", and its two sizes under it while it is open. */
export function FluidButton({ hook }: { hook: FluidHook }): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button
        type="button"
        className="nx-vars__link nx-vars-editor__fluid"
        aria-expanded={open}
        onClick={() => setOpen(current => !current)}
      >
        Fluid…
      </button>
      {open ? <FluidForm hook={hook} onDone={() => setOpen(false)} /> : null}
    </>
  );
}

/** The two sizes, what they make, and "Make fluid". */
function FluidForm({
  hook,
  onDone,
}: {
  hook: FluidHook;
  onDone: () => void;
}): React.JSX.Element {
  const range = hook.range ?? DEFAULT_FLUID_RANGE;
  const start = startingSizes(hook, range);
  const [small, setSmall] = React.useState(String(start.small));
  const [large, setLarge] = React.useState(String(start.large));
  const ready = readySizes(small, large);
  return (
    <div className="nx-fluid" role="group" aria-label="Fluid size">
      <SizePair
        small={small}
        large={large}
        readOnly={false}
        onSmall={setSmall}
        onLarge={setLarge}
      />
      <p className="nx-fluid__said" role="status">
        {ready === undefined
          ? FLUID_WORDS.typeTwo
          : fluidSentence(ready.small, ready.large, range)}
      </p>
      {hook.onRange === undefined ? null : (
        <RangeLink range={range} onRange={hook.onRange} />
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="nx-vars-editor__button"
        disabled={ready === undefined}
        onClick={() => {
          if (ready === undefined) return;
          hook.onFluid(ready);
          onDone();
        }}
      >
        Make fluid
      </Button>
    </div>
  );
}

/** The gap between an editor and the screen sizes opened beside it. */
const BESIDE_EDITOR_GAP = 8;

/**
 * Where "Change range" opens its popup: beside the whole editor it is
 * pressed in, the dialog around it, so the editor stays in view; beside
 * the link itself where it is in no dialog.
 */
function useBesideEditor(link: React.RefObject<HTMLElement | null>): {
  readonly current: {
    getBoundingClientRect: () => DOMRect;
    readonly contextElement: HTMLElement | undefined;
  };
} {
  // Handed over again once the link is mounted: the popover takes its
  // anchor when it is first given one, before the link exists to measure.
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  return React.useMemo(
    () => ({
      current: {
        // Which handing-over this box is: the first, or the one after mount.
        handedOverMounted: mounted,
        // Measured when the popover asks, so it is the editor's place now.
        getBoundingClientRect: (): DOMRect => {
          const from = link.current;
          // The page itself stands in for a link not there yet.
          const editor =
            from?.closest<HTMLElement>('[role="dialog"]') ??
            from ??
            document.body;
          const box = boxInFrameViewport(editor);
          return new DOMRect(box.x, box.y, box.width, box.height);
        },
        // Where the popover listens for the scrolls that move the editor.
        get contextElement(): HTMLElement | undefined {
          return link.current ?? undefined;
        },
      },
    }),
    [link, mounted]
  );
}

/** "Change range", which opens the site's screen sizes beside the editor. */
function RangeLink({
  range,
  onRange,
}: {
  range: FluidRangeWidths;
  onRange: (range: FluidRangeWidths) => void;
}): React.JSX.Element {
  const link = React.useRef<HTMLButtonElement>(null);
  const beside = useBesideEditor(link);
  return (
    <Popover>
      <PopoverAnchor virtualRef={beside} />
      <PopoverTrigger asChild>
        <button
          ref={link}
          type="button"
          className="nx-vars__link nx-fluid__range-link"
        >
          {FLUID_WORDS.changeRange}
        </button>
      </PopoverTrigger>
      <BuilderPopoverContent
        side="right"
        align="start"
        sideOffset={BESIDE_EDITOR_GAP}
        className="nx-fluid__range-popup"
        aria-label={FLUID_WORDS.screenSizes}
      >
        <FluidRangeFields range={range} onRange={onRange} readOnly={false} />
      </BuilderPopoverContent>
    </Popover>
  );
}

/** The range's two widths as the fields show them. */
interface RangeDrafts {
  readonly min: string;
  readonly max: string;
}

/**
 * The fields' typing, until the stored range changes underneath them (an
 * undo, another author's save), which replaces both.
 */
function useRangeDrafts(
  range: FluidRangeWidths
): [RangeDrafts, React.Dispatch<React.SetStateAction<RangeDrafts>>] {
  const stored = `${String(range.min)} ${String(range.max)}`;
  const [drafts, setDrafts] = React.useState<RangeDrafts>(() =>
    draftsOf(range)
  );
  const [shown, setShown] = React.useState(stored);
  if (shown !== stored) {
    setShown(stored);
    setDrafts(draftsOf(range));
  }
  return [drafts, setDrafts];
}

function draftsOf(range: FluidRangeWidths): RangeDrafts {
  return { min: String(range.min), max: String(range.max) };
}

/** The end whose own text is no width, or `undefined` when both are widths. */
function unreadableEnd(next: {
  min: number | undefined;
  max: number | undefined;
}): "min" | "max" | undefined {
  if (next.min === undefined) return "min";
  return next.max === undefined ? "max" : undefined;
}

/**
 * The site's fluid range: "Starts growing at" ("About a phone") and "Stops
 * growing at" ("About a laptop"), in px. Each field commits when it is left
 * or on Enter; a range that starts no earlier than it stops is refused in
 * its field, saying why, and not written. The one control for the range, in
 * the Text tab's box and from every "Change range".
 */
export function FluidRangeFields({
  range,
  onRange,
  readOnly,
}: {
  range: FluidRangeWidths;
  onRange: (range: FluidRangeWidths) => void;
  readOnly: boolean;
}): React.JSX.Element {
  const id = React.useId();
  const [drafts, setDrafts] = useRangeDrafts(range);
  const [refused, setRefused] = React.useState<"min" | "max" | undefined>();
  // Both fields are read on either's commit, so the pair saved is the pair on
  // screen: a refused width stays typed, and putting the other right saves
  // both rather than the stored one beside it.
  const commit = (end: "min" | "max"): void => {
    if (readOnly) return;
    const next = { min: sizeOf(drafts.min), max: sizeOf(drafts.max) };
    if (
      next.min === undefined ||
      next.max === undefined ||
      next.min >= next.max
    ) {
      setRefused(unreadableEnd(next) ?? end);
      return;
    }
    setRefused(undefined);
    if (next.min !== range.min || next.max !== range.max) {
      onRange({ min: next.min, max: next.max });
    }
  };
  const field = (
    end: "min" | "max",
    label: string,
    hint: string
  ): React.JSX.Element => (
    <div className="nx-fluid__width">
      <label className="nx-vars-editor__label" htmlFor={`${id}-${end}`}>
        {label}
      </label>
      <PxInput
        id={`${id}-${end}`}
        value={drafts[end]}
        readOnly={readOnly}
        invalid={refused === end}
        describedBy={refused === end ? `${id}-said` : undefined}
        onChange={text => setDrafts(current => ({ ...current, [end]: text }))}
        onCommit={() => commit(end)}
      />
      <span className="nx-fluid__hint">{hint}</span>
    </div>
  );
  return (
    <div
      className="nx-fluid__range"
      role="group"
      aria-label={FLUID_WORDS.screenSizes}
    >
      {field("min", FLUID_WORDS.startsAt, FLUID_WORDS.aboutPhone)}
      {field("max", FLUID_WORDS.stopsAt, FLUID_WORDS.aboutLaptop)}
      {refused === undefined ? null : (
        <p className="nx-fluid__said" id={`${id}-said`} role="status">
          {FLUID_WORDS.rangeRefused}
        </p>
      )}
    </div>
  );
}
