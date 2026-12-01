/**
 * A block style's own icon, in its editor's Style › Icon: the block's own
 * Icon and Place settings, the same controls its Content tab draws, writing
 * the style rather than a block. Above the section's Size and Gap, so the
 * icon, where it sits and how large it is are set in one place.
 *
 * Drawn only in a style editor that lends {@link StyleIconEditingContext},
 * and only for a block type that declares an icon of its own (a Button's
 * `icon` and `iconPlace`): a block's own Style tab draws nothing here, since
 * its icon is content, set in its Content tab.
 *
 * @module inspector/style-inspector/style-icon-fields
 * @experimental Settles with button styles that carry an icon.
 */
import {
  classIconOf,
  getBlock,
  type IconPlace,
  type NamedClass,
  type PropSchema,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import type { EditClasses } from "../../styles/block-style-actions";
import { contentControlFor, itemProp } from "../content/content-controls";
import { ContentServicesContext } from "../content/content-services";
import type { EditableProp } from "../inspector";

import type { StyleTarget } from "./style-target";

/** What a style editor lends its Icon section. */
export interface StyleIconEditing {
  /** The block type the style is for, whose Icon and Place are offered. */
  readonly blockType: string;
  /** The style's icon id, or `undefined` for none. */
  readonly icon: string | undefined;
  /** Where it sits, or `undefined` for after the text. */
  readonly iconPlace: IconPlace | undefined;
  /** Why the style can't be changed here, when it can't. */
  readonly readOnly: boolean;
  /**
   * Store one change to the style's icon: a new icon (`undefined` removes it
   * and its place), or a new place. Each is laid on the style as the host's
   * queue holds it, so a place chosen while a new icon is still being saved
   * keeps that icon. Resolves to the refusal in words, or `undefined` once
   * stored.
   */
  readonly write: (change: StyleIconChange) => Promise<string | undefined>;
}

/** One change to a style's icon: the icon, or where it sits. */
export type StyleIconChange =
  | { readonly icon: string | undefined }
  | { readonly iconPlace: IconPlace | undefined };

/** The style editor's icon, while one edits a style; absent everywhere else. */
export const StyleIconEditingContext: React.Context<
  StyleIconEditing | undefined
> = React.createContext<StyleIconEditing | undefined>(undefined);

/** A block type's own Icon and Place settings, or `undefined` for none. */
function iconSettingsOf(
  blockType: string
): { readonly icon: PropSchema; readonly place: PropSchema } | undefined {
  const props = getBlock(blockType)?.props;
  const icon = props?.icon;
  const place = props?.iconPlace;
  if (icon?.type !== "icon" || place?.type !== "select") return undefined;
  return { icon, place };
}

/** A setting as a content control reads it, with what it holds unset. */
function settingOf(
  name: string,
  schema: PropSchema,
  value: unknown,
  defaultValue?: unknown
): EditableProp {
  return {
    ...itemProp(name, schema, value),
    ...(defaultValue === undefined ? {} : { defaultValue }),
  };
}

/**
 * The style's Icon, then its Place once it has an icon, as the block's own
 * Content tab draws them. A refused write is said under them.
 */
export function StyleIconFields(): React.JSX.Element | null {
  const editing = React.useContext(StyleIconEditingContext);
  const services = React.useContext(ContentServicesContext);
  const [refusal, setRefusal] = React.useState<string | undefined>();
  const id = React.useId();
  const settings =
    editing === undefined ? undefined : iconSettingsOf(editing.blockType);
  if (editing === undefined || settings === undefined) return null;
  const Icon = contentControlFor("icon");
  const Place = contentControlFor("select");
  if (Icon === undefined || Place === undefined) return null;
  const store = (change: StyleIconChange): void => {
    void editing.write(change).then(setRefusal);
  };
  return (
    <div className="nx-style-icon-fields" data-style-icon-fields="">
      <Icon
        id={`${id}-icon`}
        prop={settingOf("icon", settings.icon, editing.icon)}
        disabled={editing.readOnly}
        services={services}
        onCommit={(_name, value) =>
          store({
            icon: typeof value === "string" && value !== "" ? value : undefined,
          })
        }
      />
      {editing.icon === undefined ? null : (
        <Place
          id={`${id}-place`}
          prop={settingOf(
            "iconPlace",
            settings.place,
            editing.iconPlace,
            "after"
          )}
          disabled={editing.readOnly}
          onCommit={(_name, value) =>
            store({
              iconPlace:
                value === "before" || value === "after" ? value : undefined,
            })
          }
        />
      )}
      {refusal === undefined ? null : (
        <p className="nx-inspector__note" role="alert">
          {refusal}
        </p>
      )}
    </div>
  );
}

/**
 * A class entry with one change to its icon laid on it: a new icon keeps the
 * entry's place, no icon takes the place too, and a place is kept only with
 * an icon. After the text is what no place means, so it is not stored.
 */
function withIconChange(
  entry: NamedClass,
  change: StyleIconChange
): NamedClass {
  const { icon: held, iconPlace: heldPlace, ...rest } = entry;
  const icon = "icon" in change ? change.icon : held;
  const iconPlace = "iconPlace" in change ? change.iconPlace : heldPlace;
  if (icon === undefined) return rest;
  return { ...rest, icon, ...(iconPlace === "before" ? { iconPlace } : {}) };
}

/** Why a style's icon can't be written: it is gone from the site's styles. */
const STYLE_GONE =
  "This style is no longer in the site's styles, so its icon can't be changed.";

/**
 * What a block style's editor lends its Icon section: the style's icon as the
 * site's styles hold it, written through the host's whole-list class write
 * as one history step. `undefined` where the block type has no icon of its
 * own, so its Style › Icon is not offered.
 */
export function useStyleIconEditing(args: {
  readonly id: string;
  readonly blockType: string;
  readonly library: readonly NamedClass[];
  readonly editClasses: EditClasses | undefined;
  /**
   * The style's values as the editor reads them: held (no right, locked,
   * ambiguous) where it says why, and wholly where it can't be read.
   */
  readonly target: StyleTarget | undefined;
}): StyleIconEditing | undefined {
  const { id, blockType, library, editClasses, target } = args;
  const held = target?.kind !== "shared" || target.readOnly !== undefined;
  const entry = library.find(each => each.id === id);
  const icon = classIconOf(entry);
  const offered = iconSettingsOf(blockType) !== undefined;
  const write = React.useCallback<StyleIconEditing["write"]>(
    async change => {
      if (editClasses === undefined) return STYLE_GONE;
      return await editClasses(existing => {
        if (!existing.some(each => each.id === id)) {
          return { reason: STYLE_GONE };
        }
        return {
          classes: existing.map(each =>
            each.id === id ? withIconChange(each, change) : each
          ),
        };
      });
    },
    [editClasses, id]
  );
  return React.useMemo(
    () =>
      !offered
        ? undefined
        : {
            blockType,
            icon: icon?.icon,
            iconPlace: icon?.iconPlace,
            readOnly: held || editClasses === undefined,
            write,
          },
    [offered, blockType, icon?.icon, icon?.iconPlace, held, editClasses, write]
  );
}
