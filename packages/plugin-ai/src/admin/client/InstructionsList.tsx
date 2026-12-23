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
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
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

/** What the target picker shows: the targets offered, fixed while editing. */
function TargetPicker({
  id,
  pickerRef,
  offered,
  target,
  fixed,
  types,
  onChoose,
}: {
  id: string;
  pickerRef: RefObject<HTMLSelectElement | null>;
  offered: readonly InstructionTargetView[];
  target: InstructionTargetView | null;
  fixed: boolean;
  types: readonly ContentTypeView[];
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
          <option value="">No collection or field left</option>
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
  onDone: (instruction: DraftInstruction) => void
) {
  const picker = useRef<HTMLSelectElement>(null);
  const textBox = useRef<HTMLTextAreaElement>(null);
  const offered = offeredTargets(editing, instructions, types);
  const [chosen, setChosen] = useState<string | null>(null);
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
  const target =
    offered.find(each => targetKey(each) === chosen) ?? offered[0] ?? null;
  const type = (value: string) => {
    setText(value);
    setProblem(null);
  };
  const done = () => {
    const why =
      target === null
        ? "Every collection and field has an instruction already."
        : textProblem("instruction", text);
    if (why !== null || target === null) {
      setProblem(why);
      textBox.current?.focus();
      return;
    }
    onDone({ ...target, text });
  };
  return {
    picker,
    textBox,
    offered,
    target,
    setChosen,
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
}: {
  form: InstructionForm;
  instructions: readonly DraftInstruction[];
  /** The instructions as last read, whose targets have a history. */
  saved: readonly InstructionTargetView[];
  types: readonly ContentTypeView[];
  revision: number;
  onDone: (instruction: DraftInstruction) => void;
  onRemove: (target: InstructionTargetView) => void;
  onCancel: () => void;
  /** Whether text not yet put in the draft is typed in the form; false once it closes. */
  onTyped: (typed: boolean) => void;
}): JSX.Element {
  const forId = useId();
  const textId = useId();
  const refusalId = useId();
  const editing = form.kind === "edit" ? form.target : null;
  const state = useInstructionForm(editing, instructions, types, onDone);
  useTypedReport(state.typed, onTyped);
  // Adding: the counter, then Cancel and Add instruction, on one line.
  // Editing: the counter and the instruction's history.
  const beside =
    editing === null ? (
      <KeepButtons editing={false} onCancel={onCancel} onDone={state.done} />
    ) : (
      <SavedHistory
        target={saved.find(each => sameTarget(each, editing))}
        types={types}
        text={state.text}
        revision={revision}
        onRestore={restored => {
          state.type(restored);
          state.textBox.current?.focus();
        }}
      />
    );
  return (
    <div className="grid gap-3 border-t border-border bg-muted/40 px-4 py-4 sm:px-5">
      <TargetPicker
        id={forId}
        pickerRef={state.picker}
        offered={state.offered}
        target={state.target}
        fixed={editing !== null}
        types={types}
        onChoose={state.setChosen}
      />
      <div className="grid gap-1.5">
        <Label htmlFor={textId}>Instruction</Label>
        <CountedText
          id={textId}
          name="The instruction"
          value={state.text}
          rows={4}
          placeholder="For example: Keep it under two sentences."
          textRef={state.textBox}
          {...(state.problem === null ? {} : { refusalId })}
          onChange={state.type}
          beside={beside}
        />
        {state.problem === null ? null : (
          <Refusal id={refusalId}>{state.problem}</Refusal>
        )}
      </div>
      {editing === null ? null : (
        <EditButtons
          onRemove={() => onRemove(editing)}
          onCancel={onCancel}
          onDone={state.done}
        />
      )}
    </div>
  );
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
}: {
  instructions: readonly DraftInstruction[];
  saved: readonly InstructionTargetView[];
  types: readonly ContentTypeView[];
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
  const focusById = (id: string) => {
    // After the form closes and the button is drawn again.
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  const body = (current: InstructionForm) => (
    <InstructionFormBody
      key={current.kind === "add" ? "add" : targetKey(current.target)}
      form={current}
      instructions={instructions}
      saved={saved}
      types={types}
      revision={revision}
      onTyped={onFormTyped}
      onDone={instruction => {
        onDone(instruction);
        focusHeading();
      }}
      onRemove={target => {
        onRemove(target);
        focusHeading();
      }}
      onCancel={() => {
        onForm(null);
        if (current.kind === "add") {
          focusById(addId);
          return;
        }
        const index = instructions.findIndex(each =>
          sameTarget(each, current.target)
        );
        focusById(index < 0 ? addId : editId(index));
      }}
    />
  );
  return (
    <Card className="overflow-hidden">
      {instructions.length === 0 ? null : (
        <ul className="m-0 list-none divide-y divide-border p-0">
          {instructions.map((each, index) =>
            form?.kind === "edit" && sameTarget(form.target, each) ? (
              <li key={targetKey(each)}>{body(form)}</li>
            ) : (
              <li
                key={targetKey(each)}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 px-4 py-3.5 sm:px-5"
              >
                <div className="grid min-w-0 gap-0.5">
                  <p className="text-sm font-medium text-foreground">
                    {targetName(types, each)}
                  </p>
                  <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
                    {each.text}
                  </p>
                </div>
                <Button
                  id={editId(index)}
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Edit the instruction for ${targetName(types, each)}`}
                  onClick={() => onForm({ kind: "edit", target: each })}
                >
                  Edit
                </Button>
              </li>
            )
          )}
        </ul>
      )}
      {form?.kind === "add" ? (
        body(form)
      ) : (
        <div
          className={
            instructions.length === 0
              ? "px-4 py-3 sm:px-5"
              : "border-t border-border px-4 py-3 sm:px-5"
          }
        >
          {instructions.length === 0 ? (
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
            onClick={() => onForm({ kind: "add" })}
          >
            <PlusIcon />
            Add instruction
          </Button>
        </div>
      )}
    </Card>
  );
}
