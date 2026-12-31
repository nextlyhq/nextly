"use client";

/**
 * "Make this a property of the component", in a placement's inspector: the
 * component's props a field could fill that are not settings yet, each with
 * two buttons, each icon meaning what it means everywhere in the builder.
 *
 * - The component mark, "Let each page change Kicker · Text": asks the host
 *   to add the setting, named after the prop, and binds nothing; the
 *   placement stores what it shows now as its own value of the setting, so
 *   it keeps showing it until a page sets another.
 * - The database icon, "Connect Kicker · Text to a field": the field picker.
 *   A pick asks the host to add the setting, named after the field, and binds
 *   this placement's new setting to that field in one edit.
 *
 * The host writes the component with the page's next save. Both are drawn at
 * rest: they are the row's only controls, so a row whose buttons showed only
 * on hover read as a list of names with nothing to press.
 *
 * @module make-component-setting-section
 */
import {
  exposedValueFits,
  exposureTypeForProp,
  findNode,
  isOneParagraphProp,
  oneParagraphLines,
  settingBindingKey,
  toOneParagraph,
  type BlockDocument,
  type BuilderOp,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";
import { Popover, PopoverTrigger } from "@nextlyhq/ui";
import { Check, Component, Database } from "lucide-react";
import * as React from "react";

import { BindingPicker, pickOp } from "../bindings/binding-picker";
import {
  connectToAField,
  letEachPageChange,
  PROPERTY_WORDS,
} from "../glossary/words";
import {
  settingCandidates,
  type SettingCandidate,
} from "../make-component-setting";
import { BlockPopoverContent } from "../popups/block-popover";

import type { ContentServices } from "./content/content-controls";
import { setOverrideOp } from "./instance-inspector";

/** What the section needs of the placement and the editor. */
export interface MakeSettingPlacement {
  readonly nodeId: string;
  readonly componentId: string;
  /** The component's name, as the panel titles it. */
  readonly label: string;
  /**
   * How many saved pages place the component, where the library can say: the
   * stored count, which leaves out this page until it is saved with it.
   */
  readonly usedOn: number | undefined;
  /** The component, or `undefined` where it could not be read. */
  readonly definition: ComponentDocument | undefined;
  /** Whether the lookup held the component, as the panel's rows read it. */
  readonly definitionFound: boolean;
  /** Whether the placement is locked, which offers no new setting. */
  readonly locked: boolean;
  readonly document: BlockDocument;
  readonly services: ContentServices | undefined;
  /** Apply one op as an edit; `false` where the editor refused it. */
  readonly onApply: (op: BuilderOp) => boolean;
}

/** A pick, as the field picker hands it. */
type Picked = Parameters<typeof pickOp>[1];

/** What a pick said: the setting made, or why not. */
interface MadeNote {
  readonly text: string;
  readonly tone: "kept" | "refused";
}

/** The note under a row, in the binding notes' look. */
function RowNote({ note }: { note: MadeNote }): React.JSX.Element {
  return (
    <p className="nx-binding-note" data-tone={note.tone} role="status">
      {note.tone === "kept" ? <Check aria-hidden="true" size={14} /> : null}
      <span>{note.text}</span>
    </p>
  );
}

/** Said where the editor refused the binding's edit. */
const EDIT_REFUSED = "The page refused this edit, so nothing changed.";

/**
 * What the section says the change reaches, once, above its rows. Only what
 * is known: a component whose pages are not counted yet (a new one) claims
 * no other pages. The count is the library's, of SAVED pages, so it may not
 * include this page while it is unsaved: only a count of none says "only on
 * this page"; one saved page may be another page, so it is said as a count.
 */
export function reachLine(usedOn: number | undefined): string {
  const where =
    usedOn === undefined
      ? "Not counted yet"
      : usedOn === 0
        ? "Only on this page"
        : `Used on ${usedOn} ${usedOn === 1 ? "page" : "pages"}`;
  return `${where}. A new setting keeps showing what each one shows now, until a page connects it to a field or sets it.`;
}

/**
 * The section, or nothing where the host adds no settings or the component
 * has nothing left to offer.
 */
export function MakeSettingSection(
  props: MakeSettingPlacement
): React.JSX.Element | null {
  const headingId = React.useId();
  const candidates = React.useMemo(
    () =>
      props.definition === undefined || !props.definitionFound || props.locked
        ? []
        : settingCandidates(props.definition),
    [props.definition, props.definitionFound, props.locked]
  );
  // Said by the section, not the row: a setting made leaves the list, as
  // it is a setting now, and its row with it.
  const [note, setNote] = React.useState<MadeNote | null>(null);
  if (props.services?.makeComponentSetting === undefined) return null;
  if (candidates.length === 0 && note === null) return null;
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className="nx-inspector__heading">
        {PROPERTY_WORDS.makeProperty}
      </h3>
      <p className="nx-inspector__note">{reachLine(props.usedOn)}</p>
      <div className="nx-inspector__fields">
        {candidates.map(candidate => (
          <CandidateRow
            key={`${props.nodeId}:${candidate.nodeId}:${candidate.propPath}`}
            placement={props}
            candidate={candidate}
            onNote={setNote}
          />
        ))}
      </div>
      {note === null ? null : <RowNote note={note} />}
    </section>
  );
}

