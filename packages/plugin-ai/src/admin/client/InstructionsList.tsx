"use client";

/**
 * The instructions for collections, Singles and their fields: one row each,
 * with Edit, and Add instruction. Both open one form, the instruction's
 * target and its text with the character counter; the edit form also holds
 * the instruction's history and Remove instruction. The form changes the
 * draft only: Save changes sends it.
 *
 * @module admin/client/InstructionsList
 */
import { Button, Card, Label } from "@nextlyhq/plugin-sdk/admin";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type RefObject,
} from "react";

import { textProblem } from "../../instructions/rules";
import type { ContentTypeView, InstructionTargetView } from "../contract";

import { CountedText, PlusIcon, SELECT_CLASS } from "./instruction-parts";
import {
  instructionTargets,
  sameTarget,
  targetKey,
  targetName,
  type DraftInstruction,
  type TypesState,
} from "./instructions-model";
import { Refusal } from "./parts";
import { VersionHistory } from "./VersionHistory";

/** The form open in the list: adding one, or editing the one at `target`. */
export type InstructionForm =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly target: InstructionTargetView };

/** The targets the form offers: each without an instruction when adding; the one edited when editing. */
function offeredTargets(
  editing: InstructionTargetView | null,
  instructions: readonly DraftInstruction[],
  types: readonly ContentTypeView[]
): InstructionTargetView[] {
  if (editing !== null) return [editing];
  return instructionTargets(types).filter(
    target => !instructions.some(each => sameTarget(each, target))
  );
}

/** What the picker says when it offers no target, by how the content read stands. */
const NO_TARGET: Record<TypesState, string> = {
  ready: "No collection or field left",
  reading: "Reading the site’s collections and fields…",
  failed: "The site’s collections and fields couldn’t be read",
};

/** Why Add instruction can't add one with no target offered, by how the content read stands. */
const NO_TARGET_PROBLEM: Record<TypesState, string> = {
  ready: "Every collection and field has an instruction already.",
  reading: "The site’s collections and fields are still being read.",
  failed:
    "The site’s collections and fields couldn’t be read. Try again above.",
};

/** What the target picker shows: the targets offered, fixed while editing. */
function TargetPicker({
  id,
  pickerRef,
  offered,
  target,
  fixed,
  types,
  typesState,
  onChoose,
}: {
  id: string;
  pickerRef: RefObject<HTMLSelectElement | null>;
  offered: readonly InstructionTargetView[];
  target: InstructionTargetView | null;
  fixed: boolean;
  types: readonly ContentTypeView[];
  typesState: TypesState;
  onChoose: (key: string) => void;
}): JSX.Element {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>For</Label>
      <select
        id={id}
        ref={pickerRef}
        value={target === null ? "" : targetKey(target)}
        disabled={fixed || offered.length === 0}
        onChange={event => onChoose(event.target.value)}
        className={SELECT_CLASS}
      >
        {offered.length === 0 ? (
          <option value="">{NO_TARGET[typesState]}</option>
        ) : (
          offered.map(each => (
            <option key={targetKey(each)} value={targetKey(each)}>
              {targetName(types, each)}
            </option>
          ))
        )}
      </select>
    </div>
  );
}

/** Cancel, and the button that puts the text in the draft. */
function KeepButtons({
  editing,
  onCancel,
  onDone,
}: {
  editing: boolean;
  onCancel: () => void;
  onDone: () => void;
}): JSX.Element {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" onClick={onCancel}>
        Cancel
      </Button>
      <Button type="button" size="sm" onClick={onDone}>
        {editing ? "Update instruction" : "Add instruction"}
      </Button>
    </div>
  );
}

/** Why the form can't put its instruction in the draft, or null when it can. */
function formProblem(
  target: InstructionTargetView | null,
  taken: boolean,
  text: string,
  types: readonly ContentTypeView[],
  typesState: TypesState
): string | null {
  if (target === null) return NO_TARGET_PROBLEM[typesState];
  if (taken) {
    return `An instruction for ${targetName(types, target)} was added meanwhile. Choose another, or cancel and edit that one.`;
  }
  return textProblem("instruction", text);
}

/**
 * The form's state: the target chosen, the text as typed and what is wrong
 * with it, checked by the server's own rule before the draft takes it. The
 * form opens on its first control: the target when adding, the text when
 * editing.
 */
