/**
 * The parts of a variable's editor beside its name and values: its code
 * name with Copy, how widely it is used with where, and, for a colour, its
 * contrast with the site's Background and Text in light and in dark. Kept
 * apart from the editor, which lays them out.
 *
 * Also where every Design editor opens: beside the row it was opened from,
 * level with it, just outside the panel's outer edge (`BesidePanelAnchor`
 * with `BesidePanelContent`).
 *
 * @module variable-popup-parts
 */
import {
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import { PopoverAnchor } from "@nextlyhq/ui";
import { Moon, Sun } from "lucide-react";
import * as React from "react";

import { boxInFrameViewport } from "../../canvas/geometry-dom";
import { useCssNames } from "../../inspector/css-names-context";
import {
  BuilderPopoverContent,
  type BuilderPopoverContentProps,
} from "../../popups/builder-popover";

import { contrastLine } from "./variable-contrast";
import { variableRemoval, variableStatus } from "./variable-usage";
import {
  VariableUses,
  type RemovedPart,
  type VariableUsageHere,
} from "./variable-usage-view";

/** How far a Design editor sits from the panel's outer edge. */
const BESIDE_PANEL_GAP = 8;

/** A box in window coordinates, as an element's own box reads. */
function boxOf(left: number, top: number, width: number, height: number) {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({ left, top, width, height }),
  } as DOMRect;
}

/**
 * The panel a row scrolls in: its nearest ancestor that scrolls up and
 * down, whose outer edge is the panel's own, its scrollbar inside it.
 */
function panelOf(row: Element): Element | null {
  const view = row.ownerDocument.defaultView;
  for (let at = row.parentElement; at !== null; at = at.parentElement) {
    const overflow = view?.getComputedStyle(at).overflowY;
    if (overflow === "auto" || overflow === "scroll") return at;
  }
  return null;
}

/**
 * The box a Design editor opens beside: its row, carried out to the outer
 * edge of the panel it scrolls in. However the row sits in the panel, with
 * or without the panel's padding, with or without a scrollbar beside it,
 * the editor then starts the same distance outside the panel, level with
 * the row. Both are read in the editor's own window, as the popover
 * measures the popup.
 */
function besidePanelBox(row: Element): DOMRect {
  const own = boxInFrameViewport(row);
  const panel = panelOf(row);
  const panelBox = panel === null ? undefined : boxInFrameViewport(panel);
  const right = own.x + own.width;
  const edge =
    panelBox === undefined
      ? right
      : Math.max(right, panelBox.x + panelBox.width);
  return boxOf(own.x, own.y, edge - own.x, own.height);
}

/**
 * The anchor of a Design editor: the row `row` holds, carried out to the
 * panel's outer edge. The popover follows the row as the panel scrolls.
 *
 * The row's own button opens the popover, and the popover takes that button
 * for its anchor until it learns of this one, which it does in the same
 * commit, in whichever order the two were rendered; it then draws the button
 * afresh, so the one it held is no longer on the page. This anchor is
 * therefore handed over once more after it mounts, as a new box, so the
 * popover always ends up beside the row.
 */
export function BesidePanelAnchor({
  row,
}: {
  row: React.RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const anchor = React.useMemo(
    () => ({
      current: {
        // Which handing-over this box is: the first, or the one after mount.
        handedOverMounted: mounted,
        // Measured when the popover asks, so it is the row's place now.
        getBoundingClientRect: (): DOMRect =>
          row.current === null
            ? boxOf(0, 0, 0, 0)
            : besidePanelBox(row.current),
        // Where the popover listens for the scrolls that move the row.
        get contextElement(): HTMLElement | undefined {
          return row.current ?? undefined;
        },
      },
    }),
    [row, mounted]
  );
  return <PopoverAnchor virtualRef={anchor} />;
}

/**
 * A Design editor's popup, opened beside `BesidePanelAnchor`'s row: to the
 * right of the panel, its top level with the row's, and held there by the
 * builder's popup rule while the author edits.
 */
export const BesidePanelContent: React.ForwardRefExoticComponent<
  Omit<
    BuilderPopoverContentProps,
    "side" | "align" | "sideOffset" | "collisionPadding"
  > &
    React.RefAttributes<HTMLDivElement>
> = React.forwardRef<
  HTMLDivElement,
  Omit<
    BuilderPopoverContentProps,
    "side" | "align" | "sideOffset" | "collisionPadding"
  >
>(function BesidePanelContent(props, ref) {
  return (
    <BuilderPopoverContent
      {...props}
      ref={ref}
      side="right"
      align="start"
      sideOffset={BESIDE_PANEL_GAP}
      // Kept inside the window, clear of its edges.
      collisionPadding={8}
    />
  );
});

/** ☀ or ☾ beside "Light" or "Dark", for sight: the words name the field. */
export function ModeIcon({ mode }: { mode: TokenMode }): React.JSX.Element {
  const Icon = mode === "light" ? Sun : Moon;
  return (
    <Icon
      aria-hidden="true"
      size={12}
      className="nx-vars-editor__mode-icon"
      data-mode-icon={mode}
    />
  );
}

/**
 * What the variable is for, in a line under its name: a built-in's own
 * description ("The space a container puts between the blocks it holds."),
 * kept from the site's code where a stored override carries none.
 */
export function VariableDescription({
  token,
  supplied,
}: {
  token: SiteToken | undefined;
  supplied: SiteToken | undefined;
}): React.JSX.Element | null {
  const description = token?.description ?? supplied?.description;
  return description === undefined ? null : (
    <p className="nx-vars-editor__description">{description}</p>
  );
}

/** How long "Copied" shows after the code name is copied. */
const COPIED_FOR_MS = 2000;

/**
 * "Code name: --site-…" and its Copy button, shown only while the builder's
 * "Show CSS names" preference is on, as every other CSS name is. A variable
 * never saved shows the code name its name would give it, so it changes as
 * the name is typed; a saved one keeps its code name through every rename,
 * and says so.
 */
export function CodeName({
  id,
  property,
  isNew,
}: {
  /** The line's id, which the name field is described by. */
  id: string;
  /** The custom property, `--site-color-brand`. */
  property: string;
  isNew: boolean;
}): React.JSX.Element | null {
  const { shown } = useCssNames();
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), COPIED_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = (): void => {
    void navigator.clipboard?.writeText(property).then(
      () => setCopied(true),
      () => undefined
    );
  };
  if (!shown) return null;
  return (
    <div className="nx-vars-editor__code-name">
      <p className="nx-vars-editor__code" id={id}>
        <span>Code name: </span>
        <code>{property}</code>
      </p>
      <button
        type="button"
        className="nx-vars__link nx-vars-editor__copy"
        aria-label="Copy code name"
        onClick={copy}
      >
        Copy
      </button>
      <span className="nx-vars-editor__copied" role="status">
        {copied ? "Copied" : ""}
      </span>
      {isNew ? null : (
        <p className="nx-vars-editor__hint">
          Stays the same when you rename, so CSS that uses it keeps working
        </p>
      )}
    </div>
  );
}