/** A property cleared: it shows nothing, rather than what it inherits. */
const CLEARED = { $unset: true } as const;

/**
 * What the placement stores of its own for a prop made a property with no
 * field: what the prop shows now, as the property takes it, or why it can't.
 *
 * - A prop the component leaves empty is stored as cleared, which shows
 *   nothing, as it does now.
 * - A Text or Heading holds its words as a formatted paragraph, and its
 *   property takes a string, so plain words are stored as their lines, which
 *   draw the same. Words with bold, a link or a colour are refused: as a
 *   string the placement would lose the format, and as they are the page's
 *   Save would refuse the value.
 * - Anything else is stored as it is where the property takes it.
 */
function ownValueOf(
  candidate: SettingCandidate,
  component: string
): { readonly value: unknown } | { readonly refusal: string } {
  const type = exposureTypeForProp(candidate.schema);
  let value = candidate.value;
  if (isOneParagraphProp(candidate.schema)) {
    const lines = oneParagraphLines(value);
    const shown = toOneParagraph(value);
    const same =
      !shown.dropped &&
      JSON.stringify(toOneParagraph(lines).value) ===
        JSON.stringify(shown.value);
    if (!same) {
      return {
        refusal: `${candidate.label} has bold, links or other formatting, which this page's own copy can't keep. Open ${component} to make it a property there.`,
      };
    }
    value = lines;
  }
  if (value === undefined || value === null || value === "") {
    return { value: CLEARED };
  }
  if (type === undefined || !exposedValueFits({ type }, value)) {
    return {
      refusal: `${candidate.label} holds something this page's own copy can't keep. Open ${component} to make it a property there.`,
    };
  }
  return { value };
}

/** What a press asks for: a field to connect, or a value of the page's own. */
type MadeFrom =
  | { readonly picked: Picked }
  | { readonly label: string; readonly value: unknown };

/** The new property's name: the picked field's, else the prop's own. */
function nameOfMade(from: MadeFrom): string {
  return "picked" in from ? from.picked.label : from.label;
}

/**
 * The page's half of a setting the host added, as one edit, and what to say
 * once it is applied; `op` is `null` where none can be made.
 *
 * - With a field picked: this placement's new setting bound to it.
 * - Made with no field: a property each page may set, bound to nothing. The
 *   placement stores what it shows now as its own value of it
 *   ({@link ownValueOf}): it keeps showing the same, the host keeps a setting
 *   only while a placement binds it or stores a value of it, and one undo
 *   takes the value and the setting back together.
 */
