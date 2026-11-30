"use client";

/**
 * A tab's generated fields: one field per setting the tab draws, grouped,
 * with a list's view and the binding a link group is drawn with. Content and
 * Advanced each draw the block's settings placed in them.
 *
 * @module inspector-content-fields
 */

import {
  authoredText,
  findNode,
  type BlockDocument,
  type BlockNode,
  type BuilderOp,
} from "@nextlyhq/blocks-engine";
import { detectApplePlatform, Input, Label } from "@nextlyhq/ui";
import * as React from "react";

import { BindableField } from "../bindings/binding-controls";
import type { EditorState } from "../editor-state";
import { LINK_HINT_WORDS } from "../editor-words";
import { useLiveDraft } from "../live-draft";
import { keyHint, spokenKeyHint } from "../shell/key-hint";
import {
  useVisitorUnreadable,
  VisitorUnreadableNote,
} from "../shell/visitor-unreadable-context";

import { commitOnEnter } from "./commit-on-enter";
import {
  PropExposeControl,
  type ComponentFieldsBinding,
} from "./component-fields-panel";
import {
  contentControlFor,
  UnsupportedField,
  type ContentServices,
} from "./content/content-controls";
import { useStoredTarget } from "./content/link-control";
import { linkGroupOf, linkValueOf } from "./content/link-group";
import { ListMarkerNote } from "./content/list-marker-note";
import {
  propGroupsOf,
  type BindableOptions,
  type BindableWrapper,
} from "./content/prop-groups";
import { TOC_NOTE_PROP, TocLeftOutNote } from "./content/toc-left-out-note";
import { HeldByLock } from "./held-by-lock";
import {
  propLabel,
  type BlockInspection,
  type EditableProp,
} from "./inspector";
import { SettingSlot } from "./settings-filter";

/**
 * The prop whose binding a link group's lead is drawn with: the entry's,
 * where the link follows its bound entry, else the address's.
 *
 * The same precedence the renderer reads a link by (`linkFor` in
 * blocks-react's `blocks/props.ts`): an entry reference, both its halves
 * given, before the address. So a block whose entry is bound and whose
 * collection is set is drawn, and changed, as its entry, whether or not its
 * address is bound too; with no collection the renderer follows the address,
 * and so does the panel. A half counts as given stored or bound, as the
 * render fills a bound one before reading the link.
 */
function drawnBinding(
  lead: string,
  entry: BindableOptions["entryLink"],
  bindings: Readonly<Record<string, unknown>> | undefined,
  props: readonly EditableProp[]
): string {
  if (entry === undefined || bindings?.[entry.id] === undefined) return lead;
  const collection = props.find(prop => prop.name === entry.collection);
  // Read as the renderer reads it (`text`, which is `authoredText`).
  const given =
    bindings[entry.collection] !== undefined ||
    authoredText(collection?.value) !== "";
  return given ? entry.id : lead;
}

/** Whether the canvas draws a list's empty state, and the way to switch it. */
interface ListView {
  readonly showsEmpty: boolean;
  readonly onShowEmpty: (empty: boolean) => void;
  /** The count of the latest ask to fix this list's sort, when it has one. */
  readonly sortFieldAsked: number | undefined;
  /** Tag the list on the canvas while a new source waits for an input. */
  readonly onStillShowing: ((words: string | undefined) => void) | undefined;
}

/** A block's list view, where the editor keeps one. */
export function listViewOf(
  editor: EditorState,
  nodeId: string
): ListView | undefined {
  const show = editor.showListEmpty;
  if (show === undefined) return undefined;
  return {
    showsEmpty: editor.listsShowingEmpty?.has(nodeId) === true,
    onShowEmpty: empty => show(nodeId, empty),
    sortFieldAsked:
      editor.sortFieldAsked?.id === nodeId
        ? editor.sortFieldAsked.seq
        : undefined,
    onStillShowing:
      editor.tagListStillShowing === undefined
        ? undefined
        : words => editor.tagListStillShowing?.(nodeId, words),
  };
}

