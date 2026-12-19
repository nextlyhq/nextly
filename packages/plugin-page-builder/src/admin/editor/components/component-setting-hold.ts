"use client";

/**
 * "Make this a setting of the component", the editor's host half: a new
 * setting of a component, held while the page binds it and written with the
 * page's Save.
 *
 * A component is a document of its own, which every page placing it reads,
 * so a setting added from a page is not written at once:
 * - The server plans it without writing (`dryRun`), which mints the
 *   setting's id and answers the component as it would be, and the
 *   fingerprint of the stored component it was planned against.
 * - The page's side is one edit, the placement's binding of the new setting,
 *   so one undo takes both back: a held setting counts only while the page
 *   still holds a placement's binding of it, and the canvas draws the planned
 *   component meanwhile.
 * - The page's Save writes it, against that fingerprint, so a component
 *   changed since is refused rather than overwritten; a Publish publishes it.
 *   A refused write takes the page's binding back off as one edit, refuses
 *   this Save and offers to save again without it.
 *
 * @module admin/editor/components/component-setting-hold
 */
import {
  boundSettingId,
  COMPONENT_INSTANCE_TYPE,
  findNode,
  isComponentDocument,
  isPlainRecord,
  settingBindingKey,
  walkNodes,
  type BlockDocument,
  type BlockNode,
  type BuilderOp,
  type ComponentDocument,
  type DefinitionsById,
} from "@nextlyhq/blocks-engine";
import { layerLabel } from "@nextlyhq/builder";
import type {
  ComponentSettingAnswer,
  ComponentSettingAsk,
  DefinitionAction,
} from "@nextlyhq/builder/ops";
import type {
  EditingTargetState,
  EditorState,
  LockRefusalFacts,
} from "@nextlyhq/builder/shell";
import {
  useBeforeDocumentAction,
  useDocumentActions,
  useDocumentLocale,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { toast } from "@nextlyhq/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  definitionActionPath,
  type DefinitionActionResult,
} from "../../../composition-actions-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import type { ComponentLibraryRead } from "../../component-library-client";

/**
 * One planned setting, held for the page's Save.
 *
 * @experimental Settles with the editor's binding controls.
 */
export interface HeldComponentSetting {
  readonly componentId: string;
  /** The id the plan minted, which the placement binds under. */
  readonly settingId: string;
  /** The component as the plan answered it, drawn while the hold is live. */
  readonly definition: ComponentDocument;
  /** The stored component the plan was made against, sent as `expect`. */
  readonly fingerprint: string;
  readonly action: Extract<DefinitionAction, { kind: "expose" }>;
  /** The language it was planned in, and is written in. */
  readonly locale?: string;
}

/** The editor's side of the hold: the page, its edits, and its locks' answer. */
type HeldEditor = Pick<EditorState, "document" | "applyAll" | "lockRefusalFor">;

/** The held settings, one per component. */
type Holds = ReadonlyMap<string, HeldComponentSetting>;

/** A placement's own values of its component's settings, by setting id. */
function storedValues(node: BlockNode): Record<string, unknown> {
  const overrides = isPlainRecord(node.props)
    ? node.props.overrides
    : undefined;
  return isPlainRecord(overrides) ? overrides : {};
}

/**
 * How a node uses a held setting: a placement of its component binding it,
 * or storing a value of its own for it, as the placement panel types one
 * once the setting is drawn. Either needs the setting written.
 */
function usesHeld(
  node: BlockNode,
  held: HeldComponentSetting
): { readonly binds: boolean; readonly stores: boolean } | undefined {
  if (node.type !== COMPONENT_INSTANCE_TYPE) return undefined;
  if (
    !isPlainRecord(node.props) ||
    node.props.componentId !== held.componentId
  ) {
    return undefined;
  }
  const binds =
    isPlainRecord(node.bindings) &&
    Object.hasOwn(node.bindings, settingBindingKey(held.settingId));
  const stores = Object.hasOwn(storedValues(node), held.settingId);
  return binds || stores ? { binds, stores } : undefined;
}