function useInstructionForm(
  editing: InstructionTargetView | null,
  instructions: readonly DraftInstruction[],
  types: readonly ContentTypeView[],
  typesState: TypesState,
  onDone: (instruction: DraftInstruction) => void
) {
  const picker = useRef<HTMLSelectElement>(null);
  const textBox = useRef<HTMLTextAreaElement>(null);
  const offered = offeredTargets(editing, instructions, types);
  // The target shown is held once shown. A fresh read that takes it (someone
  // else added an instruction for it meanwhile) never moves the form to
  // another target, which would attach the text typed to it; Add instruction
  // says so instead, and the target stays listed so the picker still shows it.
  const [chosen, setChosen] = useState<InstructionTargetView | null>(
    () => editing ?? offered[0] ?? null
  );
  const first = offered[0];
  useEffect(() => {
    // Nothing was offered when the form opened (the site still being read):
    // the first target offered once there is one.
    if (chosen === null && first !== undefined) setChosen(first);
  }, [chosen, first]);
  const shown = chosen ?? first ?? null;
  const taken =
    shown !== null &&
    editing === null &&
    !offered.some(each => sameTarget(each, shown));
  // The text the form opened with, kept to tell whether anything was typed.
  const [opened] = useState(
    () =>
      instructions.find(each => editing !== null && sameTarget(each, editing))
        ?.text ?? ""
  );
  const [text, setText] = useState(opened);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    (editing === null ? picker.current : textBox.current)?.focus();
  }, [editing]);
  const type = (value: string) => {
    setText(value);
    setProblem(null);
  };
  const choose = (key: string) => {
    const next = offered.find(each => targetKey(each) === key);
    if (next === undefined) return;
    setChosen(next);
    setProblem(null);
  };
  const done = () => {
    const why = formProblem(shown, taken, text, types, typesState);
    if (why !== null || shown === null) {
      setProblem(why);
      textBox.current?.focus();
      return;
    }
    onDone({ ...shown, text });
  };
  return {
    picker,
    textBox,
    offered: taken && shown !== null ? [shown, ...offered] : offered,
    target: shown,
    setChosen: choose,
    text,
    typed: text !== opened,
    type,
    problem,
    done,
  };
}

/** Tells the page whether the form holds typed text, and that it holds none once it closes. */
function useTypedReport(
  typed: boolean,
  onTyped: (typed: boolean) => void
): void {
  useEffect(() => onTyped(typed), [typed, onTyped]);
  useEffect(() => () => onTyped(false), [onTyped]);
}

/** An instruction's history in its edit form: only for one already saved. */
function SavedHistory({
  target,
  types,
  text,
  revision,
  onRestore,
}: {
  target: InstructionTargetView | undefined;
  types: readonly ContentTypeView[];
  text: string;
  revision: number;
  onRestore: (text: string) => void;
}): JSX.Element | null {
  if (target === undefined) return null;
  return (
    <VersionHistory
      part={{
        part: "instruction",
        collection: target.collection,
        field: target.field,
      }}
      partName={`The instruction for ${targetName(types, target)}`}
      current={text}
      revision={revision}
      onRestore={onRestore}
    />
  );
}

/** The edit form's buttons: Remove instruction, then Cancel and Update instruction. */
function EditButtons({
  onRemove,
  onCancel,
  onDone,
}: {
  onRemove: () => void;
  onCancel: () => void;
  onDone: () => void;
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button type="button" variant="outline" size="sm" onClick={onRemove}>
        Remove instruction
      </Button>
      <KeepButtons editing onCancel={onCancel} onDone={onDone} />
    </div>
  );
}

/**
 * What the open form says of itself: that the instruction it edits was
 * removed meanwhile (`gone`), and that another form was asked for while this
 * one holds typed text (`held`).
 */
function FormNotes({
  gone,
  held,
}: {
  gone: boolean;
  held: boolean;
}): JSX.Element {
  return (
    <>
      {gone ? (
        <p className="text-sm text-warning-text">
          This instruction was removed while you were editing it. Update
          instruction adds it back.
        </p>
      ) : null}
      {held ? (
        <p role="status" className="text-sm text-muted-foreground">
          Finish this instruction first, or cancel it.
        </p>
      ) : null}
    </>
  );
}

/** The form's state, as {@link useInstructionForm} keeps it. */
type FormState = ReturnType<typeof useInstructionForm>;

