"use client";

/**
 * The publish question in "Choose what to publish…", asked once for the
 * document about every blocks field it stores, whether a field is drawn or
 * not: drawn by the editor once for any document whose fields include a
 * blocks field, at any depth (`registerFieldTypeCompanion`), so a document
 * whose blocks fields are all in a collapsed group, an unopened tab or a
 * repeater row asks as one whose field is on screen does.
 *
 * @module admin/publish-offer-companion
 */
import {
  useDocumentFieldsOfType,
  type FieldTypeCompanionProps,
} from "@nextlyhq/plugin-sdk/admin";

import { BLOCKS_TYPE } from "../fields/blocks-type";

import { useSavedPageLayoutAsk } from "./page-layout";
import { usePublishOfferSection } from "./publish-offer-section";

/** Whether `value` is a stored component's document, which is no page. */
function isComponentDocument(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "component"
  );
}

/** Asks the question for the document it is drawn in; draws nothing. */
export function PublishOfferCompanion({
  control,
}: FieldTypeCompanionProps): null {
  const read = useDocumentFieldsOfType(BLOCKS_TYPE);
  // A component's own content is a component's document; any other is a
  // page's, as each blocks field says of itself.
  const subject =
    read?.().some(field => isComponentDocument(field.value)) === true
      ? "component"
      : "page";
  usePublishOfferSection({
    enabled: true,
    // The Layout as stored: the dialog puts stored parts live, and a menu
    // opens it without saving a choice made since.
    ...useSavedPageLayoutAsk(control),
    subject,
  });
  return null;
}
