/**
 * The editor's document and selection for one editing session.
 *
 * @module store/session-document
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import {
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";

import { EMPTY_SELECTION, type BlockSelection } from "../canvas/selection";

import { useRestartOn } from "./editor-history";

/**
 * The document and its selection, started again in the render that sees
 * `session` change (never on the first), with the history `clearHistory`
 * forgets. During that render rather than after it, so no surface ever reads
 * the old document under the new session: the updates are this component's
 * own, so React drops that render and renders again at once with them.
 */
export function useSessionDocument(
  initialDocument: BlockDocument,
  session: unknown,
  clearHistory: () => void,
  // The selection a kept state started this mount with.
  startSelection: BlockSelection = EMPTY_SELECTION
): {
  document: BlockDocument;
  setDocument: Dispatch<SetStateAction<BlockDocument>>;
  selection: BlockSelection;
  setSelection: Dispatch<SetStateAction<BlockSelection>>;
  /** The selection as it stands, for what is kept as the editor unmounts. */
  latestSelection: RefObject<BlockSelection>;
} {
  const [document, setDocument] = useState<BlockDocument>(initialDocument);
  const [selection, setSelection] = useState<BlockSelection>(startSelection);
  // The selection as it stands, for what is kept as the editor unmounts.
  const latestSelection = useRef(selection);
  latestSelection.current = selection;
  useRestartOn(session, () => {
    setDocument(initialDocument);
    setSelection(EMPTY_SELECTION);
    clearHistory();
  });
  return { document, setDocument, selection, setSelection, latestSelection };
}

/** Each ref's reader, made once so it is the same function every render. */
const readers = new WeakMap<object, () => unknown>();

/**
 * A function answering what `ref` holds when it is called: one per ref, so
 * an object keyed on it is not rebuilt each render.
 */
export function readerOf<T>(ref: { readonly current: T }): () => T {
  const known = readers.get(ref);
  if (known !== undefined) return known as () => T;
  const made = (): T => ref.current;
  readers.set(ref, made);
  return made;
}
