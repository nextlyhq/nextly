"use client";

/**
 * The publish question in "Choose what to publish…", asked once for the
 * document about every blocks field it stores, whether a field is drawn or
 * not: drawn by the editor once for any document whose fields include a
 * blocks field, at any depth (`registerFieldTypeCompanion`), so a document
 * whose blocks fields are all in a collapsed group, an unopened tab or a
 * repeater row asks as one whose field is on screen does.
 *
 * Loaded with the admin's first screen, so it imports nothing heavier than
 * the SDK: the section itself is fetched when first drawn. A confirm pressed
 * while its code is on its way waits for it, through a step of the section
 * drawn now. Where it never arrives the section says its components weren't
 * checked, as it says of a check that failed, and the publish goes ahead as
 * chosen once that has been shown.
 *
 * @module admin/publish-offer-companion
 */
import {
  useBeforePublishParts,
  useDocumentFieldsOfType,
  useDocumentIdentity,
  usePublishPartsSection,
  type FieldTypeCompanionProps,
  type PublishPartsSection,
  type PublishPartsSectionProps,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useRef, useState, type JSX } from "react";

import { BLOCKS_TYPE } from "../fields/blocks-type";

import { lazyPart } from "./lazy-part";
import type {
  OfferSection as OfferSectionPart,
  OfferSectionInput,
} from "./publish-offer-section";
import { loadSection } from "./publish-offer-section-load";

const OfferSection: typeof OfferSectionPart = lazyPart(() =>
  loadSection().then(m => m.OfferSection)
);

/**
 * What the section says where its code could not be fetched, as it says of a
 * check it could not make: the publish goes ahead as chosen.
 */
const NOT_LOADED =
  "Part of this page could not be loaded, so its components weren't checked. You can still publish; any that aren't stay as they are.";

/** Whether `value` is a stored component's document, which is no page. */
function isComponentDocument(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { kind?: unknown }).kind === "component"
  );
}

/** A promise and the function that settles it. */
function arrival(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Asks the question for the document it is drawn in; draws nothing. */
export function PublishOfferCompanion({
  control,
}: FieldTypeCompanionProps): null {
  const read = useDocumentFieldsOfType(BLOCKS_TYPE);
  // Named here, in the editor: the section is drawn in a dialog beside it.
  const identity = useDocumentIdentity();
  const input = useRef<OfferSectionInput>({
    fields: () => [],
    documents: () => [],
    control,
    identity,
    subject: "page",
  });
  useEffect(() => {
    // As stored: the dialog puts stored parts live, rows removed and not
    // saved among them.
    const stored = () => (read === null ? [] : read({ saved: true }));
    input.current = {
      fields: stored,
      documents: () => stored().map(field => field.value),
      control,
      identity,
      // A component's own content is a component's document; any other is
      // a page's, as each blocks field says of itself.
      subject: stored().some(field => isComponentDocument(field.value))
        ? "component"
        : "page",
    };
  });
  // Made once, so the dialog draws one section for the editor however often
  // it renders.
  const [section] = useState<PublishPartsSection>(
    () =>
      function PublishOfferSection(
        props: PublishPartsSectionProps
      ): JSX.Element {
        const [arrived] = useState(arrival);
        // Whether the code could not be fetched, and whether that was shown
        // before a confirm: once shown, a confirm publishes as chosen.
        const [failed, setFailed] = useState(false);
        const failureShown = useRef(false);
        // Set with the state, before it is drawn: the section is no longer
        // drawn, so nothing will say its step is here.
        const failedNow = useRef(false);
        const fail = () => {
          failedNow.current = true;
          setFailed(true);
        };
        useEffect(() => {
          let current = true;
          loadSection().catch(() => {
            if (current) fail();
          });
          return () => {
            current = false;
          };
        }, []);
        useEffect(() => {
          failureShown.current = failed;
        }, [failed]);
        // Held until the section's code is here and its own step is
        // registered, which the dialog then runs in its turn.
        useBeforePublishParts(async () => {
          // Said already, and the section not drawn: the publish goes ahead
          // as chosen, whether or not a fetch now would succeed.
          if (failureShown.current) return;
          try {
            await loadSection();
          } catch {
            if (failureShown.current) return;
            fail();
            throw new DOMException(NOT_LOADED, "AbortError");
          }
          // Failed a moment ago and not yet said: said first, as above.
          if (failedNow.current) {
            throw new DOMException(NOT_LOADED, "AbortError");
          }
          await arrived.promise;
        });
        if (failed) {
          return <p className="text-sm text-muted-foreground">{NOT_LOADED}</p>;
        }
        return (
          <OfferSection {...props} input={input} onMounted={arrived.resolve} />
        );
      }
  );
  usePublishPartsSection(read === null ? null : section);
  return null;
}