/** The placements of a held setting's component that bind it or store it. */
function placementsUsing(
  document: BlockDocument,
  held: HeldComponentSetting
): { readonly node: BlockNode; readonly binds: boolean }[] {
  const found: { node: BlockNode; binds: boolean }[] = [];
  walkNodes(document.nodes, node => {
    const use = usesHeld(node, held);
    if (use !== undefined) found.push({ node, binds: use.binds });
  });
  return found;
}

/**
 * The held settings the page still uses, by a binding or a value of its own:
 * an undo took a hold's binding off with the edit that made it, and the hold
 * goes with it, while a value another placement typed for it keeps it.
 *
 * @experimental Settles with the editor's binding controls.
 */
export function liveSettingHolds(
  document: BlockDocument,
  held: Holds
): HeldComponentSetting[] {
  return [...held.values()].filter(
    hold => placementsUsing(document, hold).length > 0
  );
}

/** The stored definitions with each live hold's planned component over them. */
function withHeldDefinitions(
  stored: DefinitionsById,
  live: readonly HeldComponentSetting[]
): DefinitionsById {
  if (live.length === 0) return stored;
  const drawn = new Map(stored);
  for (const hold of live) drawn.set(hold.componentId, hold.definition);
  return drawn;
}

/**
 * A refused hold's binding taken off as one edit, and the words saying so;
 * `unbound: false` when the editor would not take it off (its placement
 * locked since), so the hold stays and no Save stores the binding without
 * its setting.
 */
function refusedHold(
  editor: Pick<EditorState, "document" | "applyAll">,
  hold: HeldComponentSetting,
  title: string,
  refused: string
): { words: string; reason: string; unbound: boolean } {
  const using = placementsUsing(editor.document, hold);
  // Named as the page holds it: a binding when one placement binds it, a
  // value when the placements only store their own.
  const what = using.some(use => use.binds)
    ? "connection to it"
    : "value of it";
  const unbound = editor.applyAll(unbindOps(using, hold)) !== null;
  return {
    words: unbound
      ? `“${hold.action.label}” wasn't added to ${title}, so this page's ${what} was taken off. ${refused}`
      : `“${hold.action.label}” wasn't added to ${title}, and this page's ${what} couldn't be taken off, as its placement is locked. ${refused} Unlock it, or take it off, and save again.`,
    reason: refused,
    unbound,
  };
}

/** What the clean-up before a store did with the uses of settings never made. */
interface UnmadeUsesTaken {
  /** Whether any came off, so the page has an edit still to draw. */
  readonly took: boolean;
  /** Why the store can't go on, where a lock kept one, in the author's words. */
  readonly kept?: string;
}

/**
 * Take off each placement's use, a binding or a value of its own, of a
 * property its component doesn't have, which no hold here will make and the
 * page was not stored with, as one edit, and say so, with what happens `next`.
 *
 * Every one its lock allows: a locked block keeps its own, which the store
 * would be refused for, so the words answered name the block to unlock.
 */
function takeOffUnmadeUses(
  now: {
    readonly editor: HeldEditor;
    readonly held: Holds;
    readonly library: ComponentLibraryRead;
    readonly stored: BlockDocument | undefined;
  },
  written: ReadonlySet<string>,
  next: "goes on" | "save again"
): UnmadeUsesTaken {
  const { editor: at, held: holds, library: read } = now;
  const unmade = unmadeSettingUses(at.document, read, holds, {
    written,
    stored: storedUseKeys(now.stored),
  });
  const free = unmade.filter(
    entry => at.lockRefusalFor([entry.op]) === undefined
  );
  const locked = unmade.find(entry => !free.includes(entry));
  const kept =
    locked === undefined ? {} : { kept: keptByLock(at, read, locked) };
  if (free.length === 0) return { took: false, ...kept };
  if (at.applyAll(free.map(entry => entry.op)) === null) {
    return { took: false, ...kept };
  }
  const titles = [...new Set(free.map(entry => entry.componentId))].map(
    id => read.titleOf(id) ?? "the component"
  );
  // Named as the page held it, as a refused hold's words name it.
  const what = usesNamed(free);
  toast.warning(
    `This page used a property that ${titles.join(" and ")} doesn't have, which was never made, so this page's ${what} was taken off${next === "goes on" ? " before saving." : ". Save again to store it without it."}`,
    { duration: REFUSED_TOAST_MS }
  );
  return { took: true, ...kept };
}