/** What a group is told of the list view: none drawn empty when none is kept. */
function listGroupView(listView: ListView | undefined): {
  showsEmpty: boolean;
  onShowEmpty: ListView["onShowEmpty"] | undefined;
  sortFieldAsked: number | undefined;
  onStillShowing: ListView["onStillShowing"];
} {
  return {
    showsEmpty: listView?.showsEmpty === true,
    onShowEmpty: listView?.onShowEmpty,
    sortFieldAsked: listView?.sortFieldAsked,
    onStillShowing: listView?.onStillShowing,
  };
}

/** The Text block, whose words are linked on the page with the format bar. */
const TEXT_BLOCK = "core/text";

/** The block whose words name a linked container's link first. */
const HEADING_BLOCK = "core/heading";

/** The prop a linkable container keeps its "Screen reader label" in. */
const LINK_LABEL_PROP = "linkLabel";

/**
 * Whether `prop` is a linkable container's "Screen reader label": the text
 * its Link section holds beside the address, as Box, Card and Column declare.
 */
function isLinkLabel(
  prop: EditableProp,
  props: readonly EditableProp[]
): boolean {
  // A section named, as the containers' Link is: two props placed nowhere
  // in particular are not one setting's parts.
  const section = prop.schema.section;
  return (
    prop.name === LINK_LABEL_PROP &&
    prop.schema.type === "text" &&
    section !== undefined &&
    props.some(
      each =>
        each.name === "link" &&
        each.schema.type === "url" &&
        each.schema.section === section
    )
  );
}

/**
 * The words of the first heading inside `node`, in page order, or
 * `undefined` where no heading inside holds words.
 */
export function firstHeadingWords(node: BlockNode): string | undefined {
  for (const children of Object.values(node.slots ?? {})) {
    for (const child of children) {
      if (child.type === HEADING_BLOCK) {
        const words = authoredText(child.props.text).trim();
        if (words !== "") return words;
      }
      const inner = firstHeadingWords(child);
      if (inner !== undefined) return inner;
    }
  }
  return undefined;
}

/**
 * What a linkable container's link is called while its "Screen reader label"
 * is empty, which the empty field shows: the first heading inside it, else
 * the linked page's or entry's title (`linkedTitle`, where it is known),
 * else the address. Empty where none of them is set.
 *
 * @param address - the link's address as the link is read (`linkValueOf`):
 *   an address the renderer would refuse, so draws no link with, names none.
 */
export function unlabelledLinkName(
  node: BlockNode,
  linkedTitle: string | undefined,
  address: string | undefined
): string {
  const heading = firstHeadingWords(node);
  if (heading !== undefined) return heading;
  const title = linkedTitle?.trim() ?? "";
  if (title !== "") return title;
  return address ?? "";
}

/**
 * A linkable container's "Screen reader label": typed as any text setting,
 * one undo step to a stretch, and, while empty, showing the name its link is
 * read aloud by without one.
 */
