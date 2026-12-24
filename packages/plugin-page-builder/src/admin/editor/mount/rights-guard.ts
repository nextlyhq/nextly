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
  COMPONENT_INSTANCE_TYPE,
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
import { useMemo, useRef } from "react";

/** Where a block came from in the site's library, which brings its design whole. */
const LIBRARY_ORIGINS: ReadonlySet<unknown> = new Set(["pattern", "component"]);

/**
 * Whether a block came from the site's library: placed from a saved section
 * (`pattern`), or left by detaching a placed component (`component`), whose
 * design the component brought, as the server vouches for both.
 */
function placedFromLibrary(node: BlockNode): boolean {
  return LIBRARY_ORIGINS.has(libraryOrigin(node)?.from);
}

/** A block's library origin, where it has one. */
function libraryOrigin(
  node: BlockNode
): { from: unknown; id: unknown } | undefined {
  const origin = (node as { origin?: unknown }).origin;
  return typeof origin === "object" && origin !== null
    ? (origin as { from: unknown; id: unknown })
    : undefined;
}

/** The saved sections `document`'s blocks were placed from, by id. */
function sectionIds(document: BlockDocument): Set<unknown> {
  const ids = new Set<unknown>();
  walkNodes(document.nodes, (node: BlockNode) => {
    const origin = libraryOrigin(node);
    if (origin?.from === "pattern") ids.add(origin.id);
  });
  return ids;
}

/** The components `document` places, by id. */
function componentIds(document: BlockDocument | undefined): Set<unknown> {
  const ids = new Set<unknown>();
  walkNodes(document?.nodes ?? [], (node: BlockNode) => {
    if (node.type !== COMPONENT_INSTANCE_TYPE) return;
    ids.add((node.props as { componentId?: unknown } | undefined)?.componentId);
  });
  return ids;
}

/**
 * The blocks placed from the library this session that still vouch for
 * `next`, as the server finds their library documents: a saved section by
 * a block on the page sent that still names it, a component by an instance
 * of it the stored form holds. A section cut whole and pasted back has lost
 * its origin, so it vouches for nothing, as on the save.
 */
function stillVouched(
  placements: readonly BlockNode[],
  next: BlockDocument,
  stored: BlockDocument | undefined
): BlockNode[] {
  if (placements.length === 0) return [];
  const sections = sectionIds(next);
  const components = componentIds(stored);
  return placements.filter(node => {
    const origin = libraryOrigin(node);
    return origin?.from === "pattern"
      ? sections.has(origin.id)
      : components.has(origin?.id);
  });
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
  stored?: BlockDocument,
  /**
   * The blocks placed from the site's library while the editor has been
   * open, as they were placed: a child of a section placed earlier, cut and
   * pasted elsewhere while the section stays, brings the design the section
   * brought, as the server vouches for it from the library document.
   */
  placements: readonly BlockNode[] = []
): string | undefined {
  if (allowed === undefined) return undefined;
  const after = pageAfter(page, ops, limits);
  if (after === undefined) return undefined;
  return refusalForDocument(
    page,
    after,
    allowed,
    definitions,
    stored,
    placements
  );
}

/** The page `ops` make of `page`, or `undefined` where the engine refuses them. */
function pageAfter(
  page: BlockDocument,
  ops: readonly BuilderOp[],
  limits?: Parameters<typeof applyOp>[2]
): BlockDocument | undefined {
  let after = page;
  try {
    for (const op of ops) after = applyOp(after, op, limits).document;
  } catch {
    return undefined;
  }
  return after;
}

/** `state`, refusing each edit that makes a kind of change the person may not make. */
export function rightsGuardedState(
  state: EditorState,
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  raise: (sentence: string) => void,
  /** The page as last saved, whose blocks a pasted copy may bring back. */
  stored?: BlockDocument,
  /**
   * Where the blocks placed from the library this session are kept, as
   * placed: each allowed edit adds the ones it places.
   */
  placements: BlockNode[] = []
): EditorState {
  if (allowed === undefined) return state;
  const refused = (ops: readonly BuilderOp[]): boolean => {
    const page = state.document;
    const after = pageAfter(page, ops, state.limits);
    if (after === undefined) return false;
    const why = refusalForDocument(
      page,
      after,
      allowed,
      definitions,
      stored,
      placements
    );
    if (why === undefined) {
      placements.push(...libraryPlaced(page, after).nodes);
      return false;
    }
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
  stored?: BlockDocument,
  /**
   * The library's blocks placed while this editor is open, where something
   * else places them too (a recovery point's restore); else its own.
   */
  shared?: BlockNode[]
): EditorState {
  const own = useLibraryPlacements();
  const placements = shared ?? own;
  return useMemo(
    () =>
      rightsGuardedState(page, allowed, definitions, raise, stored, placements),
    [page, allowed, definitions, raise, stored, placements]
  );
}

/**
 * Where the blocks placed from the library while this editor is open are
 * kept, as placed, across renders as the edits that place them are.
 */
export function useLibraryPlacements(): BlockNode[] {
  return useRef<BlockNode[]>([]).current;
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
function refusalForDocument(
  page: BlockDocument,
  next: BlockDocument,
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  stored?: BlockDocument,
  placements: readonly BlockNode[] = []
): string | undefined {
  if (allowed === undefined) return undefined;
  const kinds = pageEditKinds(next, [page], {
    definitions,
    // What this edit places from the library vouches as the remembered
    // placements do, by the documents the server finds: a component detached
    // before the page was first saved has no instance in the stored form, so
    // its design counts, as it does on the save.
    vouched: [
      {
        ...next,
        nodes: stillVouched(
          [...libraryPlaced(page, next).nodes, ...placements],
          next,
          stored
        ),
      },
      ...(stored === undefined ? [] : [stored]),
    ],
  });
  return refusedForRole(allowed, kinds);
}

/**
 * How a recovery point's restore is judged for the person, as an edit is:
 * whether their role refuses putting `next` in the place of `current`,
 * saying why where it does, and, once a restore is made, the blocks it
 * placed from the library remembered as an edit's are, so the restored page
 * vouches as the same page placed block by block does.
 */
export interface RestoreRights {
  readonly refuse: (current: BlockDocument, next: BlockDocument) => boolean;
  readonly restored: (current: BlockDocument, next: BlockDocument) => void;
}

/**
 * The restore's judgement, sharing the guard's `placements`; `undefined`
 * for a role that may make every kind of change.
 */
export function useRestoreRights(
  allowed: EditorAllowedEdits,
  definitions: PageEditDefinitions,
  raise: (sentence: string) => void,
  stored: BlockDocument | undefined,
  placements: BlockNode[]
): RestoreRights | undefined {
  return useMemo(
    () =>
      allowed === undefined
        ? undefined
        : {
            refuse: (current, next) => {
              const why = refusalForDocument(
                current,
                next,
                allowed,
                definitions,
                stored,
                placements
              );
              if (why === undefined) return false;
              raise(why);
              return true;
            },
            restored: (current, next) => {
              placements.push(...libraryPlaced(current, next).nodes);
            },
          },
    [allowed, definitions, raise, stored, placements]
  );
}