function madeEdit(
  document: BlockDocument,
  placement: MakeSettingPlacement,
  settingId: string,
  from: MadeFrom
): { op: BuilderOp | null; said: string } {
  const component = placement.label;
  const made = `“${nameOfMade(from)}” is a property of ${component} now`;
  const saved = `The change to ${component} is saved with the page.`;
  if (!("picked" in from)) {
    const node = findNode(document.nodes, placement.nodeId);
    return {
      op:
        node === undefined ? null : setOverrideOp(node, settingId, from.value),
      said: `${made}, and this page keeps its own copy of what it shows here. ${saved}`,
    };
  }
  const { op } = pickOp(
    {
      document,
      nodeId: placement.nodeId,
      prop: settingBindingKey(settingId),
      clearsOnBind: undefined,
      entryLink: undefined,
    },
    from.picked,
    undefined
  );
  return { op, said: `${made}, connected to that field here. ${saved}` };
}

/** One prop the placement may make a setting, with its picker. */
function CandidateRow({
  placement,
  candidate,
  onNote,
}: {
  placement: MakeSettingPlacement;
  candidate: SettingCandidate;
  /** Say what a pick came to, under the section. */
  onNote: (note: MadeNote) => void;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const setNote = onNote;
  const [pending, setPending] = React.useState(false);
  // The document as the editor holds it when the host answers: the bind is
  // planned against that, so an edit made meanwhile stays.
  const latest = React.useRef(placement.document);
  latest.current = placement.document;
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Add the setting, and make the page's edit of it, once the host answers. */
  const make = async (from: MadeFrom): Promise<void> => {
    const ask = placement.services?.makeComponentSetting;
    if (ask === undefined) return;
    setPending(true);
    let answer: Awaited<ReturnType<typeof ask>>;
    try {
      answer = await ask({
        componentId: placement.componentId,
        nodeId: candidate.nodeId,
        propPath: candidate.propPath,
        label: nameOfMade(from),
      });
    } catch {
      answer = { refusal: "The setting could not be added. Try again." };
    }
    // A row gone meanwhile holds a document the editor no longer does, and a
    // bind planned against it would undo what the author did since: the
    // answer is dropped, and the host's plan, bound by nothing, with it.
    if (!mounted.current) return;
    setPending(false);
    if ("refusal" in answer) {
      setNote({ text: answer.refusal, tone: "refused" });
      return;
    }
    const made = madeEdit(latest.current, placement, answer.settingId, from);
    if (made.op === null || !placement.onApply(made.op)) {
      setNote({ text: EDIT_REFUSED, tone: "refused" });
      return;
    }
    setNote({ text: made.said, tone: "kept" });
  };

  const name = candidate.label;
  // Judged before the host plans anything, so a refusal leaves no setting.
  const letEachPage = (): void => {
    const own = ownValueOf(candidate, placement.label);
    if ("refusal" in own) {
      setNote({ text: own.refusal, tone: "refused" });
      return;
    }
    void make({ label: name, value: own.value });
  };
  return (
    <div className="nx-make-setting">
      <span className="nx-inspector__label nx-make-setting__name">{name}</span>
      <button
        type="button"
        className="nx-make-setting__expose"
        aria-label={letEachPageChange(name)}
        title={letEachPageChange(name)}
        disabled={pending}
        onClick={letEachPage}
      >
        <Component aria-hidden="true" size={14} />
      </button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="nx-binding-row__bind"
            aria-label={connectToAField(name)}
            title={connectToAField(name)}
            disabled={pending}
            data-open={open ? "" : undefined}
          >
            <Database aria-hidden="true" size={14} />
          </button>
        </PopoverTrigger>
        <BlockPopoverContent align="end" className="nx-binding-popover">
          <BindingPicker
            prop={{
              name: `${candidate.nodeId}.${candidate.propPath}`,
              schema: { ...candidate.schema, label: name },
              value: candidate.value,
              supported: true,
              options: [],
              offered: true,
              readOnly: false,
            }}
            blockLabel={placement.label}
            document={placement.document}
            nodeId={placement.nodeId}
            services={placement.services}
            current={undefined}
            entryLink={undefined}
            onPick={picked => {
              setOpen(false);
              void make({ picked });
            }}
          />
        </BlockPopoverContent>
      </Popover>
    </div>
  );
}
