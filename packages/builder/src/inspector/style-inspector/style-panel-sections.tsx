"use client";

/**
 * The Style tab's sections: the accordion of sections a block offers, each
 * section's heading and fields, the background's overlay fields offered only
 * over an image, and "CSS properties" last.
 *
 * @module style-panel-sections
 */
import {
  findNode,
  PADDING_PRESET_PROP,
  paintsBackgroundImage,
  type NodeStyles,
  type StyleValues,
  type StyleLeaf,
} from "@nextlyhq/blocks-engine";
import { Accordion, AccordionContent, AccordionItem } from "@nextlyhq/ui";
import * as React from "react";

import {
  useAllowedEdits,
  type EditorAllowedEdits,
} from "../../rights/editor-rights";
import { styleSectionHeldForRole } from "../../rights/style-edit-kind";
import type { ParentArrangement } from "../../styles/plain-layout";
import type { StyleProvenance } from "../../styles/style-provenance";
import { ChoiceLineSubject } from "../choice-line";
import type { BlockFamily, InspectorSectionKey } from "../inspector-sections";
import { useTabFolds } from "../panel-folds-context";
import { SectionHeading } from "../panel-section";
import {
  SettingSlot,
  sectionShown,
  useReportStyle,
  useSettingsMatch,
} from "../settings-filter";

import { CssPropertiesSection, useAddedProperties } from "./add-css-property";
import { BackgroundImageReveal } from "./background-image-control";
import { SHORTCUT_IDS } from "./block-shortcuts-field";
import { ContentWidthFields } from "./content-width-fields";
import {
  arrangeCssProperties,
  CSS_PROPERTIES_SECTION,
  offersArrange,
} from "./css-properties";
import { FocalFrame } from "./focal-frame";
import { NamedWidthLine } from "./named-width-line";
import { NamedWidthPicks } from "./named-width-picks";
import {
  ArrangeFields,
  arrangedAway,
  SPACE_PROPERTIES,
  useArrangeReading,
  type ArrangeReading,
} from "./plain-layout-controls";
import {
  HEIGHT_SLOT_IDS,
  HeightChoicesOffered,
  InsideParentFields,
  offersHeightChoices,
  SizeHeightFields,
  useDrawnChildRows,
  useWidthPlace,
  type WidthPlace,
} from "./plain-parent-controls";
import { SectionHeld } from "./section-held";
import { spacingRings } from "./spacing-box";
import { SpacingRows } from "./spacing-box-fields";
import {
  BlockShortcutsFields,
  BlockPresetsOver,
  SpacerHeightPresets,
} from "./style-block-shortcuts";
import {
  StyleTargetContext,
  type StyleFieldSurroundings,
} from "./style-field-surroundings";
import { fieldStyles } from "./style-field-target";
import { StyleIconFields } from "./style-icon-fields";
import {
  setCount,
  type InspectedStyleProperty,
  type StyleSection,
} from "./style-inspector";
import { StylePropertyFields } from "./style-property-fields";
import type { StyleTarget } from "./style-target";
import { TextStylePicker } from "./text-style-picker";

/**
 * The panel's sections, each folding on its own and remembered as the author
 * left it (`panel-folds`), with the block's picture and fit for the focal
 * point drawn over it, and "CSS properties" last: what each section's tier
 * doesn't show unasked is added there (`css-properties`).
 */