/** Uses of a setting as the page holds them: bound, or storing a value. */
function usesNamed(uses: readonly { readonly bound: boolean }[]): string {
  return uses.some(use => use.bound) ? "connection to it" : "value of it";
}

/**
 * Why the page can't be stored while a lock keeps a placement's use of a
 * property never made: the placement, by its name in Layers, and the block
 * to unlock, which is the placement or one around it.
 */
function keptByLock(
  editor: HeldEditor,
  library: ComponentLibraryRead,
  use: UnmadeSettingUse
): string {
  const title = library.titleOf(use.componentId) ?? "its component";
  const node = findNode(editor.document.nodes, use.nodeId);
  const placement =
    node === undefined
      ? title
      : layerLabel(node, undefined, id => library.titleOf(id));
  const what = use.bound ? "is connected to" : "has a value of";
  const lock = editor.lockRefusalFor([use.op]);
  return `“${placement}” ${what} a property that ${title} doesn't have, which was never made, and it is locked. ${unlockWords(lock, placement)}, then save again.`;
}

/** "Unlock Offers": the block an author locked in Layers, by its name there. */
function unlockWords(
  lock: LockRefusalFacts | undefined,
  placement: string
): string {
  const named =
    lock?.code === "layers-locked" && lock.relation === "around"
      ? lock.label
      : placement;
  return `Unlock ${named}`;
}

/**
 * Write each live hold, made before or during the writing, stopping at the
 * first refused: its binding is taken off the page as one edit, and the
 * words saying so are answered.
 */
async function writeEachLive(
  now: {
    readonly current: {
      readonly editor: Pick<EditorState, "document" | "applyAll">;
      readonly held: Holds;
      readonly library: ComponentLibraryRead;
    };
  },
  drop: (hold: HeldComponentSetting) => void,
  written: Set<string>
): Promise<{ readonly words: string; readonly reason: string } | undefined> {
  const next = (): HeldComponentSetting | undefined =>
    liveSettingHolds(now.current.editor.document, now.current.held)[0];
  if (next() === undefined) return undefined;
  const read = now.current.library;
  try {
    // Asked again after each write rather than listed once: a setting made
    // while one is being written is bound by the page this Save stores, so
    // it is written before the Save goes on. Each written hold is dropped,
    // so this ends once no new one is made.
    for (let hold = next(); hold !== undefined; hold = next()) {
      const refused = await writeHeld(hold);
      if (refused === undefined) {
        written.add(writtenKey(hold.componentId, hold.settingId));
        drop(hold);
        continue;
      }
      const title = read.titleOf(hold.componentId) ?? "The component";
      const answer = refusedHold(now.current.editor, hold, title, refused);
      if (answer.unbound) drop(hold);
      return answer;
    }
    return undefined;
  } finally {
    read.retry();
  }
}

/**
 * Why a new setting of a component must wait, if it must: one is still being
 * planned for it, or one is held for the page's Save.
 */
function waitingRefusal(
  ask: ComponentSettingAsk,
  now: {
    readonly editor: Pick<EditorState, "document">;
    readonly held: Holds;
    readonly library: ComponentLibraryRead;
  },
  planning: ReadonlySet<string>
): string | undefined {
  const title = now.library.titleOf(ask.componentId) ?? "this component";
  if (planning.has(ask.componentId)) {
    return `Wait a moment: a new setting of ${title} is still being made.`;
  }
  const holding = liveSettingHolds(now.editor.document, now.held).some(
    hold => hold.componentId === ask.componentId
  );
  return holding
    ? `Save the page first: ${title} has a new setting waiting to be saved with it.`
    : undefined;
}

/**
 * Refuse the page's Save for a held setting its component refused, saying
 * why, with the way to save again; nothing when none was refused.
 */
function refuseSave(
  refused: { readonly words: string; readonly reason: string } | undefined,
  saveAgain: () => void
): void {
  if (refused === undefined) return;
  toast.error(`${refused.words} Nothing was saved yet.`, {
    duration: REFUSED_TOAST_MS,
    action: { label: "Save again", onClick: saveAgain },
  });
  throw new Error(refused.reason);
}