/** The instruction's text box with its counter and what sits beside it, and why it was refused. */
function InstructionText({
  state,
  beside,
}: {
  state: FormState;
  beside: ReactNode;
}): JSX.Element {
  const textId = useId();
  const refusalId = useId();
  const refused = state.problem !== null;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={textId}>Instruction</Label>
      <CountedText
        id={textId}
        name="The instruction"
        value={state.text}
        rows={4}
        placeholder="For example: Keep it under two sentences."
        textRef={state.textBox}
        {...(refused ? { refusalId } : {})}
        onChange={state.type}
        beside={beside}
      />
      {refused ? <Refusal id={refusalId}>{state.problem}</Refusal> : null}
    </div>
  );
}

/** The add or edit form's body. */
function InstructionFormBody({
  form,
  instructions,
  saved,
  types,
  revision,
  onDone,
  onRemove,
  onCancel,
  onTyped,
  held,
  gone,
  boxRef,
  typesState,
}: {
  form: InstructionForm;
  instructions: readonly DraftInstruction[];
  /** The instructions as last read, whose targets have a history. */
  saved: readonly InstructionTargetView[];
  types: readonly ContentTypeView[];
  typesState: TypesState;
  /** Whether the instruction edited was removed meanwhile, by a fresh read. */
  gone: boolean;
  revision: number;
  onDone: (instruction: DraftInstruction) => void;
  onRemove: (target: InstructionTargetView) => void;
  onCancel: () => void;
  /** Whether text not yet put in the draft is typed in the form; false once it closes. */
  onTyped: (typed: boolean) => void;
  /** Whether another form was asked for while this one holds typed text. */
  held: boolean;
  boxRef: RefObject<HTMLDivElement | null>;
}): JSX.Element {
  const forId = useId();
  const editing = form.kind === "edit" ? form.target : null;
  const state = useInstructionForm(
    editing,
    instructions,
    types,
    typesState,
    onDone
  );
  useTypedReport(state.typed, onTyped);
  const restore = (restored: string) => {
    state.type(restored);
    state.textBox.current?.focus();
  };
  return (
    <div
      ref={boxRef}
      className="grid gap-3 border-t border-border bg-muted/40 px-4 py-4 sm:px-5"
    >
      <FormNotes gone={gone} held={held} />
      <TargetPicker
        id={forId}
        pickerRef={state.picker}
        offered={state.offered}
        target={state.target}
        fixed={editing !== null}
        types={types}
        typesState={typesState}
        onChoose={state.setChosen}
      />
      {editing === null ? (
        // Adding: the counter, then Cancel and Add instruction, on one line.
        <InstructionText
          state={state}
          beside={
            <KeepButtons
              editing={false}
              onCancel={onCancel}
              onDone={state.done}
            />
          }
        />
      ) : (
        // Editing: the counter and the instruction's history, then
        // Remove instruction, Cancel and Update instruction.
        <>
          <InstructionText
            state={state}
            beside={
              <SavedHistory
                target={saved.find(each => sameTarget(each, editing))}
                types={types}
                text={state.text}
                revision={revision}
                onRestore={restore}
              />
            }
          />
          <EditButtons
            onRemove={() => onRemove(editing)}
            onCancel={onCancel}
            onDone={state.done}
          />
        </>
      )}
    </div>
  );
}