export function StyleSections({
  sections,
  readOnlyReason,
  surroundings,
  fit,
  report,
}: {
  sections: readonly StyleSection[];
  readOnlyReason: React.ComponentProps<
    typeof StyleSectionItem
  >["readOnlyReason"];
  surroundings: StyleFieldSurroundings;
  fit: string | undefined;
  /** What the panel's filter is told beside the sections drawn here. */
  report: {
    readonly shared: boolean;
    readonly styles: unknown;
    readonly parent: ParentArrangement | undefined;
    /** The block's family, which decides a line's Width choices. */
    readonly family?: BlockFamily | undefined;
  };
}): React.JSX.Element {
  // The picture lent from above, with the fit in force here.
  const { picture, position } = React.useContext(FocalFrame);
  const match = useSettingsMatch();
  const target = React.useContext(StyleTargetContext);
  const layout = sections.find(offersArrange);
  // Read here as Layout reads it, so what Arrange draws stays out of CSS
  // properties only while Arrange draws it.
  const reading = useArrangeReading(surroundings, layout !== undefined);
  // No reading is no Arrange (Columns draws its own layout), so nothing of
  // Layout is Arrange's to keep.
  const arranges = reading !== undefined && reading.arrange.mode !== "custom";
  const added = useAddedProperties(surroundings.nodeId);
  const keeping = useKeptRows(surroundings.nodeId);
  const { kept } = keeping;
  const revealed = useRevealedRows(surroundings.nodeId);
  const arranged = arrangeCssProperties(sections, {
    blockType:
      target.kind === "block"
        ? findNode(surroundings.editor.document.nodes, surroundings.nodeId)
            ?.type
        : undefined,
    arranges,
    added: added.added,
    kept,
  });
  // Where the block's Width field is drawn: under "Inside its parent"'s
  // Width, or in Size where that section draws no Width.
  const { widthPlace, placed } = usePlacedWidth(
    arranged.sections,
    surroundings
  );
  // Kept from what the sections draw, not from what is set: a row held in
  // CSS properties was never drawn in its section.
  useKeepDrawn(keeping, placed);
  // What the panel's filter keeps in Style: what these controls draw.
  useReportStyle(
    surroundings.nodeId,
    sections,
    report.shared,
    report.styles,
    report.parent,
    arranges,
    added.added,
    kept,
    widthPlace,
    report.family
  );
  // Drawn wherever the block has any Style section, so the tab always ends
  // the same way.
  const css = sections.length === 0 ? undefined : arranged.extras;
  const { open, onOpenChange } = useTabFolds("style", styleFolds(placed, css));
  // What the person's role lets them change: a section none of whose
  // properties they may set is held, saying why.
  const heldFor = useHeldReasons(readOnlyReason);
  return (
    <RevealedRows.Provider value={revealed}>
      <HeightChoicesOffered.Provider value={offersHeightChoices(placed)}>
        <NamedWidthPicks surroundings={surroundings}>
          <FocalFrame.Provider value={{ picture, position, fit }}>
            <Accordion
              type="multiple"
              value={open}
              onValueChange={onOpenChange}
            >
              {placed.map(section => (
                <StyleSectionItem
                  // Keyed by group alone, so a closed section whose heading reads
                  // the same is kept as it is for the next block. What a field
                  // holds is keyed by node inside it (`SectionBody`).
                  key={section.key}
                  section={section}
                  open={open.includes(section.key)}
                  hidden={!sectionShown(match, "style", section.key)}
                  {...heldFor(section.properties.map(each => each.property))}
                  {...surroundings}
                />
              ))}
              {css === undefined ? null : (
                <CssPropertiesSection
                  extras={css}
                  added={added}
                  readOnlyReason={
                    heldFor(css.map(each => each.row.property)).readOnlyReason
                  }
                  surroundings={surroundings}
                />
              )}
            </Accordion>
          </FocalFrame.Provider>
        </NamedWidthPicks>
      </HeightChoicesOffered.Provider>
    </RevealedRows.Provider>
  );
}

/**
 * The rows the block's family keeps out of view that have been drawn in
 * their section, holding a value, while this block is selected: cleared, they
 * stay drawn, so the field the author is using doesn't vanish under them.
 * Panel state, like the folds; it starts empty for the next block.
 */
function useKeptRows(nodeId: string): KeptRows {
  const [held, setHeld] = React.useState<{
    readonly nodeId: string;
    readonly ids: ReadonlySet<string>;
  }>(() => ({ nodeId, ids: EMPTY_SET }));
  // Another block selected starts afresh, so coming back to this one later
  // finds its rows folded again rather than as they were left.
  if (held.nodeId !== nodeId) setHeld({ nodeId, ids: EMPTY_SET });
  const keep = React.useCallback(
    (ids: readonly string[]) =>
      setHeld(current => {
        const next = new Set(current.nodeId === nodeId ? current.ids : []);
        const before = next.size;
        for (const id of ids) next.add(id);
        return current.nodeId === nodeId && next.size === before
          ? current
          : { nodeId, ids: next };
      }),
    [nodeId]
  );
  return { kept: held.nodeId === nodeId ? held.ids : EMPTY_SET, keep };
}

/** The rows kept in their sections, and how to keep more. */
interface KeptRows {
  readonly kept: ReadonlySet<string>;
  readonly keep: (ids: readonly string[]) => void;
}