/** Refuse the page's Save where a lock kept a use of a setting never made. */
function refuseKept(kept: string | undefined, saveAgain: () => void): void {
  refuseSave(
    kept === undefined ? undefined : { words: kept, reason: kept },
    saveAgain
  );
}

/** Say why a store asked outside the page's Save can't go on for a lock. */
function sayKept(kept: string): void {
  toast.error(kept, { duration: REFUSED_TOAST_MS });
}

/** A written setting's key: its component and its id. */
function writtenKey(componentId: string, settingId: string): string {
  return `${componentId}\u0000${settingId}`;
}

/** The key of a placement's use of a setting, bound or storing a value. */
function useKey(nodeId: string, key: string): string {
  return `${nodeId}\u0000${key}`;
}

/**
 * Every binding and every value of a setting the page as stored holds, by
 * placement and the key a binding has, which a value is told by too.
 */
function storedUseKeys(stored: BlockDocument | undefined): {
  readonly bindings: ReadonlySet<string>;
  readonly values: ReadonlySet<string>;
} {
  const bindings = new Set<string>();
  const values = new Set<string>();
  if (stored === undefined || !Array.isArray(stored.nodes)) {
    return { bindings, values };
  }
  walkNodes(stored.nodes, node => {
    if (isPlainRecord(node.bindings)) {
      for (const key of Object.keys(node.bindings)) {
        bindings.add(useKey(node.id, key));
      }
    }
    for (const id of Object.keys(storedValues(node))) {
      values.add(useKey(node.id, id));
    }
  });
  return { bindings, values };
}

/** The ids of the settings a component has, or `undefined` if unreadable. */
function settingIdsOf(
  definition: BlockDocument | undefined
): ReadonlySet<string> | undefined {
  if (definition === undefined || !isComponentDocument(definition)) {
    return undefined;
  }
  const exposed: unknown = definition.exposed;
  return new Set(
    (Array.isArray(exposed) ? (exposed as unknown[]) : []).flatMap(entry =>
      isPlainRecord(entry) && typeof entry.id === "string" ? [entry.id] : []
    )
  );
}

/** One placement's uses of settings never made, and the edit taking them off. */
interface UnmadeSettingUse {
  readonly nodeId: string;
  readonly componentId: string;
  /** Whether it binds one, rather than only storing a value. */
  readonly bound: boolean;
  readonly op: BuilderOp;
}

/**
 * Each placement's bindings and values of settings its component doesn't
 * have, and the edit taking them off: judged only against a library read
 * whole, for a component it holds, past the settings held or written here.
 *
 * Never one the page was stored with: the library reads each component's
 * draft, which may have taken off a setting its live version still has, so
 * absence there proves nothing about a use already stored. One this page
 * holds and never stored, as a page recovered after a reload holds for a
 * setting it planned and never wrote, is what was never made; a value left
 * there is a field the page's Save refuses as unknown.
 */
function unmadeSettingUses(
  document: BlockDocument,
  library: ComponentLibraryRead,
  held: Holds,
  past: {
    readonly written: ReadonlySet<string>;
    readonly stored: ReturnType<typeof storedUseKeys>;
  }
): UnmadeSettingUse[] {
  if (library.state !== "ready" || library.truncated) return [];
  const found: UnmadeSettingUse[] = [];
  walkNodes(document.nodes, node => {
    if (node.type !== COMPONENT_INSTANCE_TYPE) return;
    if (!isPlainRecord(node.props)) return;
    const componentId = node.props.componentId;
    if (typeof componentId !== "string") return;
    const has = settingIdsOf(library.definitions.get(componentId));
    if (has === undefined) return;
    const neverMade = (id: string): boolean =>
      !has.has(id) &&
      held.get(componentId)?.settingId !== id &&
      !past.written.has(writtenKey(componentId, id));
    const bindings = Object.keys(
      isPlainRecord(node.bindings) ? node.bindings : {}
    ).filter(key => {
      const id = boundSettingId(key);
      return (
        id !== undefined &&
        neverMade(id) &&
        !past.stored.bindings.has(useKey(node.id, key))
      );
    });
    const values = Object.keys(storedValues(node)).filter(
      id => neverMade(id) && !past.stored.values.has(useKey(node.id, id))
    );
    if (bindings.length === 0 && values.length === 0) return;
    found.push({
      nodeId: node.id,
      componentId,
      bound: bindings.length > 0,
      op: withoutUses(node, bindings, values),
    });
  });
  return found;
}

