/**
 * The editor's state for a person whose role narrows what they may change.
 *
 * The shell holds every control whose change the person may not make, but a
 * gesture no control covers (a key, a paste, a drag) still reaches an edit.
 * So the state every surface is handed asks of each edit what the server
 * asks of a save: the kinds of change it makes, read by the one classifier
 * the server judges a page write by (`pageEditKinds`), and refuses a kind the
 * person may not make, saying why. Everything else (selection, history,
 * reading the page) is the state's own.
 *
 * The edit is read against the page as it stands, and a block it places from
 * the site's saved sections, or leaves by detaching a placed component,
 * brings its design whole, as the server vouches for both. The server judges every save again,
 * whatever the editor does; this keeps the screen honest about it.
 *
 * @module admin/editor/mount/rights-guard
 */
import {
  applyOp,
  pageEditKinds,
  walkNodes,
  type BlockDocument,
  type BlockNode,
  type BuilderOp,
  type PageEditDefinitions,
} from "@nextlyhq/blocks-engine";
import {
  refusedForRole,
  type EditorAllowedEdits,
  type EditorState,
} from "@nextlyhq/builder/shell";
import { useMemo } from "react";

/** Where a block came from in the site's library, which brings its design whole. */
const LIBRARY_ORIGINS: ReadonlySet<unknown> = new Set(["pattern", "component"]);

/**
 * Whether a block came from the site's library: placed from a saved section
 * (`pattern`), or left by detaching a placed component (`component`), whose
 * design the component brought, as the server vouches for both.
 */
function placedFromLibrary(node: BlockNode): boolean {
  const origin = (node as { origin?: unknown }).origin;
  return (
    typeof origin === "object" &&
    origin !== null &&
    LIBRARY_ORIGINS.has((origin as { from?: unknown }).from)
  );
}

/** The blocks of `document` that came from the site's library, as one document. */
function libraryPlaced(document: BlockDocument): BlockDocument {
  const nodes: BlockNode[] = [];
  walkNodes(document.nodes, (node: BlockNode) => {
    if (placedFromLibrary(node)) nodes.push(node);
  });
  return { ...document, nodes };
}

/**
 * Why `ops` are refused for the person, or `undefined` where they may make
 * every kind of change the ops make. An edit the engine itself refuses is
 * left to the store, which refuses it in its own words.
 */
export function refusalForEdit(
  page: BlockDocument,
  ops: readonly BuilderOp[],
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  limits?: Parameters<typeof applyOp>[2],
  /**
   * The page as last saved, whose blocks a block the edit adds may copy
   * without its design counting: a block cut and pasted back, as the server
   * vouches for a copy of a block its stored forms hold.
   */
  stored?: BlockDocument
): string | undefined {
  if (allowed === undefined) return undefined;
  let after = page;
  try {
    for (const op of ops) after = applyOp(after, op, limits).document;
  } catch {
    return undefined;
  }
  const kinds = pageEditKinds(after, [page], {
    definitions,
    vouched: [libraryPlaced(after), ...(stored === undefined ? [] : [stored])],
  });
  return refusedForRole(allowed, kinds);
}

/** `state`, refusing each edit that makes a kind of change the person may not make. */
export function rightsGuardedState(
  state: EditorState,
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  raise: (sentence: string) => void,
  /** The page as last saved, whose blocks a pasted copy may bring back. */
  stored?: BlockDocument
): EditorState {
  if (allowed === undefined) return state;
  const refused = (ops: readonly BuilderOp[]): boolean => {
    const why = refusalForEdit(
      state.document,
      ops,
      allowed,
      definitions,
      state.limits,
      stored
    );
    if (why === undefined) return false;
    raise(why);
    return true;
  };
  const { firstAdd } = state;
  return {
    ...state,
    apply: op => (refused([op]) ? null : state.apply(op)),
    applyAll: ops => (refused(ops) ? null : state.applyAll(ops)),
    // A block's first choice (a Columns block's layout) is made through its
    // own path, which applies to the page beside `applyAll`: judged too.
    ...(firstAdd === undefined
      ? {}
      : {
          firstAdd: {
            ...firstAdd,
            choose: ops => !refused(ops) && firstAdd.choose(ops),
          },
        }),
  };
}

/**
 * The page's state as the editor hands it on: refusing the kinds of change
 * the person may not make, else the state itself. One object while its
 * parts are the same, so a surface memoised on it draws nothing again.
 */
export function useRightsGuard(
  page: EditorState,
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  raise: (sentence: string) => void,
  stored?: BlockDocument
): EditorState {
  return useMemo(
    () => rightsGuardedState(page, allowed, definitions, raise, stored),
    [page, allowed, definitions, raise, stored]
  );
}

/**
 * The state being edited now, guarded as the page is: a header or footer
 * edited in place is judged by the same switches. The page's own state is
 * guarded where it is made, so it is handed on as it is.
 */
export function useActiveRightsGuard(
  active: EditorState,
  page: EditorState,
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  raise: (sentence: string) => void
): EditorState {
  return useRightsGuard(
    active,
    active === page ? undefined : allowed,
    definitions,
    raise
  );
}
