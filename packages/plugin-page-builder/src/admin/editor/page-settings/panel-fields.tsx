"use client";

/**
 * The page's other fields in the right panel: those its collection asks to
 * have beside the page (`admin.pageSettings`), drawn by the entry form's own
 * inputs, and a line naming the rest, with the way to them.
 *
 * A field drawn here is the same field Details draws, on the same form
 * value, under the same rules: which fields there are, hidden ones and unmet
 * conditions left out, is the form's own list (`useEntryFieldsLayout`), and
 * drawing them is the form's own renderer (`useEntryFieldsPanel`).
 *
 * @module admin/editor/page-settings/panel-fields
 */
import { PROPERTY_WORDS } from "@nextlyhq/builder";
import { EDITOR_WORDS } from "@nextlyhq/builder/shell";
import {
  useDocumentDetails,
  useEntryFieldsLayout,
  useEntryFieldsPanel,
  type EntryContentField,
} from "@nextlyhq/plugin-sdk/admin";
import { useContext, type JSX, type ReactNode } from "react";

import { SettingsTabRequestContext } from "./settings-tab-request";
import { FIELDS_TAB } from "./settings-tabs";

/** How many fields the line names before it counts the rest. */
const NAMED = 3;

/** The page's other fields, by where the author finds each. */
interface PanelFields {
  /** Drawn in the panel: marked for it, and of a kind drawn here as well. */
  here: readonly EntryContentField[];
  /** In Details alone. */
  elsewhere: readonly EntryContentField[];
}

/**
 * The form's content fields less the one the builder is editing, parted by
 * whether the panel draws them. The form's list says which are marked and of
 * a kind that can be drawn twice. Two stay in Details whatever it says, as
 * the form never draws them beside the field being edited: the one that holds
 * it (`hero`, for `hero.body`) and the one that decides whether it shows. So
 * do those inside an unnamed group, which the form draws only there.
 */
function panelFieldsOf(
  contentFields: readonly EntryContentField[],
  arrangedFields: readonly EntryContentField[],
  fieldName: string | undefined
): PanelFields {
  const top = fieldName?.split(".")[0];
  const holder = contentFields.find(field => field.name === top);
  const others = contentFields.filter(field => field.name !== fieldName);
  const drawnHere = (field: EntryContentField): boolean =>
    field.pageSettings === true &&
    field !== holder &&
    field.name !== holder?.shownBy;
  return {
    here: others.filter(drawnHere),
    elsewhere: [
      ...others.filter(field => !drawnHere(field)),
      ...arrangedFields.filter(field => field.name !== fieldName),
    ],
  };
}

/** The page's other fields, or none on a document whose form lists none. */
function usePanelFields(fieldName: string | undefined): PanelFields {
  const layout = useEntryFieldsLayout();
  return panelFieldsOf(
    layout?.contentFields ?? [],
    layout?.arrangedFields ?? [],
    fieldName
  );
}

/** The marked fields, as the entry form draws them; nothing where none is. */
export function MarkedFields({
  fieldName,
}: {
  /** The form path of the field the builder is editing. */
  fieldName: string | undefined;
}): ReactNode {
  const { here } = usePanelFields(fieldName);
  return useEntryFieldsPanel(fieldName ?? "", {
    presentation: "dialog",
    group: "content",
    only: here.map(field => field.name),
    // Details draws the same fields, kept in the page while it is hidden.
    idScope: "page-settings",
  });
}

/** "Excerpt", "Excerpt and Author", or "Excerpt, Image, Author and 3 more fields". */
export function fieldsNamed(labels: readonly string[]): string {
  const more = labels.length - NAMED;
  const parts =
    more > 0
      ? [
          ...labels.slice(0, NAMED),
          more === 1 ? "1 more field" : `${String(more)} more fields`,
        ]
      : [...labels];
  const last = parts.pop() ?? "";
  return parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
}

/**
 * The line naming the page's fields that are not in the panel, and the way
 * to them: Details, or Page settings' More details where the editor has no
 * Details. Nothing where the panel already shows every field.
 */
export function FieldsElsewhere({
  fieldName,
}: {
  /** The form path of the field the builder is editing. */
  fieldName: string | undefined;
}): JSX.Element | null {
  const { elsewhere } = usePanelFields(fieldName);
  const hasDetails = useDocumentDetails() !== null;
  const request = useContext(SettingsTabRequestContext);
  if (elsewhere.length === 0 || request === null) return null;
  return (
    <p className="nx-pb-doc-settings__elsewhere">
      {fieldsNamed(elsewhere.map(field => field.label))}
      {elsewhere.length === 1 ? " is in " : " are in "}
      <button
        type="button"
        className="nx-pb-doc-settings__way"
        onClick={() => request.ask(FIELDS_TAB)}
      >
        {hasDetails ? EDITOR_WORDS.details : PROPERTY_WORDS.moreDetails}
      </button>
      .
    </p>
  );
}