/**
 * The edit taking bindings, by their keys, and values, by their settings'
 * ids, off a placement, its others kept. The props go whole, as an update
 * merges them at the top level, and each record goes once none is left, as a
 * placement holding none stores it.
 */
function withoutUses(
  node: BlockNode,
  bindingKeys: readonly string[],
  settingIds: readonly string[]
): BuilderOp {
  const bindings = { ...(isPlainRecord(node.bindings) ? node.bindings : {}) };
  for (const key of bindingKeys) delete bindings[key];
  const values = { ...storedValues(node) };
  for (const id of settingIds) delete values[id];
  const { overrides: _stored, ...rest } = isPlainRecord(node.props)
    ? node.props
    : {};
  const props =
    Object.keys(values).length === 0 ? rest : { ...rest, overrides: values };
  return Object.keys(bindings).length === 0
    ? { kind: "update", id: node.id, patch: { props }, unset: ["bindings"] }
    : { kind: "update", id: node.id, patch: { props, bindings } };
}

/**
 * The edit taking a refused hold off every placement using it: its binding,
 * and the value a placement stored for it, which nothing would read once the
 * setting isn't made.
 */
function unbindOps(
  using: readonly { readonly node: BlockNode }[],
  held: HeldComponentSetting
): BuilderOp[] {
  return using.map(({ node }) =>
    withoutUses(node, [settingBindingKey(held.settingId)], [held.settingId])
  );
}

/** The route's answer inside its mutation envelope. */
interface Envelope {
  readonly item: DefinitionActionResult;
}

/** One definition action on the route, as this author. */
async function sendAction(
  componentId: string,
  body: Record<string, unknown>
): Promise<DefinitionActionResult | undefined> {
  const answer = await writePluginRoute<Envelope>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: definitionActionPath(componentId),
    body,
  });
  return answer?.item;
}

/** What a failed request says, past a refusal with no words. */
function reasonOf(error: unknown): string {
  if ((error as { status?: unknown } | null)?.status === 409) {
    return "The component was changed by someone else since.";
  }
  return error instanceof Error && error.message !== ""
    ? error.message
    : "The component couldn't be saved.";
}

/**
 * The plan of a new setting, or why it would be refused, in the language the
 * page is edited in: a translated component is drawn in that language, so it
 * is changed in it.
 */
async function planSetting(
  ask: ComponentSettingAsk,
  locale: string | undefined
): Promise<HeldComponentSetting | { readonly refusal: string }> {
  const action = {
    kind: "expose" as const,
    nodeId: ask.nodeId,
    propPath: ask.propPath,
    label: ask.label,
  };
  let planned: DefinitionActionResult | undefined;
  try {
    planned = await sendAction(ask.componentId, {
      action,
      dryRun: true,
      ...(locale === undefined ? {} : { locale }),
    });
  } catch (error) {
    return { refusal: reasonOf(error) };
  }
  if (planned === undefined) {
    return { refusal: "The setting couldn't be planned. Try again." };
  }
  const refusal = planned.refusals[0];
  if (refusal !== undefined) return { refusal };
  return {
    componentId: ask.componentId,
    settingId: planned.targetId,
    definition: planned.definition,
    fingerprint: planned.fingerprint,
    action,
    ...(locale === undefined ? {} : { locale }),
  };
}

/**
 * Write one held setting to its component's working draft, or say why it was
 * not: the route refused it, the component changed since its plan, or the
 * write minted another id than the page binds.
 *
 * Never published from here, a page's Publish included: the component's
 * draft may hold other unpublished changes, which would go live on every page
 * placing it. A page published binding a setting its live component lacks is
 * named by the publish dialog instead, which asks before publishing the
 * component.
 */
