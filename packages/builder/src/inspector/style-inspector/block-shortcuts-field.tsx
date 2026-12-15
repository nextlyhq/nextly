/**
 * The Section and Button shortcuts in the Size section: a Section's Full
 * screen, over its Min height field, and at the top of the section a
 * Button's Size and Full width, and an Icon's Size. Each writes the Style
 * value beneath it at the device being edited, which stays editable as itself.
 *
 * @module block-shortcuts-field
 */
import {
  findNode,
  type BlockNode,
  type BreakpointId,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import { Switch } from "@nextlyhq/ui";
import * as React from "react";

import type { BuilderOp } from "../../op-vocabulary";
import type { EditorState } from "../../store/editor-state";
import {
  BUTTON_BLOCK,
  FULL_SCREEN,
  fullScreenOf,
  fullWidthOf,
  ICON_BLOCK,
  ICON_SIZES,
  iconSizeOf,
  planFullScreen,
  planFullWidth,
  planIconSize,
  planSize,
  SECTION_BLOCK,
  SIZES,
  sizeOf,
  sizesOffered,
  shortcutHolds,
  type Reaching,
  type ShortcutAt,
  type SizeChoice,
} from "../../styles/block-shortcuts";
import {
  declarationsText,
  FULL_WIDTH_WRITES,
  fullScreenWrites,
  iconSizeShortcutWrites,
  sizeShortcutWrites,
} from "../code-hints";
import { CssHint } from "../css-hint";
import { SegmentChoices } from "../segment-choices";
import { SettingSlot } from "../settings-filter";

import { useFullWidth } from "./plain-parent-controls";
import type { StyleFieldSurroundings } from "./style-field-surroundings";

/** The ids the settings search knows each shortcut by. */
export const SHORTCUT_IDS = {
  fullScreen: "shortcut:fullScreen",
  size: "shortcut:size",
  fullWidth: "shortcut:fullWidth",
} as const;

/** A Section's quick choice over its Min height field. */
export const FULL_SCREEN_LABEL = "Full screen";

/** What Full screen writes. */
const FULL_SCREEN_WRITES = fullScreenWrites(FULL_SCREEN);

/** What each Size choice writes. */
const SIZE_WRITES = sizeShortcutWrites(SIZES);

/** What each of an Icon's Size choices writes. */
const ICON_SIZE_WRITES = iconSizeShortcutWrites(ICON_SIZES);

export const SIZE_LABELS: Readonly<Record<SizeChoice, string>> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
};

/** The choice a shortcut reads while its values are none of its own. */
const CUSTOM = "custom";

/** "Custom", as a shortcut reads while its values were set another way. */
const CUSTOM_LABEL = "Custom";

/**
 * A labelled row of choices, with the line that says what they do. While
 * the values it writes hold none of its choices (`on` is none), it reads
 * "Custom", one more choice drawn chosen, whose tooltip says what the values
 * hold (`holds`); pressing it writes nothing. So the shortcut always says
 * what the value it shares with the fields beneath is, and the two never
 * disagree.
 */
function ChoiceRow<T extends string>({
  label,
  options,
  on,
  labels,
  hint,
  onChoose,
  writes,
  holds,
}: {
  label: string;
  options: readonly T[];
  on: T | undefined;
  labels: Readonly<Record<T, string>>;
  /** What each choice writes, for its tooltip. */
  writes: Readonly<Record<T, string>>;
  /** What the shortcut's values hold, as CSS, said by "Custom". */
  holds: string;
  /** What the choices do, or none where the field beneath already says. */
  hint?: string | undefined;
  onChoose: (choice: T) => void;
}): React.JSX.Element {
  const labelId = React.useId();
  const custom = on === undefined;
  const shown: readonly (T | typeof CUSTOM)[] = custom
    ? [...options, CUSTOM]
    : options;
  return (
    <>
      {/* Labelled above at every width: four whole words don't fit beside
          a label in a narrow panel, and a row keeps its type. */}
      <div
        className="nx-inspector__field nx-inspector__field--choices"
        data-row="above"
      >
        <span className="nx-inspector__field-name" id={labelId}>
          {label}
        </span>
        <SegmentChoices<T | typeof CUSTOM>
          options={shown}
          on={custom ? CUSTOM : on}
          labels={{ ...labels, custom: CUSTOM_LABEL }}
          labelId={labelId}
          // Custom is a reading, not a value to write.
          onChoose={choice => {
            if (choice !== CUSTOM) onChoose(choice);
          }}
          // "Custom" is drawn only while it reads, so it says nothing otherwise.
          writes={{ ...writes, custom: custom ? holds : "" }}
        />
      </div>
      {hint === undefined ? null : <p className="nx-inspector__note">{hint}</p>}
    </>
  );
}

/** Where a shortcut control writes, and from what. */
interface ShortcutProps {
  editor: EditorState;
  nodeId: string;
  state: StyleState;
  breakpoint: BreakpointId;
  /** What reaches the edited address from elsewhere, as the cascade says. */
  reaching?: Reaching | undefined;
  /** The prefix the site's tokens are written under, as the cascade's are. */
  tokenPrefix?: string | undefined;
}

/** What a Button's shortcuts read the block's place in its parent by. */
interface ButtonShortcutProps extends ShortcutProps {
  /** The Style panel's surroundings, for Full width as Width's Fill. */
  surroundings: StyleFieldSurroundings;
}

