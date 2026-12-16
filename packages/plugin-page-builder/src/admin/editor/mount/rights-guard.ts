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
  type EditingTargetState,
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

/** Every block id `document` holds. */
function blockIds(document: BlockDocument): Set<string> {
  const ids = new Set<string>();
  walkNodes(document.nodes, (node: BlockNode) => {
    ids.add(node.id);
  });
  return ids;
}

/**
 * The blocks the edit places from the site's library, as one document: each
 * new block that came from it, with what it brought. A block already on the
 * page vouches for nothing, so a block pasted into a section placed earlier
 * is judged on its own, as the server judges it against the library.
 */
function libraryPlaced(
  before: BlockDocument,
  after: BlockDocument
): BlockDocument {
  const known = blockIds(before);
  const nodes: BlockNode[] = [];
  walkNodes(after.nodes, (node: BlockNode) => {
    if (!known.has(node.id) && placedFromLibrary(node)) nodes.push(node);
  });
  return { ...after, nodes };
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
  return refusalForDocument(page, after, allowed, definitions, stored);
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
  editing: Pick<EditingTargetState, "active" | "target">,
  page: EditorState,
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  raise: (sentence: string) => void
): EditorState {
  const { active, target } = editing;
  return useRightsGuard(
    active,
    active === page ? undefined : allowed,
    definitions,
    raise,
    // The region as editing it began, its latest saved version, whose blocks
    // a block cut and pasted back may copy, as the page's saved form does.
    target.kind === "region" ? target.document : undefined
  );
}

/**
 * Why the change from `page` to `next` is refused for the person, or
 * `undefined` where they may make every kind of change it makes: a whole
 * document put in the page's place (a recovery point), read as an edit is.
 */
export function refusalForDocument(
  page: BlockDocument,
  next: BlockDocument,
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  stored?: BlockDocument
): string | undefined {
  if (allowed === undefined) return undefined;
  const kinds = pageEditKinds(next, [page], {
    definitions,
    vouched: [
      libraryPlaced(page, next),
      ...(stored === undefined ? [] : [stored]),
    ],
  });
  return refusedForRole(allowed, kinds);
}

/**
 * Whether the person's role refuses putting `next` in the place of
 * `current`, saying why where it does: the guard's judgement, for a path
 * that replaces the page on its own (a recovery point's restore).
 * `undefined` for a role that may make every kind of change.
 */
export function useRightsRefusal(
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  raise: (sentence: string) => void,
  stored?: BlockDocument
): ((current: BlockDocument, next: BlockDocument) => boolean) | undefined {
  return useMemo(
    () =>
      allowed === undefined
        ? undefined
        : (current, next) => {
            const why = refusalForDocument(
              current,
              next,
              allowed,
              definitions,
              stored
            );
            if (why === undefined) return false;
            raise(why);
            return true;
          },
    [allowed, definitions, raise, stored]
  );
}