async function writeHeld(
  hold: HeldComponentSetting
): Promise<string | undefined> {
  try {
    const written = await sendAction(hold.componentId, {
      action: hold.action,
      expect: hold.fingerprint,
      ...(hold.locale === undefined ? {} : { locale: hold.locale }),
    });
    if (written === undefined) return "The component couldn't be saved.";
    return written.targetId === hold.settingId
      ? undefined
      : "The component was changed by someone else since.";
  } catch (error) {
    return reasonOf(error);
  }
}

/** How long the refusal stays: long enough to read it and save again. */
const REFUSED_TOAST_MS = 15_000;

/**
 * One drain of the held settings at a time, shared by every leave and Save
 * asked while it is out: a second would write a hold the first is writing,
 * and its refusal, against the fingerprint the first moved, would take off
 * the binding the first just wrote.
 */
function useOneDrain(
  now: Parameters<typeof writeEachLive>[0],
  drop: (hold: HeldComponentSetting) => void,
  written: Set<string>
): () => ReturnType<typeof writeEachLive> {
  const draining = useRef<ReturnType<typeof writeEachLive> | undefined>(
    undefined
  );
  return useCallback(() => {
    const running = draining.current;
    if (running !== undefined) return running;
    const started = writeEachLive(now, drop, written).finally(() => {
      if (draining.current === started) draining.current = undefined;
    });
    draining.current = started;
    return started;
  }, [now, drop, written]);
}

/**
 * Waits, right after an edit made here, until the editor has drawn it.
 *
 * Everything that stores the document reads the one last drawn, and React
 * draws an edit made outside an event a task after it, as in a Save that
 * first puts back the last visit's changes. A store let on at once would take
 * the document from before the edit. Answered when the editor goes away too,
 * so a store is never left waiting.
 */
function useEditDrawn(document: BlockDocument): () => Promise<void> {
  const waiting = useRef<(() => void)[]>([]);
  const release = useCallback(() => {
    for (const drawn of waiting.current.splice(0)) drawn();
  }, []);
  useEffect(release, [document, release]);
  useEffect(() => release, [release]);
  return useCallback(
    () =>
      new Promise<void>(resolve => {
        waiting.current.push(resolve);
      }),
    []
  );
}

/**
 * What a store of the page does first with the settings held and those never
 * made: before the page's own Save, before a store of a copy of the document,
 * and before leaving for the form. What the last two answer is said where the
 * hold hands them out.
 */
function useHeldWrites(
  now: {
    readonly current: Parameters<typeof takeOffUnmadeUses>[0];
  },
  written: ReadonlySet<string>,
  drain: () => ReturnType<typeof writeEachLive>,
  editDrawn: () => Promise<void>
): {
  readonly writeHeldSettings: () => true | Promise<boolean>;
  readonly writeHeldBeforeLeaving: () => true | Promise<boolean>;
  /**
   * Each use of a setting never made taken off, and the page drawn without
   * it, before the page's own Save commits what is drawn. Why that Save can't
   * go on, where a lock kept one.
   */
  readonly withoutUnmadeUses: () => Promise<string | undefined>;
} {
  const writeLive = useCallback((): true | Promise<boolean> => {
    const { editor: shown, held: holds } = now.current;
    if (liveSettingHolds(shown.document, holds).length === 0) return true;
    return drain().then(refused => {
      if (refused === undefined) return true;
      toast.error(refused.words, { duration: REFUSED_TOAST_MS });
      return false;
    });
  }, [now, drain]);

  const writeHeldSettings = useCallback((): true | Promise<boolean> => {
    const { took, kept } = takeOffUnmadeUses(
      now.current,
      written,
      "save again"
    );
    if (kept !== undefined) sayKept(kept);
    return took || kept !== undefined ? Promise.resolve(false) : writeLive();
  }, [now, written, writeLive]);

  const withoutUnmadeUses = useCallback(async (): Promise<
    string | undefined
  > => {
    const { took, kept } = takeOffUnmadeUses(now.current, written, "goes on");
    if (took) await editDrawn();
    return kept;
  }, [now, written, editDrawn]);

  const writeHeldBeforeLeaving = useCallback((): true | Promise<boolean> => {
    // The form saves the page with nothing left to take these off. Answered
    // once the page is drawn without them, which is what the leave commits.
    const { took, kept } = takeOffUnmadeUses(now.current, written, "goes on");
    if (kept !== undefined) {
      sayKept(kept);
      return Promise.resolve(false);
    }
    const writing = took ? editDrawn().then(writeLive) : writeLive();
    if (writing === true) return true;
    return writing.then(async closes => {
      if (!closes) return false;
      // Looked at again: an Undo while a setting was written puts one back.
      const keptSince = await withoutUnmadeUses();
      if (keptSince !== undefined) sayKept(keptSince);
      return keptSince === undefined;
    });
  }, [now, written, writeLive, editDrawn, withoutUnmadeUses]);
  return { writeHeldSettings, writeHeldBeforeLeaving, withoutUnmadeUses };
}

