"use client";

/**
 * The inspector's Content tab: the block's own inspector or the generated
 * fields of the settings it places in Content; and the one write path every
 * content control shares.
 *
 * @module inspector-content-tab
 */

import {
  findNode,
  type BlockDocument,
  type BlockNode,
  type BlockInspectorProps,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import type { PageStyleCascade } from "@nextlyhq/blocks-react";
import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import * as React from "react";

import { EMBED_BLOCK_TYPE, embedLinkOp } from "../canvas/embed-states-model";
import { applyOps, type BuilderOp } from "../op-vocabulary";
import { HELD_KINDS } from "../rights/held-kinds";
import { declaredPropKinds } from "../rights/prop-edit-kind";
import {
  useVisitorUnreadable,
  VisitorUnreadableNote,
} from "../shell/visitor-unreadable-context";
import type { AskedSetting } from "../store/editor-asks";
import type { EditorState } from "../store/editor-state";

import {
  PropExposeControl,
  type ComponentFieldsBinding,
} from "./component-fields-panel";
import { offersFoldIcon } from "./content/accordion-icon";
import { accordionContentSections } from "./content/accordion-icon-field";
import { columnsContentSection } from "./content/columns-layout-field";
import {
  AskSettingContext,
  type ContentServices,
} from "./content/content-controls";
import { embedSectionBodies } from "./content/embed-sections";
import { FORM_BLOCK } from "./content/form-picked";
import { formSectionBodies, formSourceSections } from "./content/form-sections";
import { useFormSources } from "./content/form-source-control";
import { galleryContentSections } from "./content/gallery-fields";
import { commitLinkChanges } from "./content/link-control";
import { MenuPanelContext } from "./content/menu-phone-control";
import { PropRefusalContext, type PropRefusal } from "./content/prop-refusal";
import { HeldForRole } from "./held-for-role";
import {
  blockIsReadOnly,
  builderContentSectionsOf,
  contentRowsOf,
  designIsWritable,
  designReadOnlyReason,
  fieldLabel,
  lockViewOf,
  propIsWritable,
  propPatch,
  writablePropsOf,
  type BlockInspection,
  type EditableProp,
} from "./inspector";
import { ContentFields, listViewOf } from "./inspector-content-fields";
import type { BlockInspectorResolver } from "./inspector-panel-types";
import { keptWhileHidden, ownBlockChanged } from "./kept-while-hidden";
import {
  PanelSections,
  rowsHoldValue,
  type PanelSection,
} from "./panel-section";
import { useSettingsMatch } from "./settings-filter";

/**
 * The Content tab: what the block says, shows or links to. Kept mounted while
 * hidden, so a field's uncommitted text survives a look at another tab; drawn
 * again then only when its own block changes.
 */
export const ContentTab: React.NamedExoticComponent<
  React.ComponentProps<typeof DrawnContentTab>
> = keptWhileHidden(DrawnContentTab, ownBlockChanged);

function DrawnContentTab({
  block,
  editor,
  onCommit: commit,
  inspectors,
  services,
  reasonId,
  fields,
  around,
}: {
  block: BlockInspection;
  editor: EditorState;
  onCommit: (name: string, value: unknown) => BlockDocument | null | void;
  inspectors: BlockInspectorResolver | undefined;
  services: ContentServices | undefined;
  /** The id of the lock reason held controls point to, in the card. */
  reasonId: string;
  /** Whether the Content tab is the one showing. */
  onScreen: boolean;
  /** The component's own view, when the document is a component. */
  fields: ComponentFieldsBinding | undefined;
  /** The page around the block, for a section the builder draws itself. */
  around?: ContentAround | undefined;
}): React.JSX.Element {
  // Why a write was refused, for a field that says so (`prop-refusal.ts`).
  const refusal = usePropRefusal(editor);
  // The block shown and the site's screen sizes, for a Menu's controls.
  const menuPanel = React.useMemo(
    () => ({ nodeId: block.nodeId, sizes: around?.breakpoints }),
    [block.nodeId, around?.breakpoints]
  );
  // The way a control takes the author to one of this block's settings on
  // another tab (an Icon's size, in Style), where the editor can take them.
  const askSetting = editor.askSetting;
  const askHere = React.useMemo(
    () =>
      askSetting === undefined
        ? undefined
        : (setting: AskedSetting) => askSetting(block.nodeId, setting),
    [askSetting, block.nodeId]
  );
  return (
    <AskSettingContext.Provider value={askHere}>
      <MenuPanelContext.Provider value={menuPanel}>
        <PropRefusalContext.Provider value={refusal}>
          <ContentSurface
            // Keyed by node, so a custom inspector holding local state does not
            // carry one block's draft to the next, as the generated fields do not.
            key={`${block.nodeId}:content`}
            inspection={block}
            editor={editor}
            onCommit={commit}
            inspectors={inspectors}
            services={services}
            reasonId={reasonId}
            fields={fields}
            around={around}
          />
        </PropRefusalContext.Provider>
      </MenuPanelContext.Provider>
    </AskSettingContext.Provider>
  );
}

/**
 * What a section the builder draws in Content reads of the page around the
 * block: Columns' Stack on names the site's devices, and reads a stack
 * reaching the row through the canvas's cascade.
 */
interface ContentAround {
  readonly breakpoints: BreakpointSet | undefined;
  readonly cascade: PageStyleCascade | undefined;
  readonly renderedTag: string | undefined;
}

/**
 * Set one prop of one node: the one write path every content control shares.
 *
 * The patch is built from the node in `document`, which the caller passes as
 * the document the edit applies to, and the result is returned so a caller
 * making several edits in a row can build the next one on it. The props are
 * copied whole (`propPatch`), so a patch built from an older copy would put
 * back every value an edit since then changed.
 *
 * @returns the document after the edit, or `null` when it was not applied
 */
export function commitProp(
  editor: EditorState,
  document: BlockDocument,
  id: string,
  name: string,
  value: unknown
): BlockDocument | null {
  // Refused here, for every caller: a lock set after a field drew must still
  // stop the write, and inside a `contentOnly` area only content may change.
  if (!propIsWritable(document, id, name, lockViewOf(editor))) return null;
  const node = findNode(document.nodes, id);
  if (node === undefined) return null;
  return editor.apply(propWriteOp(editor, document, node, name, value));
}

/**
 * The op that sets one prop of `node`: the props copied whole
 * (`propPatch`). An Embed's link, typed or pasted into its Link field, takes
 * the provider's shape with it, in the same step, as a link pasted on the
 * canvas does.
 */
function propWriteOp(
  editor: EditorState,
  document: BlockDocument,
  node: BlockNode,
  name: string,
  value: unknown
): BuilderOp {
  if (
    node.type === EMBED_BLOCK_TYPE &&
    name === "src" &&
    typeof value === "string"
  ) {
    const linked = embedLinkOp(document, node.id, value, {
      shape: designIsWritable(document, node.id, lockViewOf(editor)),
    });
    if (linked !== null) return linked;
  }
  return { kind: "update", id: node.id, patch: propPatch(node, name, value) };
}

/**
 * Why {@link commitProp} refused to write `value`, for the field that asked
 * to say so. Asked once it has refused, of the rules it was refused by: the
 * lock rule the write asks first, then the op layer, with the page's size
 * limit lifted. An edit the op layer refuses under the page's limits and
 * takes without the size limit was refused for its size.
 */
export function propRefusal(
  editor: EditorState,
  document: BlockDocument,
  id: string,
  name: string,
  value: unknown
): PropRefusal {
  if (!propIsWritable(document, id, name, lockViewOf(editor))) return "locked";
  const node = findNode(document.nodes, id);
  if (node === undefined) return "refused";
  const op = propWriteOp(editor, document, node, name, value);
  if (applies(document, op, editor.limits)) return "refused";
  const unsized = { ...editor.limits, maxBytes: Number.MAX_SAFE_INTEGER };
  return applies(document, op, unsized) ? "size-limit" : "refused";
}

/**
 * {@link propRefusal} for the panel's selected block, as the Content tab's
 * `PropRefusalContext` gives it: asked of the block and document the panel's
 * write used, which is the selection at the moment of asking.
 */
function usePropRefusal(
  editor: EditorState
): (name: string, value: unknown) => PropRefusal {
  return React.useCallback(
    (name: string, value: unknown): PropRefusal => {
      const id = editor.selectedId;
      if (id === null) return "refused";
      return propRefusal(editor, editor.document, id, name, value);
    },
    [editor]
  );
}

/** Whether the op layer takes `op` on `document` under `limits`. */
function applies(
  document: BlockDocument,
  op: BuilderOp,
  limits: EditorState["limits"]
): boolean {
  try {
    applyOps(document, [op], limits);
    return true;
  } catch {
    return false;
  }
}

/** The Content sections the builder draws itself for the block, if any. */
function builderSectionsOf(
  inspection: BlockInspection,
  editor: EditorState,
  around: ContentAround | undefined,
  reasonId: string,
  services: ContentServices | undefined
): PanelSection[] {
  const labels = builderContentSectionsOf(inspection.blockName);
  if (labels.length === 0) return [];
  // Layout, Stack on, Columns and On mobile write the block's design, so a
  // design lock holds them.
  const designHeldBy =
    designReadOnlyReason(
      editor.document,
      inspection.nodeId,
      lockViewOf(editor)
    ) === undefined
      ? undefined
      : reasonId;
  const gallery = galleryContentSections(
    {
      editor,
      nodeId: inspection.nodeId,
      breakpoints: around?.breakpoints,
      services,
      reasonId,
      designHeldBy,
    },
    labels
  );
  if (gallery.length > 0) return gallery;
  // A fold icon (an Accordion's, a Table of contents') is drawn after the
  // block's own sections, below.
  if (offersFoldIcon(inspection.blockName)) return [];
  const [label] = labels;
  if (label === undefined) return [];
  const section = columnsContentSection({
    editor,
    nodeId: inspection.nodeId,
    blockName: inspection.blockName,
    label,
    breakpoints: around?.breakpoints,
    cascade: around?.cascade,
    renderedTag: around?.renderedTag,
    heldBy: designHeldBy,
  });
  return section === undefined ? [] : [section];
}

/**
 * The builder's sections and the block's own, as one list: a block's
 * section named as one the builder draws is drawn inside it, after the
 * builder's controls, so the two never share a name in one tab.
 */
function joinedSections(
  builder: readonly PanelSection[],
  own: readonly PanelSection[]
): PanelSection[] {
  const named = new Set(builder.map(section => section.key));
  return [
    ...builder.map(section => {
      const same = own.find(each => each.key === section.key);
      if (same === undefined) return section;
      return {
        ...section,
        holdsValue: section.holdsValue || same.holdsValue,
        body: (
          <>
            {section.body}
            {same.body}
          </>
        ),
      };
    }),
    ...own.filter(section => !named.has(section.key)),
  ];
}

/**
 * A Content section whose every control writes one of the block's props, held
 * for a person whose role can't change words and images: a change to a prop
 * on the Content tab is words, as the server reads it (`pageEditKinds`).
 */
function heldAsContent(section: PanelSection): PanelSection {
  return {
    ...section,
    body: (
      <HeldForRole kind={HELD_KINDS.contentProps}>{section.body}</HeldForRole>
    ),
  };
}

/**
 * The Content tab: the block's own inspector where it names one the host
 * loaded, and the generated fields otherwise.
 *
 * Only the content controls are replaced. The identity fields above the tabs,
 * the whole Style tab and the whole Advanced tab are drawn for every block,
 * so a plugin's inspector cannot lose them.
 */
function ContentSurface({
  inspection,
  editor,
  onCommit,
  inspectors,
  services,
  reasonId,
  fields,
  around,
}: {
  inspection: BlockInspection;
  editor: EditorState;
  onCommit: (name: string, value: unknown) => BlockDocument | null | void;
  inspectors: BlockInspectorResolver | undefined;
  services: ContentServices | undefined;
  reasonId: string;
  /** The component's own view, when the document is a component. */
  fields: ComponentFieldsBinding | undefined;
  around: ContentAround | undefined;
}): React.JSX.Element {
  // A block's own inspector knows nothing of bindings visitors will not see,
  // so beside one, every such binding on the block is said above it.
  const unreadable = useVisitorUnreadable(inspection.nodeId);
  const filterOn = useSettingsMatch().active;
  // Which props the block's locks leave writable, read once per document and
  // block rather than once per field the tab draws.
  const writable = React.useMemo(
    () =>
      writablePropsOf(editor.document, inspection.nodeId, lockViewOf(editor)),
    [editor, inspection.nodeId]
  );
  const fieldsFor = (rows: readonly EditableProp[]): React.JSX.Element => (
    <ContentFields
      inspection={inspection}
      rows={rows}
      onCommit={onCommit}
      services={services}
      reasonId={reasonId}
      fields={fields}
      writable={writable}
      onCommitMany={changes =>
        commitLinkChanges(editor, inspection.nodeId, changes)
      }
      // A binding's edits, applied as any other edit of the block.
      // Whether the editor took it: a refused edit is said, not assumed.
      onApply={op => editor.apply(op) !== null}
      // "Show me" under a linked container's Link selects the block it names.
      onShow={editor.select}
      document={editor.document}
      listView={listViewOf(editor, inspection.nodeId)}
    />
  );
  // The Form's Fields and After sending, which the builder draws in place
  // of their generated rows.
  const stored =
    findNode(editor.document.nodes, inspection.nodeId)?.props ?? {};
  // Where a Form's form comes from, read only while a Form is inspected.
  const formSources = useFormSources(
    inspection.blockName === FORM_BLOCK ? services?.listForms : undefined
  );
  const formBodies = formSectionBodies({
    inspection,
    stored,
    services,
    writable,
    onCommit: (name, value) => {
      onCommit(name, value);
    },
    rowsOf: fieldsFor,
    exposeOf:
      fields === undefined
        ? undefined
        : prop => (
            <PropExposeControl
              binding={fields}
              nodeId={inspection.nodeId}
              prop={prop}
            />
          ),
  });
  // The Embed's section: its Link, which writes the provider's shape with
  // the link, and the settings that apply to what the link is.
  const embedNode = findNode(editor.document.nodes, inspection.nodeId);
  const embedBodies = embedSectionBodies({
    inspection,
    stored: embedNode?.props ?? {},
    linkBound: embedNode?.bindings?.src !== undefined,
    services,
    writable,
    onCommit: (name, value) => {
      onCommit(name, value);
    },
    rowsOf: fieldsFor,
  });
  // Each section the block places in Content, folding on its own, after
  // the ones the builder draws for a core block (Columns' layout, a
  // Gallery's Pictures and Layout); a block
  // with none draws the fields' own note that there is nothing to set.
  const sections = [
    ...joinedSections(
      [
        // Which form a Form sends is one of its props: words, as the
        // server reads a change to it.
        ...formSourceSections({
          inspection,
          stored,
          sources: formSources,
          writable,
          onCommit: (name, value) => {
            onCommit(name, value);
          },
        }).map(heldAsContent),
        ...builderSectionsOf(inspection, editor, around, reasonId, services),
      ],
      // A section the builder draws as `null` is one the block has no use
      // for as it stands: a picked form's own fields.
      inspection.sections.content.flatMap(section => {
        const body =
          formBodies?.has(section.label) === true
            ? formBodies.get(section.label)
            : (embedBodies?.get(section.label) ?? fieldsFor(section.rows));
        return body === null || body === undefined
          ? []
          : [
              heldAsContent({
                key: section.label,
                label: section.label,
                holdsValue: rowsHoldValue(section.rows),
                body,
              }),
            ];
      })
    ),
    // An Accordion's Icon, after its Behaviour: what the questions show,
    // read after how they open. Held by a design lock, as it writes styles.
    ...accordionContentSections(
      {
        editor,
        nodeId: inspection.nodeId,
        designHeldBy:
          designReadOnlyReason(
            editor.document,
            inspection.nodeId,
            lockViewOf(editor)
          ) === undefined
            ? undefined
            : reasonId,
        breakpoints: around?.breakpoints,
        cascade: around?.cascade,
        renderedTag: around?.renderedTag,
      },
      builderContentSectionsOf(inspection.blockName)
    ),
  ];
  const generated =
    sections.length === 0 ? (
      <HeldForRole kind={HELD_KINDS.contentProps}>
        {fieldsFor(contentRowsOf(inspection))}
      </HeldForRole>
    ) : (
      <PanelSections tab="content" sections={sections} />
    );
  const Custom =
    inspection.inspector === undefined
      ? undefined
      : inspectors?.(inspection.inspector);
  // While the panel is filtered, the generated fields are drawn, which the
  // filter can hide row by row; the block's own inspector knows nothing of it.
  if (Custom === undefined || filterOn) return generated;
  return (
    <>
      <VisitorUnreadableNote
        bindings={unreadable}
        props={new Set(unreadable.map(binding => binding.prop))}
        // A library fallback named by its file, as the image row names it.
        services={services}
      />
      <CustomInspectorBoundary fallback={generated}>
        {/* A block's own inspector may write any prop its block declares,
            each the kind the server reads it as: held only where the person
            may make none of them, and each write judged as it is made. */}
        <HeldForRole kind={declaredPropKinds(inspection.blockName)}>
          <CustomInspector
            Inspector={Custom}
            nodeId={inspection.nodeId}
            editor={editor}
          />
        </HeldForRole>
        {/*
          A block's own inspector draws its own controls and knows nothing of
          exposing them, so in a component's view its props are listed again
          beneath it, each with its switch.
        */}
        {fields === undefined ? null : (
          <ExposeRows inspection={inspection} fields={fields} />
        )}
      </CustomInspectorBoundary>
    </>
  );
}

/**
 * Each Content setting's expose switch, for a block whose own inspector draws
 * its controls. The Advanced tab draws its own settings' switches.
 */
function ExposeRows({
  inspection,
  fields,
}: {
  inspection: BlockInspection;
  fields: ComponentFieldsBinding;
}): React.JSX.Element {
  return (
    <div className="nx-inspector__fields" data-expose-rows="">
      {contentRowsOf(inspection).map(prop => (
        <div
          key={`${inspection.nodeId}:${prop.name}:expose`}
          className="nx-inspector__prop"
        >
          <p className="nx-inspector__note">{fieldLabel(prop.name)}</p>
          <PropExposeControl
            binding={fields}
            nodeId={inspection.nodeId}
            prop={prop}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * A block's own inspector, given the contract every one is given.
 *
 * `commit` is the generated controls' own write path, addressed to THIS node
 * rather than to whatever is selected when it is called, with one guard in
 * front, asked of the document at the moment of the call: nothing is written
 * to a locked block, and inside a `"contentOnly"` area only its content props
 * are. `readOnly` tells the component to draw itself disabled, but the
 * component is plugin code, and a lock that held only while the plugin
 * honoured a flag would not be a lock. So the refusal is here, whatever the
 * component does with the flag.
 */
function CustomInspector({
  Inspector,
  nodeId,
  editor,
}: {
  Inspector: React.ComponentType<BlockInspectorProps>;
  nodeId: string;
  editor: EditorState;
}): React.JSX.Element | null {
  /*
   * The editor and the document every commit reads, held where any copy of
   * `commit` sees the latest.
   *
   * A component may commit twice in one handler, before the panel re-renders,
   * or hold `commit` across an await while the document moves on. Either way
   * the render's `editor.document` is out of date when the call runs, and a
   * patch built from it would put back what changed in between (`propPatch`
   * copies the props whole) and miss a lock set meanwhile. So each render
   * publishes its editor here, each commit advances the document to what its
   * own write produced, and the callback itself never changes.
   */
  const live = React.useRef({ editor, document: editor.document });
  useIsomorphicLayoutEffect(() => {
    live.current = { editor, document: editor.document };
  }, [editor]);
  const commit = React.useCallback(
    (name: string, value: unknown): void => {
      const { editor: current, document } = live.current;
      if (!propIsWritable(document, nodeId, name, lockViewOf(current))) {
        return;
      }
      const next = commitProp(current, document, nodeId, name, value);
      if (next !== null) live.current = { editor: current, document: next };
    },
    [nodeId]
  );
  const node = findNode(editor.document.nodes, nodeId);
  if (node === undefined) return null;
  return (
    <div className="nx-inspector__fields" data-inspector="custom">
      <Inspector
        node={node}
        props={node.props}
        commit={commit}
        readOnly={blockIsReadOnly(editor.document, nodeId)}
      />
    </div>
  );
}

/**
 * Keeps a plugin inspector that throws from taking the editor down with it.
 *
 * The generated controls are drawn instead, with a note, so the author can go
 * on editing the block: a broken plugin component is a reason to lose its
 * nicer controls, never the block's content.
 */
class CustomInspectorBoundary extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): React.ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <>
        <p className="nx-inspector__note" role="status">
          This block&apos;s own controls could not be shown, so its standard
          controls are shown instead.
        </p>
        {this.props.fallback}
      </>
    );
  }
}