/** One instruction's row: what it is for, its text, and Edit. */
function InstructionRow({
  name,
  text,
  editId,
  onEdit,
}: {
  name: string;
  text: string;
  editId: string;
  onEdit: () => void;
}): JSX.Element {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 px-4 py-3.5 sm:px-5">
      <div className="grid min-w-0 gap-0.5">
        <p className="text-sm font-medium text-foreground">{name}</p>
        <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
          {text}
        </p>
      </div>
      <Button
        id={editId}
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Edit the instruction for ${name}`}
        onClick={onEdit}
      >
        Edit
      </Button>
    </li>
  );
}

/** Below the list: that there are none yet, when there are none, and Add instruction. */
function ListFooter({
  empty,
  addId,
  onAdd,
}: {
  empty: boolean;
  addId: string;
  onAdd: () => void;
}): JSX.Element {
  return (
    <div
      className={
        empty ? "px-4 py-3 sm:px-5" : "border-t border-border px-4 py-3 sm:px-5"
      }
    >
      {empty ? (
        <p className="mb-3 text-sm text-muted-foreground">
          No instructions yet.
        </p>
      ) : null}
      <Button
        id={addId}
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        onClick={onAdd}
      >
        <PlusIcon />
        Add instruction
      </Button>
    </div>
  );
}

/**
 * Whether the open form holds typed text, told to the page as well. While it
 * does, Edit and Add instruction don't open another form over it, which would
 * lose the text: the open form says so and takes focus instead.
 */
function useHeldForm(
  form: InstructionForm | null,
  onForm: (form: InstructionForm | null) => void,
  onFormTyped: (typed: boolean) => void
) {
  const [typedHere, setTypedHere] = useState(false);
  const [held, setHeld] = useState(false);
  const formBox = useRef<HTMLDivElement>(null);
  const reportTyped = useCallback(
    (typed: boolean) => {
      setTypedHere(typed);
      onFormTyped(typed);
    },
    [onFormTyped]
  );
  const open = (next: InstructionForm) => {
    if (form !== null && typedHere) {
      setHeld(true);
      formBox.current?.querySelector("textarea")?.focus();
      return;
    }
    setHeld(false);
    onForm(next);
  };
  return { held, formBox, reportTyped, open, release: () => setHeld(false) };
}

/**
 * The list with its open form, if any. Each row names its target and shows
 * its text; Edit opens the form in the row's place. The ids of Add
 * instruction and each Edit are kept so a closed form hands focus back.
 */
export function InstructionsList({
  instructions,
  saved,
  types,
  form,
  revision,
  onForm,
  onDone,
  onRemove,
  onFormTyped,
  focusHeading,
  typesState,
}: {
  instructions: readonly DraftInstruction[];
  saved: readonly InstructionTargetView[];
  types: readonly ContentTypeView[];
  typesState: TypesState;
  form: InstructionForm | null;
  revision: number;
  onForm: (form: InstructionForm | null) => void;
  onDone: (instruction: DraftInstruction) => void;
  onRemove: (target: InstructionTargetView) => void;
  /** Whether the open form holds text not yet put in the draft. */
  onFormTyped: (typed: boolean) => void;
  focusHeading: () => void;
}): JSX.Element {
  const base = useId();
  const addId = `${base}-add`;
  const editId = (index: number) => `${base}-edit-${String(index)}`;
  const holding = useHeldForm(form, onForm, onFormTyped);
  /** After a form closes, focus goes back to the button that opened it, once drawn again. */
  const returnFocus = (closed: InstructionForm) => {
    const index =
      closed.kind === "add"
        ? -1
        : instructions.findIndex(each => sameTarget(each, closed.target));
    const id = index < 0 ? addId : editId(index);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  const body = (current: InstructionForm, gone = false) => (
    <InstructionFormBody
      key={current.kind === "add" ? "add" : targetKey(current.target)}
      form={current}
      instructions={instructions}
      saved={saved}
      types={types}
      typesState={typesState}
      gone={gone}
      revision={revision}
      onTyped={holding.reportTyped}
      held={holding.held}
      boxRef={holding.formBox}
      onDone={instruction => {
        holding.release();
        onDone(instruction);
        focusHeading();
      }}
      onRemove={target => {
        holding.release();
        onRemove(target);
        focusHeading();
      }}
      onCancel={() => {
        holding.release();
        onForm(null);
        returnFocus(current);
      }}
    />
  );
  const rows = instructions.map((each, index) =>
    form?.kind === "edit" && sameTarget(form.target, each) ? (
      <li key={targetKey(each)}>{body(form)}</li>
    ) : (
      <InstructionRow
        key={targetKey(each)}
        name={targetName(types, each)}
        text={each.text}
        editId={editId(index)}
        onEdit={() => holding.open({ kind: "edit", target: each })}
      />
    )
  );
  // An instruction removed by a fresh read while its edit form is open keeps
  // the form, under the same key so what was typed stays, saying so.
  if (
    form?.kind === "edit" &&
    !instructions.some(each => sameTarget(each, form.target))
  ) {
    rows.push(<li key={targetKey(form.target)}>{body(form, true)}</li>);
  }
  return (
    <Card className="overflow-hidden">
      {rows.length === 0 ? null : (
        <ul className="m-0 list-none divide-y divide-border p-0">{rows}</ul>
      )}
      {form?.kind === "add" ? (
        body(form)
      ) : (
        <ListFooter
          empty={instructions.length === 0}
          addId={addId}
          onAdd={() => holding.open({ kind: "add" })}
        />
      )}
    </Card>
  );
}
