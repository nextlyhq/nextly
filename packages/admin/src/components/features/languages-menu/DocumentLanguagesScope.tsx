"use client";

/**
 * The Languages button for a bar the editor does not draw: a document view's, which takes the
 * window in place of the editor's header (the page builder's).
 *
 * The editor hands the button its props once, the same ones its header's button is given, around
 * the view it mounts (`DocumentLanguagesScope`). The view's bar places `DocumentLanguages`, which
 * draws that one button from them, so the two bars can't come to disagree about the document's
 * languages, what holds them, or who may publish them.
 *
 * @module components/features/languages-menu/DocumentLanguagesScope
 */

import { createContext, useContext, type JSX, type ReactNode } from "react";

import {
  DocumentLanguagesButton,
  type DocumentLanguagesButtonProps,
} from "./DocumentLanguagesButton";

/** The button's props as the editor gives its header's; undefined where it draws none. */
const DocumentLanguagesContext = createContext<
  DocumentLanguagesButtonProps | undefined
>(undefined);

/**
 * Hands a document view the editor's Languages button: `button` is what the header's button is
 * given, or undefined where the editor draws none (the document is not translated).
 */
export function DocumentLanguagesScope({
  button,
  children,
}: {
  button: DocumentLanguagesButtonProps | undefined;
  children: ReactNode;
}): JSX.Element {
  return (
    <DocumentLanguagesContext.Provider value={button}>
      {children}
    </DocumentLanguagesContext.Provider>
  );
}

interface DocumentLanguagesProps {
  /**
   * Whether the bar is too narrow for the button's word, which it then only speaks, as the
   * editor's button does on a phone. The bar decides, by its own room.
   */
  iconOnly?: boolean;
}

/**
 * The document's Languages button, as its editor draws it in its header: the count of the
 * translations that need work, each language's line and the way to it, publishing the other
 * languages, and managing the site's. Nothing outside a document editor, where the document is
 * not translated, or where the site has one language.
 */
export function DocumentLanguages({
  iconOnly = false,
}: DocumentLanguagesProps): JSX.Element | null {
  const button = useContext(DocumentLanguagesContext);
  if (button === undefined) return null;
  return <DocumentLanguagesButton {...button} iconOnly={iconOnly} />;
}