/**
 * A Section's Full screen, over its Min height field: pressed while the min
 * height shown is the screen's height. Pressing writes it; pressing again
 * takes it away (`planFullScreen`), and the field beneath sets any other
 * min height. One control writes the min height, through this row or the
 * field, so the two never disagree.
 */
export function FullScreenToggle({
  editor,
  nodeId,
  state,
  breakpoint,
  reaching,
  tokenPrefix,
}: ShortcutProps): React.JSX.Element | null {
  const node = findNode(editor.document.nodes, nodeId);
  if (node?.type !== SECTION_BLOCK) return null;
  const at: ShortcutAt = {
    state,
    breakpoint,
    ...(tokenPrefix === undefined ? {} : { tokenPrefix }),
  };
  const on = fullScreenOf(node, at, reaching);
  return (
    <div className="nx-block-shortcuts" data-control="section-height">
      <SettingSlot tab="style" ids={[SHORTCUT_IDS.fullScreen]}>
        <div className="nx-inspector__field">
          {/* The label column stays, so the choice lines up with the field
              it presets, whose label names both. */}
          <span className="nx-inspector__field-name" aria-hidden="true" />
          <div
            className="nx-style-inspector__toggle"
            role="group"
            aria-label="Min height"
          >
            <CssHint writes={FULL_SCREEN_WRITES}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => {
                  const op = planFullScreen(node, !on, at, reaching);
                  if (op !== null) editor.apply(op);
                }}
              >
                {FULL_SCREEN_LABEL}
              </button>
            </CssHint>
          </div>
        </div>
      </SettingSlot>
    </div>
  );
}

/**
 * A Button's Size and Full width, at the top of its Size section. Full width
 * is Width's Fill under "Inside its parent", read and written as that one
 * value, so the two always agree; where Width isn't drawn (a style edited on
 * its own), it sets a width of 100% itself.
 */
export function BlockShortcutsControl({
  editor,
  nodeId,
  state,
  breakpoint,
  reaching,
  tokenPrefix,
  surroundings,
}: ButtonShortcutProps): React.JSX.Element | null {
  const fill = useFullWidth(surroundings);
  const node = findNode(editor.document.nodes, nodeId);
  if (node === undefined) return null;
  const at: ShortcutAt = {
    state,
    breakpoint,
    ...(tokenPrefix === undefined ? {} : { tokenPrefix }),
  };
  const apply = (op: BuilderOp | null) => {
    if (op !== null) editor.apply(op);
  };
  if (node.type === ICON_BLOCK) {
    return (
      <IconSizeRow node={node} at={at} reaching={reaching} apply={apply} />
    );
  }
  if (node.type !== BUTTON_BLOCK) return null;
  const size = sizeOf(node, at, reaching);
  return (
    <div className="nx-block-shortcuts" data-control="button-size">
      {sizesOffered(node) ? (
        <SettingSlot tab="style" ids={[SHORTCUT_IDS.size]}>
          <ChoiceRow
            label="Size"
            options={["small", "medium", "large"] as const}
            on={size}
            labels={SIZE_LABELS}
            writes={SIZE_WRITES}
            holds={declarationsText(
              shortcutHolds(node, at, ["padding", "fontSize"], reaching)
            )}
            hint={
              size === undefined
                ? "Custom: the padding or text size below is set another way."
                : "Sets the padding and text size together."
            }
            onChoose={choice => apply(planSize(node, choice, at, reaching))}
          />
        </SettingSlot>
      ) : null}
      <SettingSlot tab="style" ids={[SHORTCUT_IDS.fullWidth]}>
        <div className="nx-inspector__field">
          <span className="nx-inspector__field-name">Full width</span>
          <CssHint writes={fill?.writes ?? FULL_WIDTH_WRITES}>
            <Switch
              aria-label="Full width"
              checked={fill?.on ?? fullWidthOf(node, at, reaching)}
              onCheckedChange={on => {
                if (fill === undefined) {
                  apply(planFullWidth(node, on, at, reaching));
                } else {
                  fill.turn(on);
                }
              }}
            />
          </CssHint>
        </div>
        <p className="nx-inspector__note">
          As wide as its container, here and below.
        </p>
      </SettingSlot>
    </div>
  );
}

/** An Icon's Size, at the top of its Size section: the font size its glyph is drawn at. */
function IconSizeRow({
  node,
  at,
  reaching,
  apply,
}: {
  node: BlockNode;
  at: ShortcutAt;
  reaching: Reaching | undefined;
  apply: (op: BuilderOp | null) => void;
}): React.JSX.Element {
  const iconSize = iconSizeOf(node, at, reaching);
  return (
    <div className="nx-block-shortcuts" data-control="icon-size">
      <SettingSlot tab="style" ids={[SHORTCUT_IDS.size]}>
        <ChoiceRow
          label="Size"
          options={["small", "medium", "large"] as const}
          on={iconSize}
          labels={SIZE_LABELS}
          writes={ICON_SIZE_WRITES}
          holds={declarationsText(
            shortcutHolds(node, at, ["fontSize"], reaching)
          )}
          hint={
            iconSize === undefined
              ? "Custom: the font size below is set another way."
              : "Sets the icon's font size, which its glyph is drawn at."
          }
          onChoose={choice => apply(planIconSize(node, choice, at, reaching))}
        />
      </SettingSlot>
    </div>
  );
}