/** Keeps the folded rows the arranged sections draw, once drawn. */
function useKeepDrawn(
  { keep }: KeptRows,
  sections: readonly StyleSection[]
): void {
  const signature = sections
    .flatMap(section => section.properties)
    .filter(property => property.folded === "add")
    .map(property => property.property)
    .join(",");
  React.useEffect(() => {
    if (signature !== "") keep(signature.split(","));
  }, [keep, signature]);
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * The elements whose content is an external resource the box fits, which is
 * where the media fit properties show without being asked for. Not
 * `<picture>`: it only chooses a source, and the `<img>` inside it is the
 * element `object-fit` applies to.
 */
const REPLACED_ELEMENTS: ReadonlySet<string> = new Set([
  "img",
  "video",
  "iframe",
  "embed",
  "object",
  "canvas",
]);

/** Whether the block renders as one of {@link REPLACED_ELEMENTS}. */
export function rendersMedia(
  renderedTag: string | undefined,
  renderedPicture?: string
): boolean {
  // A replaced element, or a picture of the block's own inside a link or a
  // figure: a captioned or linked image's root is not the image.
  if (renderedPicture !== undefined) return true;
  return renderedTag !== undefined && REPLACED_ELEMENTS.has(renderedTag);
}

/**
 * Whether the block is known to draw a picture: an image, or a picture of
 * its own inside a link or a figure. Not before the canvas has said what the
 * block draws, nor where there is no block on it.
 */
export function drawsPicture(
  renderedTag: string | undefined,
  renderedPicture?: string
): boolean {
  return renderedPicture !== undefined || renderedTag === "img";
}

/** The props one section is drawn from. */
type StyleSectionItemProps = {
  section: StyleSection;
  /** Whether it is the section open, whose fields are drawn. */
  open: boolean;
  /** Whether the panel's filter keeps nothing in it, so it is not drawn. */
  hidden: boolean;
  /** Why every control is read-only. */
  readOnlyReason: string | undefined;
  /**
   * Why the person's role holds the section, said above its fields; the
   * same sentence as `readOnlyReason` where it is the role that holds it.
   */
  roleReason?: string | undefined;
} & StyleFieldSurroundings;

/** A section's read-only reason, and its role's where the role holds it. */
type HeldReasons = {
  readOnlyReason: string | undefined;
  roleReason: string | undefined;
};

/**
 * A section's reasons by the properties it sets: a lock's reason where one
 * holds the design, else the role's, where the person may set none of them.
 */
function useHeldReasons(
  readOnlyReason: string | undefined
): (properties: readonly string[]) => HeldReasons {
  const allowed: EditorAllowedEdits = useAllowedEdits();
  // A shared style is the site's design, held by its own permission and
  // locks: the page's switches hold only a block's own styles.
  const block = React.useContext(StyleTargetContext).kind === "block";
  return properties => {
    if (readOnlyReason !== undefined || !block) {
      return { readOnlyReason, roleReason: undefined };
    }
    const roleReason = styleSectionHeldForRole(allowed, properties);
    return { readOnlyReason: roleReason, roleReason };
  };
}

/**
 * Whether a section draws nothing new: closed both times, it draws only its
 * heading, so it is drawn again only when what the heading says changes. An
 * open section draws its fields, which read everything, and is always drawn.
 */
function sameClosedSection(
  before: StyleSectionItemProps,
  after: StyleSectionItemProps
): boolean {
  if (before.open || after.open) return false;
  return (
    before.hidden === after.hidden &&
    before.section.key === after.section.key &&
    before.section.label === after.section.label &&
    setCount(before.section.properties) === setCount(after.section.properties)
  );
}

/**
 * One section: its heading, and while it is open, its fields.
 *
 * **The header marks a section that holds values** with how many ("Spacing
 * · 2 set"), a dot and the words "has changes" for a screen reader, so an
 * author can see which sections they have touched without opening each one,
 * and the dot is never colour alone.
 *
 * Kept as it is while it stays closed and its heading reads the same, so a
 * selection rebuilds only the sections that change: the open one, and any
 * whose count changes.
 */
const StyleSectionItem: React.NamedExoticComponent<StyleSectionItemProps> =
  React.memo(function StyleSectionItem({
    section,
    open: _open,
    hidden,
    readOnlyReason,
    roleReason,
    ...surroundings
  }: StyleSectionItemProps): React.JSX.Element {
    return (
      <AccordionItem
        value={section.key}
        data-section={section.key}
        hidden={hidden}
      >
        <SectionHeading
          label={section.label}
          holds={setCount(section.properties)}
        />
        <AccordionContent>
          <SectionBody
            // Keyed by node: what a field holds stays with the block it was
            // for, and the next block's fields start from its own values.
            key={surroundings.nodeId}
            section={section}
            readOnlyReason={readOnlyReason}
            roleReason={roleReason}
            {...surroundings}
          />
        </AccordionContent>
      </AccordionItem>
    );
  }, sameClosedSection);

/**
 * Padding and Margin's rows, which the filter keeps them by: a Section's
 * Padding steps are its stored step's place too.
 */
const SPACING_IDS: readonly string[] = [
  "margin",
  "padding",
  PADDING_PRESET_PROP,
];

/** The block's settings Content width draws, which the filter keeps it by. */
const CONTENT_WIDTH_IDS: readonly string[] = ["contained", "contentWidth"];

/**
 * The Size shortcuts drawn at the top of the section, which the filter keeps
 * them by. A Section's Full screen is drawn over Min height, in its row.
 */
const SHORTCUTS: readonly string[] = [
  SHORTCUT_IDS.size,
  SHORTCUT_IDS.fullWidth,
];

/**
 * A section's properties drawn: those that show unasked and apply, and those
 * holding a value. While the panel is filtered the same rows stay mounted,
 * hidden where the filter keeps nothing of them, so an unsaved or refused
 * value outlives the search. The rest are added in "CSS properties".
 */
function shownProperties(
  properties: readonly InspectedStyleProperty[]
): readonly InspectedStyleProperty[] {
  return properties.filter(property => property.common);
}

/**
 * An open section's fields: its common properties and any that hold a value.
 */
function SectionBody({
  section,
  readOnlyReason,
  roleReason,
  orientation,
  nodeId,
  state,
  breakpoint,
  editor,
  policy,
  tokens,
  prefersDark,
  provenanceOf,
  editing,
  onChooseForm,
  breakpoints,
}: Omit<StyleSectionItemProps, "open" | "hidden">): React.JSX.Element {
  const readOnly = readOnlyReason !== undefined;
  const surroundings: StyleFieldSurroundings = {
    orientation,
    nodeId,
    state,
    breakpoint,
    editor,
    policy,
    tokens,
    prefersDark,
    provenanceOf,
    editing,
    onChooseForm,
    breakpoints,
  };
  const { shown, arrange, widthRow } = useSectionRows(section, surroundings);
  const { revealed, reveal } = React.useContext(RevealedRows);
  return (
    <>
      {/* Why the person's role holds the section, above its fields. */}
      {roleReason === undefined ? null : (
        <p className="nx-inspector__held-reason">{roleReason}</p>
      )}
      <SectionFields
        sectionKey={section.key}
        shown={shown}
        widthRow={widthRow}
        readOnly={readOnly}
        surroundings={surroundings}
        arrange={arrange}
        revealed={revealed}
        onReveal={reveal}
      />
    </>
  );
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The rows a section's own button brought into view ("+ Image"), or that
 * were drawn holding a value, for the selected block: held above the
 * sections, so a section closing and opening again keeps them.
 */
const RevealedRows: React.Context<{
  readonly revealed: ReadonlySet<string>;
  readonly reveal: (property: string) => void;
}> = React.createContext({ revealed: NONE, reveal: (_property: string) => {} });

/** The rows brought into view on one block, while it stays selected. */
function useRevealedRows(
  nodeId: string
): React.ContextType<typeof RevealedRows> {
  const [held, setHeld] = React.useState<{
    readonly nodeId: string;
    readonly ids: ReadonlySet<string>;
  }>(() => ({ nodeId, ids: NONE }));
  // Another block selected starts afresh, as the kept rows do.
  if (held.nodeId !== nodeId) setHeld({ nodeId, ids: NONE });
  const reveal = React.useCallback(
    (property: string) =>
      setHeld(current => {
        const ids = current.nodeId === nodeId ? current.ids : NONE;
        return ids.has(property)
          ? current
          : { nodeId, ids: new Set([...ids, property]) };
      }),
    [nodeId]
  );
  const revealed = held.nodeId === nodeId ? held.ids : NONE;
  return React.useMemo(() => ({ revealed, reveal }), [revealed, reveal]);
}

/**
 * Whether a row waits behind its section's own button: the block's kind
 * keeps it out of view, the author hasn't brought it in, and no image is set
 * for it: none stored here or at another device or state, and none reaching
 * it from a shared style or the block's defaults.
 */
function waitsBehindButton(
  property: InspectedStyleProperty,
  revealed: ReadonlySet<string>,
  surroundings: StyleFieldSurroundings,
  target: StyleTarget
): boolean {
  return (
    property.folded === "reveal" &&
    !property.set &&
    !revealed.has(property.property) &&
    !imageReaches(surroundings, target)
  );
}

/**
 * Whether a background image is set for what is edited: stored at any device
 * or state of the target, or the image that wins here naming one. The image
 * and the gradient both write `background-image`; only an image's value
 * reads a `url(` (or a variable, which may stand for one).
 */
function imageReaches(
  surroundings: StyleFieldSurroundings,
  target: StyleTarget
): boolean {
  const { styles } = fieldStyles(
    target,
    surroundings.editor,
    surroundings.nodeId
  );
  if (anyAddress(styles, values => backgroundAt(values) !== undefined)) {
    return true;
  }
  const answer = surroundings.provenanceOf(BACKGROUND_IMAGE_LEAF);
  if (answer === undefined || answer.provenance.kind === "unset") return false;
  const { value } = answer.provenance.entry;
  return (
    paintsBackgroundImage("url", value) &&
    (typeof value !== "string" || /url\(/i.test(value))
  );
}

/**
 * A section's rows drawn, with Layout's Arrange: the rows a section's plain
 * controls draw leave (Arrange's, and Inside its parent's Fill / Fit /
 * Fixed), and the panel's filter hides what it doesn't keep.
 */
function useSectionRows(
  section: StyleSection,
  surroundings: StyleFieldSurroundings
): {
  shown: readonly InspectedStyleProperty[];
  arrange: ArrangedSection["arrange"];
  widthRow: InspectedStyleProperty | undefined;
} {
  const reading = useArrangeReading(surroundings, offersArrange(section));
  const drawn = useDrawnChildRows(surroundings);
  const arranged = arrangedSection(section.properties, reading);
  const listed = withoutDrawn(section.key, arranged.listed, drawn);
  return {
    shown: shownProperties(listed),
    arrange: arranged.arrange,
    // Placed here by `withWidthPlaced`, drawn under Width by the lead.
    widthRow:
      section.key === "inside-parent"
        ? section.properties.find(
            property => property.property === WIDTH_PROPERTY
          )
        : undefined,
  };
}

/**
 * "Inside its parent"'s rows, less those its Fill / Fit / Fixed draw, and
 * less the Width field, which is drawn under Width (`SectionLead`).
 */
function withoutDrawn(
  key: InspectorSectionKey,
  listed: readonly InspectedStyleProperty[],
  drawn: ReadonlySet<string>
): readonly InspectedStyleProperty[] {
  if (key !== "inside-parent") return listed;
  return listed.filter(
    property =>
      !drawn.has(property.property) && property.property !== WIDTH_PROPERTY
  );
}

/** The property a block's width is stored as, Size's Width field. */
const WIDTH_PROPERTY = "width";

/**
 * The Style tab's sections as its folds know them: each drawn section, and
 * CSS properties where the block has any section.
 */
function styleFolds(
  placed: readonly StyleSection[],
  css: ReturnType<typeof arrangeCssProperties>["extras"] | undefined
): { key: string; label: string }[] {
  return [
    ...placed.map(section => ({ key: section.key, label: section.label })),
    ...(css === undefined ? [] : [CSS_PROPERTIES_SECTION]),
  ];
}

/** Where the Width field is drawn, and the sections with it placed there. */
function usePlacedWidth(
  sections: readonly StyleSection[],
  surroundings: StyleFieldSurroundings
): { widthPlace: WidthPlace; placed: readonly StyleSection[] } {
  const widthPlace = useWidthPlace(
    surroundings,
    sections.some(section => section.key === "inside-parent")
  );
  return { widthPlace, placed: withWidthPlaced(sections, widthPlace) };
}

/**
 * The sections with the Width field where {@link useWidthPlace} says it
 * belongs: in Size where "Inside its parent" draws no Width, else moved into
 * "Inside its parent", whose Width draws it while it reads Fixed or Custom
 * (and while it is being typed in). Size keeps the rest of its rows (Min
 * width and Max width among them).
 */
function withWidthPlaced(
  sections: readonly StyleSection[],
  place: WidthPlace
): readonly StyleSection[] {
  if (place === "size") return sections;
  const field = sections
    .find(section => section.key === "size")
    ?.properties.find(property => property.property === WIDTH_PROPERTY);
  if (field === undefined) return sections;
  return sections.flatMap(section => {
    if (section.key === "size") {
      const properties = section.properties.filter(
        property => property !== field
      );
      // A section with nothing left in it is not drawn.
      return properties.length === 0 ? [] : [{ ...section, properties }];
    }
    if (section.key === "inside-parent") {
      return [{ ...section, properties: [...section.properties, field] }];
    }
    return [section];
  });
}

/** A Layout section's raw rows, and the Arrange drawn above them. */
interface ArrangedSection {
  readonly listed: readonly InspectedStyleProperty[];
  readonly arrange:
    | {
        readonly reading: ArrangeReading;
        readonly spacing: readonly InspectedStyleProperty[];
      }
    | undefined;
}

/**
 * A container's Layout says its arrangement in plain words. Arrange's rows
 * hold the properties it draws, so they leave the raw rows, except
 * while it reads Custom, when the raw rows are what hold it.
 */
function arrangedSection(
  properties: readonly InspectedStyleProperty[],
  reading: ArrangeReading | undefined
): ArrangedSection {
  if (reading === undefined) return { listed: properties, arrange: undefined };
  if (reading.arrange.mode === "custom") {
    return { listed: properties, arrange: { reading, spacing: [] } };
  }
  const { mode } = reading.arrange;
  return {
    listed: properties.filter(property => !arrangedAway(property, mode)),
    arrange: {
      reading,
      spacing: properties.filter(property =>
        SPACE_PROPERTIES.has(property.property)
      ),
    },
  };
}

/**
 * What a section draws above its rows: Layout's Content width and Arrange,
 * Inside its parent's Width, Size's shortcuts.
 */
function SectionLead({
  sectionKey,
  surroundings,
  arrange,
  widthRow,
}: {
  sectionKey: InspectorSectionKey;
  surroundings: StyleFieldSurroundings;
  arrange: ArrangedSection["arrange"];
  /** Size's Width field, where "Inside its parent" draws it under Width. */
  widthRow?: InspectedStyleProperty | undefined;
}): React.JSX.Element | null {
  if (sectionKey === "layout") {
    return <LayoutLead surroundings={surroundings} arrange={arrange} />;
  }
  if (sectionKey === "inside-parent") {
    return (
      <InsideParentFields
        surroundings={surroundings}
        widthField={
          widthRow === undefined ? undefined : (
            <StylePropertyFields
              property={widthRow}
              namesSection={false}
              {...surroundings}
            />
          )
        }
      />
    );
  }
  // In a style editor, the style's own icon and its place, above Size and
  // Gap; nothing on a block's own Style tab, whose icon is content.
  if (sectionKey === "icon") return <StyleIconFields />;
  // The block's text style first: the whole look its other fields adjust.
  if (sectionKey === "typography") {
    return <TextStylePicker surroundings={surroundings} />;
  }
  if (sectionKey !== "size") return null;
  return (
    <SettingSlot tab="style" ids={SHORTCUTS}>
      <BlockShortcutsFields surroundings={surroundings} />
    </SettingSlot>
  );
}

/** What leads a Layout section: Content width, then a container's Arrange. */
function LayoutLead({
  surroundings,
  arrange,
}: {
  surroundings: StyleFieldSurroundings;
  arrange: ArrangedSection["arrange"];
}): React.JSX.Element {
  return (
    <>
      <SettingSlot tab="style" ids={CONTENT_WIDTH_IDS}>
        <ContentWidthFields surroundings={surroundings} />
      </SettingSlot>
      {arrange === undefined ? null : (
        <ArrangeFields
          surroundings={surroundings}
          reading={arrange.reading}
          spacing={arrange.spacing}
        />
      )}
    </>
  );
}

/**
 * A section's fields: Padding and Margin's rows where the section draws
 * them, then each shown property as before.
 */
function SectionFields({
  sectionKey,
  shown,
  widthRow,
  readOnly,
  surroundings,
  arrange,
  revealed,
  onReveal,
}: {
  sectionKey: InspectorSectionKey;
  shown: readonly InspectedStyleProperty[];
  /** Size's Width field, drawn under Inside its parent's Width. */
  widthRow?: InspectedStyleProperty | undefined;
  readOnly: boolean;
  surroundings: StyleFieldSurroundings;
  /** A container's Arrange, with the space fields it draws. */
  arrange?: ArrangedSection["arrange"];
  /** The rows its own button brought into view. */
  revealed?: ReadonlySet<string>;
  /** Bring a row waiting behind its section's button into view. */
  onReveal?: (property: string) => void;
}): React.JSX.Element {
  const target = React.useContext(StyleTargetContext);
  const fields = React.useRef<HTMLFieldSetElement>(null);
  // A row drawn in place of its button stays drawn while the block is
  // selected, so removing the image doesn't take the field from under focus.
  const shownFolds = shown
    .filter(
      property =>
        property.folded === "reveal" &&
        !(revealed ?? NONE).has(property.property) &&
        !waitsBehindButton(property, revealed ?? NONE, surroundings, target)
    )
    .map(property => property.property)
    .join(",");
  React.useEffect(() => {
    if (shownFolds === "") return;
    for (const property of shownFolds.split(",")) onReveal?.(property);
  }, [shownFolds, onReveal]);
  const [focusRow, setFocusRow] = React.useState<string | undefined>();
  // Focus goes to the row the button brought in, which took its place.
  React.useEffect(() => {
    if (focusRow === undefined) return;
    setFocusRow(undefined);
    fields.current
      ?.querySelector<HTMLElement>(
        `[data-property="${focusRow}"] :is(button, input, [role="combobox"]):not([disabled])`
      )
      ?.focus();
  }, [focusRow]);
  const rings = sectionKey === "spacing" ? spacingRings(shown) : undefined;

  return (
    <fieldset ref={fields} className="nx-inspector__fields" disabled={readOnly}>
      {/* The block drawn, so a choice's explanation line goes once another
          block is selected. */}
      <ChoiceLineSubject.Provider value={surroundings.nodeId}>
        <SectionHeld.Provider value={readOnly}>
          <SectionLead
            sectionKey={sectionKey}
            surroundings={surroundings}
            arrange={arrange}
            widthRow={widthRow}
          />
          {rings === undefined ? null : (
            <SettingSlot tab="style" ids={SPACING_IDS}>
              <SpacingRows
                margin={rings.margin}
                padding={rings.padding}
                surroundings={surroundings}
              />
            </SettingSlot>
          )}
          {(rings?.rest ?? shown).map(property => (
            <SettingSlot
              key={`${surroundings.nodeId}:${property.property}`}
              tab="style"
              ids={slotIdsOf(sectionKey, property.property)}
            >
              {waitsBehindButton(
                property,
                revealed ?? NONE,
                surroundings,
                target
              ) ? (
                <BackgroundImageReveal
                  onReveal={() => {
                    onReveal?.(property.property);
                    setFocusRow(property.property);
                  }}
                />
              ) : (
                <ShownRow
                  property={property}
                  sectionKey={sectionKey}
                  surroundings={surroundings}
                  target={target}
                />
              )}
            </SettingSlot>
          ))}
          {/* A section showing no row says nothing more: its header names it,
            and "Add CSS property" offers what it can hold. */}
        </SectionHeld.Provider>
      </ChoiceLineSubject.Provider>
    </fieldset>
  );
}

/**
 * The ids the settings search keeps a shown row by: Min height's for a
 * Section's Full screen too, which is drawn over it, and Size's Height's for
 * its Fill / Fit / Fixed too, drawn with it as one row.
 */
function slotIdsOf(
  sectionKey: InspectorSectionKey,
  property: string
): readonly string[] {
  if (property === "minHeight") return [property, SHORTCUT_IDS.fullScreen];
  if (sectionKey === "size" && property === "height") return HEIGHT_SLOT_IDS;
  return [property];
}

/** One shown row: the presets a block draws over it, then its fields. */
function ShownRow({
  property,
  sectionKey,
  surroundings,
  target,
}: {
  property: InspectedStyleProperty;
  sectionKey: InspectorSectionKey;
  surroundings: StyleFieldSurroundings;
  target: StyleTarget;
}): React.JSX.Element {
  return (
    <>
      {property.property === "minHeight" ? (
        <BlockPresetsOver surroundings={surroundings} />
      ) : null}
      {property.property === "height" ? (
        <SpacerHeightPresets
          surroundings={surroundings}
          control={property.controls[0]}
          stored={property.value}
        />
      ) : null}
      {sectionKey === "size" && property.property === "height" ? (
        // Size's Height, with Fill / Fit / Fixed over it under a Row or a
        // Grid.
        <SizeHeightFields
          surroundings={surroundings}
          field={
            <StylePropertyFields
              property={property}
              namesSection={false}
              {...surroundings}
            />
          }
        />
      ) : (
        <StylePropertyFields
          property={withOverlayOffered(property, surroundings, target)}
          namesSection={property.property === sectionKey}
          {...surroundings}
        />
      )}
      {/* Under Width where Size draws it; "Inside its parent" draws its own. */}
      {property.property === WIDTH_PROPERTY ? <NamedWidthLine /> : null}
    </>
  );
}

/** The background's overlay fields, offered only over an image. */
const OVERLAY_FIELDS: ReadonlySet<string> = new Set([
  "overlay",
  "overlayStrength",
]);

/** The leaf an image or a gradient is traced by. */
const BACKGROUND_IMAGE_LEAF: StyleLeaf = {
  kind: "cssValue",
  cssProperty: "background-image",
  tokenKinds: [],
};

/**
 * The background's controls without its overlay while there is nothing for
 * one to cover: no image or gradient reaching what is edited (from the
 * cascade where it answers, else from what the target stores anywhere), and
 * no overlay of its own to clear.
 */
function withOverlayOffered(
  property: InspectedStyleProperty,
  surroundings: StyleFieldSurroundings,
  target: StyleTarget
): InspectedStyleProperty {
  if (property.property !== "background") return property;
  if (overlayCovers(surroundings, target)) return property;
  return {
    ...property,
    controls: property.controls.filter(
      control => !OVERLAY_FIELDS.has(control.path[0] ?? "")
    ),
  };
}

/**
 * Whether the overlay has something to cover where it is edited, or an overlay
 * of its own to clear. Where the cascade answers, the image that wins here
 * decides, judged as the compiler paints it, so `none` covers nothing whatever
 * another device or state stores; where it cannot answer (a shared style being
 * edited, which the panel does not trace), what the target stores anywhere.
 */
function overlayCovers(
  surroundings: StyleFieldSurroundings,
  target: StyleTarget
): boolean {
  const { styles } = fieldStyles(
    target,
    surroundings.editor,
    surroundings.nodeId
  );
  if (anyAddress(styles, storesOverlay)) return true;
  const answer = surroundings.provenanceOf(BACKGROUND_IMAGE_LEAF);
  if (answer !== undefined) return winningImagePaints(answer.provenance);
  return anyAddress(styles, paintsImage);
}

/**
 * Whether the image a provenance names paints one: a value rather than a
 * keyword that clears it, by the compiler's own judgement. The image and the
 * gradient both write `background-image`, so the trace often cannot say which
 * control wrote the winner; it is still the winner, and its value decides.
 */
function winningImagePaints(provenance: StyleProvenance): boolean {
  return (
    provenance.kind !== "unset" &&
    paintsBackgroundImage("gradient", provenance.entry.value)
  );
}

/** Whether any state and device of these styles holds what `test` asks. */
function anyAddress(
  styles: NodeStyles | undefined,
  test: (values: StyleValues | undefined) => boolean
): boolean {
  return Object.values(styles ?? {}).some(byBreakpoint =>
    Object.values(byBreakpoint ?? {}).some(test)
  );
}

/** One address's background, when it is an object. */
function backgroundAt(
  values: StyleValues | undefined
): Record<string, unknown> | undefined {
  const background = values?.background;
  return typeof background === "object" &&
    background !== null &&
    !Array.isArray(background)
    ? (background as Record<string, unknown>)
    : undefined;
}

/** Whether one address stores an overlay of its own. */
function storesOverlay(values: StyleValues | undefined): boolean {
  const background = backgroundAt(values);
  return (
    background !== undefined &&
    [...OVERLAY_FIELDS].some(field => Object.hasOwn(background, field))
  );
}

/**
 * Whether one address's values paint an image or a gradient, judged as the
 * compiler judges it: `none` clears an image, and an overlay over it would
 * cover nothing.
 */
function paintsImage(values: StyleValues | undefined): boolean {
  return (
    paintsBackgroundImage("gradient", values?.backgroundGradient) ||
    paintsBackgroundImage("url", backgroundAt(values)?.url)
  );
}
