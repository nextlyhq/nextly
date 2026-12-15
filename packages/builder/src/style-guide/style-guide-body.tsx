"use client";

/**
 * The style guide's sections, drawn in its frame: Colors, Text, Spacing and
 * Styles, each item a button that opens its editor in Design.
 *
 * Every sample is drawn through the renderer a page is drawn with, from the
 * canvas's own inputs: a Default text row, a type size and a text style on
 * a stand-in block, a block style and a shared style on the style sample's
 * own tiles. Colors, spacing, radius and shadows are the site's own
 * variables, read in the frame the site's sheet is loaded in.
 *
 * @module style-guide/style-guide-body
 */

import {
  resolveTokenPrefix,
  siteTextStyles,
  tokenCustomProperty,
  type BreakpointSet,
  type NamedClass,
  type SiteTextEntry,
  type SiteTextRole,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import type { CanvasInputs } from "../canvas/canvas-inputs";
import {
  EDITOR_WORDS,
  DESIGN_ORDER_WORDS,
  STYLE_GUIDE_WORDS,
} from "../glossary/editor-words";
import { styleWearers } from "../inspector/style-inspector/style-target";
import { blockLabel } from "../panels/add/inserter";
import { SHARED_LOOK_TYPE } from "../panels/design/block-look-rows";
import { blockStyleFoldId } from "../panels/design/block-looks-group";
import { SITE_TEXT_FOLD } from "../panels/design/site-text-panel";
import { TEXT_STYLES_FOLD } from "../panels/design/text-styles-section";
import {
  colourGroupFoldKey,
  SPACING_STEPS_FOLD,
} from "../panels/design/tokens-panel";
import type { DesignTab, VariableEntry } from "../panels/design/tokens-studio";
import { tailTitle, tailWords } from "../panels/design/variable-row";
import { deviceOptions } from "../shell/breakpoint-switcher";
import { useCanvasMode } from "../specimen/canvas-mirror";
import {
  sampleInputs,
  type SampleEdit,
  type SampleRender,
} from "../specimen/sample-document";
import { SampleFrame } from "../specimen/sample-frame";
import { sampleStates } from "../specimen/sample-states";
import { SampleTile } from "../specimen/style-sample";
import { TextStyleSample } from "../specimen/text-style-sample";
import { fluidRange, lengthInPx } from "../styles/fluid-size";

import { GuideBlock, siteTextNode, typeSizeNode } from "./guide-block";
import type { GuideKit } from "./style-guide-kit";
import { useStyleGuide, type StyleGuideItem } from "./style-guide-state";

/** The sections, in Design's tab order, by the id the header jumps to. */
export const GUIDE_SECTIONS: readonly {
  readonly id: string;
  readonly label: string;
}[] = [
  { id: "nx-guide-colours", label: EDITOR_WORDS.colours },
  { id: "nx-guide-text", label: EDITOR_WORDS.type },
  { id: "nx-guide-spacing", label: EDITOR_WORDS.spacing },
  { id: "nx-guide-styles", label: EDITOR_WORDS.styles },
];

interface BodyProps {
  readonly kit: GuideKit;
  readonly inputs: CanvasInputs;
  readonly tokenPrefix: string | undefined;
}

/** One item: a button that opens the item's editor in Design. */
function Item({
  item,
  label,
  className,
  describedBy,
  children,
}: {
  readonly item: StyleGuideItem;
  /** Its name where what it draws doesn't say it; else its words name it. */
  readonly label?: string;
  readonly className?: string;
  /** The id of a note beside the item that says more about it. */
  readonly describedBy?: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const { openItem } = useStyleGuide();
  return (
    <button
      type="button"
      className={["nx-guide__item", className].filter(Boolean).join(" ")}
      aria-label={label}
      aria-describedby={describedBy}
      data-guide-item={item.kind}
      onClick={() => openItem(item)}
    >
      {children}
    </button>
  );
}

/**
 * An item whose samples are drawn blocks or frames, which a button may not
 * hold: the button is the item's name, stretched over the whole item, and
 * the samples beside it take no pointer, so a click anywhere on the item is
 * a click on its name.
 */
function Stretched({
  item,
  label,
  className,
  name,
  nameClassName,
  nameLast = false,
  describedBy,
  children,
}: {
  readonly item: StyleGuideItem;
  readonly label: string;
  readonly className: string;
  readonly name: React.ReactNode;
  readonly nameClassName?: string;
  readonly nameLast?: boolean;
  readonly describedBy?: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const button = (
    <Item
      item={item}
      label={label}
      describedBy={describedBy}
      className={["nx-guide__stretch-item", nameClassName]
        .filter(Boolean)
        .join(" ")}
    >
      {name}
    </Item>
  );
  return (
    <div className={`${className} nx-guide__stretch`}>
      {nameLast ? null : button}
      {children}
      {nameLast ? button : null}
    </div>
  );
}

function Section({
  at,
  children,
}: {
  readonly at: number;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const section = GUIDE_SECTIONS[at];
  if (section === undefined) return <>{children}</>;
  return (
    <section
      className="nx-guide__section"
      id={section.id}
      aria-labelledby={`${section.id}-head`}
    >
      <h2 id={`${section.id}-head`} tabIndex={-1}>
        {section.label}
      </h2>
      {children}
    </section>
  );
}

/** A group's heading and what it holds, or a line saying it holds nothing. */
function Group({
  heading,
  count,
  children,
}: {
  readonly heading: string;
  readonly count: number;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <>
      <h3 className="nx-guide__group-head">{heading}</h3>
      {count === 0 ? (
        <p className="nx-guide__empty">{STYLE_GUIDE_WORDS.empty}</p>
      ) : (
        children
      )}
    </>
  );
}

function variableItem(
  entry: VariableEntry,
  tab: DesignTab,
  fold: string
): StyleGuideItem {
  return { kind: "variable", identity: entry.row.identity, tab, fold };
}

function Colours({ kit }: Pick<BodyProps, "kit">): React.JSX.Element {
  return (
    <Section at={0}>
      {kit.colours.length === 0 ? (
        <p className="nx-guide__empty">{STYLE_GUIDE_WORDS.empty}</p>
      ) : null}
      {kit.colours.map(group => (
        <React.Fragment key={group.name}>
          <h3 className="nx-guide__group-head">{group.name}</h3>
          <div className="nx-guide__colours">
            {group.colours.map(colour => {
              return (
                <Item
                  key={colour.identity}
                  item={{
                    kind: "variable",
                    identity: colour.identity,
                    tab: "colours",
                    fold: colourGroupFoldKey(group.name),
                  }}
                  className="nx-guide__colour"
                >
                  <span
                    className="nx-guide__swatch"
                    data-one={colour.dark === undefined ? "" : undefined}
                    aria-hidden="true"
                  >
                    <i style={{ background: colour.light }} />
                    {colour.dark === undefined ? null : (
                      <i style={{ background: colour.dark }} />
                    )}
                  </span>
                  {/* Named by what it shows, which a reader hears with
                      which value is light and which dark. */}
                  <span className="nx-guide__colour-name">
                    <b>{colour.name}</b>
                    <span className="nx-guide__value">
                      <span className="nx-guide__sr"> light </span>
                      {colour.light}
                      {colour.dark === undefined ? null : (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span className="nx-guide__sr"> dark </span>
                          {colour.dark}
                        </>
                      )}
                    </span>
                  </span>
                </Item>
              );
            })}
          </div>
        </React.Fragment>
      ))}
    </Section>
  );
}

/** The device names and widths a text style is drawn at, widest first. */
function devicesOf(breakpoints: BreakpointSet | undefined) {
  return deviceOptions(breakpoints).map(option => ({
    id: option.id,
    label: option.label,
    width: option.preview,
  }));
}

function Text({
  kit,
  inputs,
}: Omit<BodyProps, "tokenPrefix">): React.JSX.Element {
  const devices = devicesOf(guideBreakpoints(inputs));
  const library =
    inputs.siteStyles === false ? [] : (inputs.siteStyles.classes ?? []);
  // A text style's values, as the site's library holds them.
  const stylesOf = (id: string) =>
    library.find(entry => entry.id === id)?.styles ?? {};
  const captionNote = React.useId();
  return (
    <Section at={1}>
      <Group heading={EDITOR_WORDS.siteText} count={kit.siteText.length}>
        {kit.siteText.map(row => {
          const sample = (
            <span className="nx-guide__sample">
              <SiteTextSample
                role={row.role}
                label={row.label}
                entry={row.entry}
                library={library}
                inputs={inputs}
              />
            </span>
          );
          const captions = row.role === "caption";
          return (
            <Stretched
              key={row.role}
              item={{ kind: "site-text", role: row.role, fold: SITE_TEXT_FOLD }}
              label={`${row.label}: ${row.pair}`}
              className="nx-guide__row"
              name={row.label}
              nameClassName="nx-guide__muted"
              {...(captions ? { describedBy: captionNote } : {})}
            >
              {/* Captions' words are drawn with no picture, so a note of
                  where they show sits under them, apart from the sample. */}
              {captions ? (
                <span className="nx-guide__sample-cell">
                  {sample}
                  <small id={captionNote} className="nx-guide__note">
                    {STYLE_GUIDE_WORDS.captionsNote}
                  </small>
                </span>
              ) : (
                sample
              )}
              <span className="nx-guide__value" aria-hidden="true">
                {row.pair}
              </span>
            </Stretched>
          );
        })}
      </Group>
      <Group heading={STYLE_GUIDE_WORDS.typeSizes} count={kit.typeSizes.length}>
        {kit.typeSizes.map(entry => (
          <Stretched
            key={entry.row.identity}
            item={variableItem(entry, "type", "type")}
            label={`${entry.label}: ${tailWords(entry, entry.row.value)}`}
            className="nx-guide__row"
            name={entry.label}
            nameClassName="nx-guide__muted"
          >
            <span className="nx-guide__sample">
              <TypeSizeSample entry={entry} inputs={inputs} />
            </span>
            <span
              className="nx-guide__value"
              aria-hidden="true"
              // The size as written on hover, as the panel's chip has it,
              // where the row says it in px.
              title={tailTitle(entry, entry.row.value)}
            >
              {tailWords(entry, entry.row.value)}
            </span>
          </Stretched>
        ))}
      </Group>
      <Group heading={EDITOR_WORDS.textStyles} count={kit.textStyles.length}>
        {/* One column per device the site has, for the heading row and
            every style's row alike. */}
        <div
          data-devices=""
          style={
            { "--nx-guide-devices": devices.length } as React.CSSProperties
          }
        >
          <div className="nx-guide__devices" data-head="" aria-hidden="true">
            <span />
            {devices.map(device => (
              <span key={device.id}>{device.label}</span>
            ))}
          </div>
          {kit.textStyles.map(style => (
            <Stretched
              key={style.id}
              item={{
                kind: "text-style",
                id: style.id,
                fold: TEXT_STYLES_FOLD,
              }}
              label={`${style.name}: ${style.pair}`}
              className="nx-guide__devices"
              name={style.name}
              nameClassName="nx-guide__muted"
            >
              {devices.map(device => (
                <span className="nx-guide__sample" key={device.id}>
                  <TextStyleSample
                    name={`${style.name} on ${device.label}`}
                    id={style.id}
                    styles={stylesOf(style.id)}
                    width={device.width}
                    inputs={inputs}
                    canvasRoot={inputs.canvasRoot}
                  />
                </span>
              ))}
            </Stretched>
          ))}
        </div>
      </Group>
    </Section>
  );
}

function SiteTextSample({
  role,
  label,
  entry,
  library,
  inputs,
}: {
  readonly role: SiteTextRole;
  readonly label: string;
  /** The row as the site holds it: the Captions row's look is drawn from it. */
  readonly entry: SiteTextEntry | undefined;
  readonly library: readonly NamedClass[];
  readonly inputs: CanvasInputs;
}): React.JSX.Element {
  const words = role === "body" ? STYLE_GUIDE_WORDS.bodySample : label;
  const node = React.useMemo(
    () =>
      siteTextNode(
        role,
        `nx-guide-text-${role}`,
        words,
        role === "caption" ? siteTextStyles(role, entry, library) : undefined
      ),
    [role, words, entry, library]
  );
  return <GuideBlock node={node} inputs={inputs} />;
}

function TypeSizeSample({
  entry,
  inputs,
}: {
  readonly entry: VariableEntry;
  readonly inputs: CanvasInputs;
}): React.JSX.Element {
  const node = React.useMemo(
    () =>
      typeSizeNode(entry, `nx-guide-size-${entry.row.identity}`, entry.label),
    [entry]
  );
  return <GuideBlock node={node} inputs={inputs} />;
}

/** A length's bar: as wide as the value, a fluid one's growth shown paler. */
function Bars({ value }: { readonly value: string }): React.JSX.Element {
  const range = fluidRange(value);
  const px = lengthInPx(value);
  const from = range?.minPx ?? px ?? 0;
  const to = range?.maxPx ?? from;
  return (
    <span className="nx-guide__bars" aria-hidden="true">
      <i className="nx-guide__bar" style={{ width: `${from * 2}px` }} />
      {to > from ? (
        <i
          className="nx-guide__bar"
          data-grows=""
          style={{ width: `${(to - from) * 2}px` }}
        />
      ) : null}
    </span>
  );
}

function Spacing({
  kit,
  tokenPrefix,
}: Omit<BodyProps, "inputs">): React.JSX.Element {
  const { prefix } = resolveTokenPrefix(tokenPrefix);
  // The site's own variable, as the site's sheet writes it in the frame:
  // under its identity, which a rename doesn't change.
  const variable = (name: string) =>
    `var(${tokenCustomProperty(name, prefix)})`;
  const rows = (entries: readonly VariableEntry[], fold: string) =>
    entries.map(entry => {
      const words = tailWords(entry, entry.row.value);
      return (
        <Item
          key={entry.row.identity}
          item={variableItem(entry, "spacing", fold)}
          className="nx-guide__bar-row"
        >
          <span>{entry.label}</span>
          <Bars value={entry.row.value} />
          <span className="nx-guide__value">{words}</span>
        </Item>
      );
    });
  return (
    <Section at={2}>
      <Group
        heading={DESIGN_ORDER_WORDS.spacingSteps}
        count={kit.spacingSteps.length}
      >
        {rows(kit.spacingSteps, SPACING_STEPS_FOLD)}
      </Group>
      <Group heading={EDITOR_WORDS.spacing} count={kit.spacing.length}>
        {rows(kit.spacing, "spacing")}
      </Group>
      <Group heading={STYLE_GUIDE_WORDS.radius} count={kit.radius.length}>
        <div className="nx-guide__tiles">
          {kit.radius.map(entry => {
            const words = tailWords(entry, entry.row.value);
            return (
              <Item
                key={entry.row.identity}
                item={variableItem(entry, "spacing", "radius")}
                className="nx-guide__tile"
              >
                <i
                  className="nx-guide__shape"
                  style={{ borderRadius: variable(entry.row.identity) }}
                  aria-hidden="true"
                />
                <span>{entry.label}</span>
                <small className="nx-guide__value">{words}</small>
              </Item>
            );
          })}
        </div>
      </Group>
      <Group heading={STYLE_GUIDE_WORDS.shadows} count={kit.shadows.length}>
        <div className="nx-guide__tiles">
          {kit.shadows.map(entry => (
            <Item
              key={entry.row.identity}
              item={variableItem(entry, "spacing", "shadows")}
              className="nx-guide__tile"
            >
              <i
                className="nx-guide__shape"
                data-shadow=""
                style={{ boxShadow: variable(entry.row.identity) }}
                aria-hidden="true"
              />
              <span>{entry.label}</span>
            </Item>
          ))}
        </div>
      </Group>
    </Section>
  );
}

/**
 * The site's devices, as the canvas draws the page at them, else as the
 * site's sheet states them, as the style editor's sample reads them.
 */
export function guideBreakpoints(
  inputs: Pick<CanvasInputs, "render" | "siteStyles">
): BreakpointSet | undefined {
  return (
    inputs.render?.styleContext?.breakpoints ??
    (inputs.siteStyles === false ? undefined : inputs.siteStyles.breakpoints)
  );
}

function Styles({
  kit,
  inputs,
}: Omit<BodyProps, "tokenPrefix">): React.JSX.Element {
  const breakpoints = guideBreakpoints(inputs);
  const library =
    inputs.siteStyles === false ? [] : (inputs.siteStyles.classes ?? []);
  return (
    <Section at={3}>
      {kit.blockStyles.map(group => {
        const title = blockLabel(group.blockType);
        return (
          <Group
            key={group.blockType}
            heading={title}
            count={group.rows.length}
          >
            {group.rows.map(row => (
              <Stretched
                key={row.id}
                item={{
                  kind: "look",
                  look: { id: row.id, blockType: group.blockType },
                  fold: blockStyleFoldId(group.blockType),
                }}
                label={`${title} style ${row.name}${row.starred ? `, ${STYLE_GUIDE_WORDS.default}` : ""}`}
                className="nx-guide__style"
                nameClassName="nx-guide__style-name"
                name={
                  <>
                    {row.name}
                    {row.starred ? (
                      <small>★ {STYLE_GUIDE_WORDS.default}</small>
                    ) : null}
                  </>
                }
              >
                <LookTiles
                  name={row.name}
                  edit={{
                    id: row.id,
                    blockType: group.blockType,
                    own: row.own,
                    styles: row.styles,
                  }}
                  breakpoints={breakpoints}
                  inputs={inputs}
                />
              </Stretched>
            ))}
          </Group>
        );
      })}
      <Group
        heading={STYLE_GUIDE_WORDS.sharedStyles}
        count={kit.sharedStyles.length}
      >
        <div className="nx-guide__cards">
          {kit.sharedStyles.map(row => {
            const blockType =
              styleWearers(inputs.document, library, row.id).types[0] ??
              SHARED_SAMPLE_TYPE;
            return (
              <Stretched
                key={row.id}
                item={{
                  kind: "look",
                  look: { id: row.id, blockType: SHARED_LOOK_TYPE },
                }}
                label={`${STYLE_GUIDE_WORDS.sharedStyles}: ${row.name}`}
                className="nx-guide__card"
                nameClassName="nx-guide__card-name"
                name={row.name}
                nameLast
              >
                <LookTiles
                  name={row.name}
                  edit={{
                    id: row.id,
                    blockType,
                    own: false,
                    styles: row.styles,
                  }}
                  baseOnly
                  breakpoints={undefined}
                  inputs={inputs}
                />
              </Stretched>
            );
          })}
        </div>
      </Group>
    </Section>
  );
}

/**
 * What a look's tiles are drawn with: the canvas's inputs as they are, or,
 * for a block type's own look, with the ★ another look carries left off,
 * as the style editor's sample draws it, since a block wearing no look
 * wears the ★ one.
 */
export function lookTileInputs(
  inputs: CanvasInputs,
  edit: SampleEdit
): SampleRender {
  return edit.own ? sampleInputs(inputs, edit) : inputs;
}

/**
 * A look drawn in each of its states, in a frame of its own, as the style
 * editor's sample draws it: each sample's sheet names its blocks as every
 * other sample's does, so in one shared frame one style's rules (a ★ look's
 * among them) would reach the others' blocks.
 */
function LookTiles({
  name,
  edit,
  baseOnly = false,
  breakpoints,
  inputs,
}: {
  readonly name: string;
  readonly edit: SampleEdit;
  /** Normal alone, as a shared style's card draws it. */
  readonly baseOnly?: boolean;
  readonly breakpoints: BreakpointSet | undefined;
  readonly inputs: CanvasInputs;
}): React.JSX.Element {
  const drawnWith = React.useMemo(
    () => lookTileInputs(inputs, edit),
    [inputs, edit]
  );
  const mode = useCanvasMode(inputs.canvasRoot);
  const tiles = (
    <span className="nx-sample-tiles">
      {(baseOnly
        ? (["base"] as const)
        : sampleStates({
            blockType: edit.blockType,
            styles: edit.styles,
            editing: "base",
            breakpoints,
          })
      ).map(state => (
        <SampleTile
          key={state}
          name={name}
          edit={edit}
          state={state}
          current={false}
          inputs={drawnWith}
        />
      ))}
    </span>
  );
  const sheet = inputs.siteStyles === false ? undefined : inputs.siteStyles;
  return (
    <SampleFrame
      title={`${name}, ${STYLE_GUIDE_WORDS.title}`}
      canvasRoot={inputs.canvasRoot}
      mode={mode}
      accent={undefined}
      tokenPrefix={sheet?.tokens?.prefix ?? sheet?.tokenPrefix}
    >
      <style>{LOOK_TILES}</style>
      {tiles}
    </SampleFrame>
  );
}

/** A look's tiles in one row. */
const LOOK_TILES =
  ".nx-sample-tiles { grid-template-columns: none; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); }";

/**
 * The block a shared style worn by nothing on the page is drawn on, as its
 * editor's sample draws it: a Box, holding a heading and text.
 */
const SHARED_SAMPLE_TYPE = "core/box";

export function StyleGuideBody({
  kit,
  inputs,
  tokenPrefix,
}: BodyProps): React.JSX.Element {
  return (
    <div className="nx-guide">
      <Colours kit={kit} />
      <Text kit={kit} inputs={inputs} />
      <Spacing kit={kit} tokenPrefix={tokenPrefix} />
      <Styles kit={kit} inputs={inputs} />
    </div>
  );
}