/**
 * The held settings of an editor: the library it draws with, each live hold
 * over the stored component, and the host service that plans one.
 *
 * @experimental Settles with the editor's binding controls.
 */
export function useComponentSettingHold(
  editor: HeldEditor,
  library: ComponentLibraryRead,
  /**
   * The document edited as last stored, whose uses are never taken for
   * unmade.
   */
  stored?: BlockDocument
): {
  readonly library: ComponentLibraryRead;
  readonly makeComponentSetting: (
    ask: ComponentSettingAsk
  ) => Promise<ComponentSettingAnswer>;
  /**
   * Write each held setting before a store of a COPY of the document, taken
   * when the author asked: a header edited in place, a section saved, a new
   * component. `false` when something was taken off the document instead, a
   * refused setting's use or one never made, which the copy still holds: the
   * store is refused, and one asked again takes the document as it is then.
   * `true` at once when none is held.
   */
  readonly writeHeldSettings: () => true | Promise<boolean>;
  /**
   * The same before the editor closes for the form, where nothing holds a
   * setting. The leave takes the document as it is when this answers, so a
   * use never made comes off and the leave goes on; `false` only when a
   * setting was refused, so the editor stays open showing that. `true` at
   * once when there was nothing to do, so an ordinary leave stays
   * synchronous.
   */
  readonly writeHeldBeforeLeaving: () => true | Promise<boolean>;
} {
  const [held, setHeld] = useState<Holds>(() => new Map());
  // Read when an answer or the Save arrives, never from the render that
  // asked, so an edit made meanwhile is what is judged.
  const now = useRef({ editor, held, library, stored });
  now.current = { editor, held, library, stored };
  const actions = useDocumentActions();
  const locale = useDocumentLocale()?.code ?? undefined;
  // The language and the actions as they are when an answer arrives.
  const at = useRef({ language: locale, run: actions?.run });
  at.current = { language: locale, run: actions?.run };

  const live = useMemo(
    () => liveSettingHolds(editor.document, held),
    [editor.document, held]
  );
  const drawn = useMemo(
    () =>
      live.length === 0
        ? library
        : {
            ...library,
            definitions: withHeldDefinitions(library.definitions, live),
          },
    [library, live]
  );

  // Drops the hold written or refused, never one made in its place since:
  // a setting of the same component, planned while that one was written, is
  // the next to be written.
  const drop = useCallback((hold: HeldComponentSetting) => {
    const without = (current: Holds): Holds => {
      if (current.get(hold.componentId) !== hold) return current;
      const next = new Map(current);
      next.delete(hold.componentId);
      return next;
    };
    setHeld(without);
    // Read by a later write before this render commits.
    now.current = { ...now.current, held: without(now.current.held) };
  }, []);

  // The components a plan is being made for, so a second pick of the same
  // one waits rather than replacing the first plan's hold; and the settings
  // written from here, which the library may not show yet while it reads
  // the component again.
  const kept = useRef({
    planning: new Set<string>(),
    written: new Set<string>(),
  });

  const makeComponentSetting = useCallback(
    async (ask: ComponentSettingAsk): Promise<ComponentSettingAnswer> => {
      const { planning } = kept.current;
      const waiting = waitingRefusal(ask, now.current, planning);
      if (waiting !== undefined) return { refusal: waiting };
      planning.add(ask.componentId);
      let planned: Awaited<ReturnType<typeof planSetting>>;
      try {
        planned = await planSetting(ask, at.current.language);
      } finally {
        planning.delete(ask.componentId);
      }
      if ("refusal" in planned) return planned;
      setHeld(current => new Map(current).set(ask.componentId, planned));
      // Read by a Save before this render commits.
      now.current = {
        ...now.current,
        held: new Map(now.current.held).set(ask.componentId, planned),
      };
      return { settingId: planned.settingId };
    },
    []
  );

  const drain = useOneDrain(now, drop, kept.current.written);
  const editDrawn = useEditDrawn(editor.document);
  const { writeHeldSettings, writeHeldBeforeLeaving, withoutUnmadeUses } =
    useHeldWrites(now, kept.current.written, drain, editDrawn);

  useBeforeDocumentAction(async (action, store) => {
    // A binding or a value of a setting its component doesn't have, which no
    // hold here will make, as a page recovered after a reload holds, goes
    // first.
    const saveAgain = () => void at.current.run?.(action);
    refuseKept(await withoutUnmadeUses(), saveAgain);
    const { editor: shown, held: holds } = now.current;
    if (liveSettingHolds(shown.document, holds).length === 0) return;
    // A tracked write that failed refuses the Save anyway; the component is
    // written only with a page that will be stored.
    if (!(await store.writesSettled())) return;
    refuseSave(await drain(), saveAgain);
    // Looked at again: an Undo while a setting was written puts one back.
    refuseKept(await withoutUnmadeUses(), saveAgain);
  });

  return {
    library: drawn,
    makeComponentSetting,
    writeHeldSettings,
    writeHeldBeforeLeaving,
  };
}

