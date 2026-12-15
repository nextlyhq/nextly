"use client";

/**
 * The field a document view edits, as the view holds it: its value lives in
 * the view until a save writes it to the form, so whatever the form's body
 * draws while the view shows it can read the newer value here.
 *
 * It speaks for the live document only. `ReadOnlyDocumentForm` puts it away,
 * since a past version or another language's document has its own values.
 *
 * @module components/features/entries/EntryForm/document-view-unsaved
 */

import { createContext, useContext, type Context } from "react";

/** A document view's own field as the view holds it, at its form path. */
export interface DocumentViewUnsaved {
  readonly path: string;
  readonly value: unknown;
}

/** The view's unsaved field, for the form body it shows. */
export const DocumentViewUnsavedContext: Context<DocumentViewUnsaved | null> =
  createContext<DocumentViewUnsaved | null>(null);

/**
 * Inside the form body a document view shows, the view's own field as the
 * view holds it and the form does not yet: a tab working something out from
 * the document (a preview from its content) reads it in place of the form's
 * value. Null elsewhere, where the view hands none, and inside a read-only
 * document such as a past version, which holds values of its own.
 */
export function useDocumentViewUnsaved(): DocumentViewUnsaved | null {
  return useContext(DocumentViewUnsavedContext);
}