function LinkLabelField({
  prop,
  props,
  node,
  services,
  disabled,
  onCommit,
}: {
  prop: EditableProp;
  /** The block's props, for the link the label names. */
  props: readonly EditableProp[];
  /** The container, for the name its link has without a label. */
  node: BlockNode | undefined;
  services: ContentServices | undefined;
  disabled: boolean;
  onCommit: (name: string, value: unknown) => BlockDocument | null | void;
}): React.JSX.Element {
  const id = React.useId();
  // The linked page's or entry's title, looked up as the Link's own chip
  // looks it up, where the host lends a search to look it up with.
  const group = linkGroupOf(props);
  const linked =
    group === undefined
      ? ({ kind: "none" } as const)
      : linkValueOf(
          group,
          Object.fromEntries(props.map(each => [each.name, each.value]))
        );
  // A failed lookup is asked again when the author comes back to the field,
  // as the Link's chip asks again when they come back to it.
  const { lookup, retry } = useStoredTarget(services?.findLinkTargets, linked);
  const title = lookup.kind === "found" ? lookup.target.title : undefined;
  const stored = typeof prop.value === "string" ? prop.value : "";
  const live = useLiveDraft(stored);
  const write = (text: string): boolean =>
    text !== stored && onCommit(prop.name, text) !== null;
  const send = (): void => {
    live.end();
  };
  const placeholder =
    node === undefined
      ? ""
      : unlabelledLinkName(
          node,
          title,
          linked.kind === "address" ? linked.href : undefined
        );
  // The words a block gives the setting to explain it, as any field's.
  const hint =
    typeof prop.schema.hint === "string" && prop.schema.hint !== ""
      ? prop.schema.hint
      : undefined;
  return (
    <div className="nx-inspector__field" data-content-control="text">
      <Label htmlFor={id}>{propLabel(prop.name, prop.schema)}</Label>
      <Input
        id={id}
        type="text"
        disabled={disabled}
        value={live.draft}
        placeholder={placeholder}
        {...(hint === undefined ? {} : { "aria-describedby": `${id}-hint` })}
        onFocus={retry}
        onBlur={send}
        onChange={event => live.type(event.target.value, write)}
        onKeyDown={event => {
          commitOnEnter(event, send);
        }}
      />
      {hint === undefined ? null : (
        <p className="nx-inspector__note" id={`${id}-hint`}>
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * Under a Text's words: how to link some of them, with the Link key as this
 * keyboard spells it. Read once mounted, as the platform is the browser's.
 */
export function LinkWordsHint(): React.JSX.Element | null {
  const [apple, setApple] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    setApple(detectApplePlatform());
  }, []);
  const keys = apple === null ? null : keyHint("mod+k", apple);
  const spoken = apple === null ? null : spokenKeyHint("mod+k", apple);
  if (keys === null || spoken === null) return null;
  // The glyphs read well on screen and badly aloud ("⌘" is skipped or read
  // as a symbol), so a screen reader is given the keys in words instead.
  return (
    <p className="nx-inspector__note">
      {LINK_HINT_WORDS.linkWords} (
      {keys === spoken ? (
        keys
      ) : (
        <>
          <span aria-hidden="true">{keys}</span>
          <span className="nx-sr-only">{spoken}</span>
        </>
      )}
      ).
    </p>
  );
}

/** One field per setting in `rows`, or the note that there are none. */
export function ContentFields({
  inspection,
  rows,
  onCommit,
  services,
  reasonId,
  fields,
  writable,
  onCommitMany,
  document,
  listView,
  onApply,
}: {
  inspection: BlockInspection;
  /**
   * The settings this list draws, in order: those its tab holds. The rest of
   * the block's props are still read beside them, for a group or a control
   * whose choices depend on another prop.
   */
  rows: readonly EditableProp[];
  /** Apply one op as an edit: a binding's, which writes props and bindings at once. */
  onApply: (op: BuilderOp) => boolean;
  /** The document the block is in, for a group that reads around it. */
  document: BlockDocument;
  /** Whether the canvas draws this block's empty state, and the switch. */
  listView?: ListView | undefined;
  onCommit: (name: string, value: unknown) => BlockDocument | null | void;
  /** Several props written as one edit, for a block's prop groups. */
  onCommitMany: (
    changes: Readonly<Record<string, unknown>>
  ) => BlockDocument | null | void;
  services: ContentServices | undefined;
  /** The id of the lock reason a held field points to. */
  reasonId: string;
  /**
   * Whether one prop may be set: not on a locked block, and inside a
   * `contentOnly` area only for content props. The same rule the commit and
   * the save apply, asked so the field is drawn read-only rather than met with
   * a refusal.
   */
  writable: (name: string) => boolean;
  /** The component's own view, when the document is a component. */
  fields?: ComponentFieldsBinding | undefined;
}): React.JSX.Element {
  // The bindings on this block a visitor will not see filled, each said under
  // the field that draws its prop.
  const unreadable = useVisitorUnreadable(inspection.nodeId);
  // The block's bindings as the document holds them, so a bound prop draws
  // its chip in place of its own control.
  const bindings = findNode(document.nodes, inspection.nodeId)?.bindings;
  // A prop the inspector leaves out draws no control, but in a component's
  // view keeps its expose icon: a page may clear what hides it.
  const drawn = rows.filter(prop => prop.offered || fields !== undefined);
  if (drawn.length === 0) {
    return (
      <p className="nx-inspector__note">
        This block has no editable properties.
      </p>
    );
  }
  // What the block holds, for a control whose choices depend on another of
  // its props: a loop's sort offers its collection's fields.
  const values = Object.fromEntries(
    inspection.props.map(prop => [prop.name, prop.value])
  );
  // Props an author reads as one thing (a link and what qualifies it, an
  // image's source, its alt text) are drawn as one group, where the group's
  // lead prop sits; the others it draws get no row of their own. Built from
  // the props the block offers, so a sibling its own `onlyWithout` hides is
  // neither drawn nor written by a group.
  const groups = propGroupsOf(inspection.props.filter(prop => prop.offered));
  const leads = new Map(groups.map(group => [group.lead, group]));
  const grouped = new Set(groups.flatMap(group => [...group.drawn]));
  // A group's prop wrapped in the same binding controls a prop on its own
  // row gets, for the props the group offers: one chip, one menu and one
  // note for every bindable prop, wherever it is drawn.
  const bindableIn = (offered: ReadonlySet<string>): BindableWrapper =>
    function wrapBindable(lead, field, options) {
      const entry = options?.entryLink;
      const name = drawnBinding(lead, entry, bindings, inspection.props);
      const prop = inspection.props.find(each => each.name === name);
      // Offered by the group's lead: a bound entry id is drawn in its place.
      if (prop === undefined || !prop.offered || !offered.has(lead)) {
        return field;
      }
      const clears = options?.clearsOnBind ?? [];
      return (
        <BindableField
          nodeId={inspection.nodeId}
          prop={prop}
          blockLabel={inspection.label}
          binding={bindings?.[name]}
          entryLink={entry}
          document={document}
          services={services}
          disabled={!writable(name)}
          onApply={onApply}
          clearsOnBind={clears}
          // The props a bind would empty that may not be written here: a
          // bind or a change that would empty one is held, while the
          // fallback and the unbind, which empty nothing, stay offered.
          clearsLocked={clears.filter(each => !writable(each))}
        >
          {field}
        </BindableField>
      );
    };
  return (
    <div className="nx-inspector__fields">
      {drawn.map(prop => (
        // Hidden while the panel's filter keeps none of what it draws; a
        // group is kept by any of its props.
        <SettingSlot
          key={`${inspection.nodeId}:${prop.name}`}
          ids={[...(leads.get(prop.name)?.drawn ?? [prop.name])]}
        >
          {rowOf(prop)}
        </SettingSlot>
      ))}
    </div>
  );

  /**
   * A prop drawn inside its group: in a component's view still a prop of
   * its own to expose, named, with its icon, as a prop the inspector leaves
   * out is, so a placement may still set it; elsewhere nothing.
   */
  function exposedOnly(prop: EditableProp): React.ReactNode {
    if (fields === undefined) return null;
    return (
      <div
        key={`${inspection.nodeId}:${prop.name}`}
        className="nx-inspector__prop"
      >
        <p className="nx-inspector__note">
          {propLabel(prop.name, prop.schema)}
        </p>
        <PropExposeControl
          binding={fields}
          nodeId={inspection.nodeId}
          prop={prop}
        />
      </div>
    );
  }

  function rowOf(prop: EditableProp): React.ReactNode {
    const group = leads.get(prop.name);
    if (group === undefined && grouped.has(prop.name)) return exposedOnly(prop);
    const groupField =
      group === undefined ? undefined : (
        <React.Fragment key={`${inspection.nodeId}:${prop.name}`}>
          {group.render({
            props: inspection.props,
            writable,
            reasonId,
            services,
            placedWith: inspection.placedWith,
            onCommitMany,
            document,
            nodeId: inspection.nodeId,
            ...listGroupView(listView),
            bindable: bindableIn(group.bindable),
          })}
        </React.Fragment>
      );
    // Under the field: the props it draws whose bound value a visitor
    // will not see, a group's included.
    const note = (
      <VisitorUnreadableNote
        bindings={unreadable}
        props={group === undefined ? new Set([prop.name]) : group.drawn}
        // A library fallback named by its file, as the image row names it.
        services={services}
      />
    );
    // Named as the block names it, so its icon is not drawn bare.
    const field = !prop.offered ? (
      <p className="nx-inspector__note">{propLabel(prop.name, prop.schema)}</p>
    ) : (
      (groupField ?? (
        <HeldByLock
          // Keyed by node AND prop: a bare prop name would let React reuse
          // one block's field for the next block's same-named prop, so the
          // input would keep the previous block's uncommitted text.
          key={`${inspection.nodeId}:${prop.name}`}
          // A held field points at the reason in the card.
          reasonId={writable(prop.name) ? undefined : reasonId}
        >
          <BindableField
            nodeId={inspection.nodeId}
            prop={prop}
            blockLabel={inspection.label}
            binding={bindings?.[prop.name]}
            document={document}
            services={services}
            disabled={!writable(prop.name)}
            onApply={onApply}
          >
            {isLinkLabel(prop, inspection.props) ? (
              <LinkLabelField
                prop={prop}
                props={inspection.props}
                node={findNode(document.nodes, inspection.nodeId)}
                services={services}
                disabled={!writable(prop.name)}
                onCommit={onCommit}
              />
            ) : (
              <PropField
                prop={prop}
                disabled={!writable(prop.name)}
                onCommit={onCommit}
                services={services}
                values={values}
              />
            )}
          </BindableField>
        </HeldByLock>
      ))
    );
    // Under a List's "List as": whether a marker of its own overrides it.
    // Held as "List as" is: a design prop may be set exactly where the
    // block's styles may change, so the same lock check (Layers, a block it
    // sits inside, a content-only area) holds the Clear that writes them.
    // Under a Table of contents' "Headings": where a heading is left out.
    // Under a Text's words: how to link some of them.
    const marker =
      prop.name === "kind" ? (
        <ListMarkerNote
          node={findNode(document.nodes, inspection.nodeId)}
          disabled={!writable(prop.name)}
          onApply={onApply}
        />
      ) : prop.name === TOC_NOTE_PROP ? (
        <TocLeftOutNote node={findNode(document.nodes, inspection.nodeId)} />
      ) : inspection.blockName === TEXT_BLOCK && prop.name === "text" ? (
        <LinkWordsHint />
      ) : null;
    if (fields === undefined) {
      // Always a fragment under one key, so a note appearing or going
      // never remounts the field above it and its uncommitted text.
      return (
        <React.Fragment key={`${inspection.nodeId}:${prop.name}`}>
          {field}
          {note}
          {marker}
        </React.Fragment>
      );
    }
    // The switch sits OUTSIDE the lock's fieldset: a prop a lock holds is
    // still one a designer may try to expose, and the refusal that says
    // why is the answer they need, which a disabled switch would withhold.
    return (
      <div
        key={`${inspection.nodeId}:${prop.name}`}
        className="nx-inspector__prop"
      >
        {field}
        {note}
        {marker}
        <PropExposeControl
          binding={fields}
          nodeId={inspection.nodeId}
          prop={prop}
        />
      </div>
    );
  }
}

function PropField({
  prop,
  disabled,
  onCommit,
  services,
  values,
}: {
  prop: EditableProp;
  disabled: boolean;
  onCommit: (name: string, value: unknown) => BlockDocument | null | void;
  services: ContentServices | undefined;
  /** The block's props as stored, for a control that reads another of them. */
  values: Readonly<Record<string, unknown>>;
}): React.JSX.Element {
  // Unique per mount, so two editors on one page never share a field id and a
  // label never points at the other editor's control.
  const id = React.useId();
  const Control = contentControlFor(prop.schema.type);

  if (Control === undefined) {
    return <UnsupportedField prop={prop} />;
  }

  return (
    <Control
      id={id}
      prop={prop}
      disabled={disabled}
      onCommit={onCommit}
      services={services}
      values={values}
    />
  );
}