/**
 * How widely the variable is used, with where on request: the count in
 * words, then the places, listed as the reason Remove waits lists them.
 */
export function UsageLine({
  parts,
  usage,
}: {
  /** The variables behind the row: a type size and its line height are two. */
  parts: readonly RemovedPart[];
  usage: VariableUsageHere;
}): React.JSX.Element {
  const [listed, setListed] = React.useState(false);
  // Counted together, as the row counts them.
  const reach = usage.reachTogether(parts.map(part => part.identity));
  // Only something used has places to list.
  const used = variableRemoval(reach) === "in-use";
  return (
    <div
      className="nx-vars-editor__usage"
      role="group"
      aria-label="Where it's used"
    >
      <span className="nx-vars-editor__status">{variableStatus(reach)}</span>
      {used && !listed ? (
        <button
          type="button"
          className="nx-vars__link"
          onClick={() => setListed(true)}
        >
          Show where
        </button>
      ) : null}
      {listed ? <VariableUses parts={parts} usage={usage} /> : null}
    </div>
  );
}

/** The two colours a colour is measured against, by identity. */
const PARTNERS = [
  { identity: "color.background", name: "On Background", role: "background" },
  { identity: "color.text", name: "With Text", role: "foreground" },
] as const;

/**
 * A colour's contrast with the site's Background and Text, in light and in
 * dark, each a ratio and what it is good for. A colour with no dark value
 * keeps its light one in dark mode while Background may change, so its
 * dark line says "Same in dark mode". Background is measured with Text
 * only, and Text on Background only; a pair that cannot be read says
 * nothing.
 */
export function ColourContrast({
  token,
  tokens,
  suppliedOf,
}: {
  token: SiteToken;
  tokens: SiteTokenSet;
  suppliedOf: (identity: string) => SiteToken | undefined;
}): React.JSX.Element | null {
  const own = tokenIdentity(token);
  const pairs = PARTNERS.flatMap(partner => {
    if (partner.identity === own) return [];
    const other =
      tokens.tokens.find(
        candidate => tokenIdentity(candidate) === partner.identity
      ) ?? suppliedOf(partner.identity);
    return other === undefined ? [] : [{ ...partner, other }];
  });
  if (pairs.length === 0) return null;
  return (
    <div
      className="nx-vars-editor__contrast"
      role="group"
      aria-label="Contrast"
    >
      <span className="nx-vars-editor__label">Contrast</span>
      {pairs.map(pair => (
        <ContrastPair
          key={pair.identity}
          name={pair.name}
          colour={token}
          other={pair.other}
          onTop={pair.role === "background"}
        />
      ))}
    </div>
  );
}

/** One partner's two lines: light, then dark. */
function ContrastPair({
  name,
  colour,
  other,
  onTop,
}: {
  name: string;
  colour: SiteToken;
  other: SiteToken;
  /** Whether the colour is drawn on the other, or the other on it. */
  onTop: boolean;
}): React.JSX.Element {
  const same =
    colour.values.dark === undefined && other.values.dark !== undefined;
  return (
    <div
      className="nx-vars-editor__contrast-pair"
      role="group"
      aria-label={name}
    >
      <span className="nx-vars-editor__contrast-name">{name}</span>
      {(["light", "dark"] as const).map(mode => {
        const mine = valueIn(colour, mode);
        const theirs = valueIn(other, mode);
        const line = onTop
          ? contrastLine(mine, theirs)
          : contrastLine(theirs, mine);
        return (
          <span
            key={mode}
            className="nx-vars-editor__contrast-line"
            data-mode={mode}
            data-band={line?.band}
          >
            <ModeIcon mode={mode} />
            <span className="nx-sr-only">
              {mode === "light" ? "Light: " : "Dark: "}
            </span>
            {line === undefined ? (
              "Can't be measured"
            ) : (
              <>
                <span className="nx-vars-editor__ratio">{line.ratio}</span>{" "}
                {line.band}
              </>
            )}
            {mode === "dark" && same ? (
              <span className="nx-vars-editor__same-dark">
                {" "}
                · Same in dark mode
              </span>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

/** A variable's value in a mode, dark following light where it has none. */
function valueIn(token: SiteToken, mode: TokenMode): string {
  return mode === "dark"
    ? (token.values.dark ?? token.values.light)
    : token.values.light;
}