/**
 * An editor's mount with its held settings: the library drawn with each live
 * hold over the stored component, and the service the placement panel plans
 * a new setting with.
 *
 * @experimental Settles with the editor's binding controls.
 */
export function useHeldComponentSettings<
  M extends {
    readonly editor: HeldEditor;
    readonly componentLibrary: ComponentLibraryRead;
    readonly stored?: BlockDocument;
    readonly editing?: Pick<EditingTargetState, "target">;
  },
>(
  mount: M
): M & {
  readonly makeComponentSetting: ReturnType<
    typeof useComponentSettingHold
  >["makeComponentSetting"];
  readonly writeHeldSettings: ReturnType<
    typeof useComponentSettingHold
  >["writeHeldSettings"];
  readonly writeHeldBeforeLeaving: ReturnType<
    typeof useComponentSettingHold
  >["writeHeldBeforeLeaving"];
} {
  // `editor` edits a header or footer while one is edited in place, and what
  // that was stored with is the version its editing started from, not the
  // page's. A setting written since is known as written.
  const target = mount.editing?.target;
  const held = useComponentSettingHold(
    mount.editor,
    mount.componentLibrary,
    target?.kind === "region" ? target.document : mount.stored
  );
  return {
    ...mount,
    componentLibrary: held.library,
    makeComponentSetting: held.makeComponentSetting,
    writeHeldSettings: held.writeHeldSettings,
    writeHeldBeforeLeaving: held.writeHeldBeforeLeaving,
  };
}

/**
 * A leave for the form that writes the held settings first, and leaves only
 * once they are written: the form saves the page, and once the editor closes
 * nothing holds a setting the page binds.
 *
 * @experimental Settles with the editor's binding controls.
 */
export function useLeavingWithHeldSettings(
  writeHeldSettings: () => true | Promise<boolean>,
  leave: () => void
): () => void {
  // The leave as it is when the writes end, not as it was when they began:
  // it commits the document it closes over, and the author may edit while
  // they are in flight.
  const latest = useRef(leave);
  latest.current = leave;
  return useMemo(
    () => leavingWithHeldSettings(writeHeldSettings, () => latest.current()),
    [writeHeldSettings]
  );
}

/** `useLeavingWithHeldSettings`'s leave, outside React. */
export function leavingWithHeldSettings(
  writeHeldSettings: () => true | Promise<boolean>,
  leave: () => void
): () => void {
  return () => {
    const written = writeHeldSettings();
    if (written === true) {
      leave();
      return;
    }
    void written.then(closes => {
      if (closes) leave();
    });
  };
}
