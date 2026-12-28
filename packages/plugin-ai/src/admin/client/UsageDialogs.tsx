"use client";

/**
 * The Usage page's two small forms: a monthly budget (the site's, each
 * person's, or one task's) and the owner's own price for a model. Each is
 * saved through the route that owns it, which replaces all of its kind, so
 * the page sends the whole set with the one change.
 *
 * @module admin/client/UsageDialogs
 */
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@nextlyhq/plugin-sdk/admin";
import { useId, useState, type JSX, type ReactNode } from "react";

import { Refusal } from "./parts";
import { useSave, type SaveAnswer } from "./use-save";

/** Which budget a dialog sets. */
export type BudgetKind = "site" | "person" | "task";

const BUDGET_TITLES: Readonly<Record<BudgetKind, string>> = {
  site: "Monthly site budget",
  person: "Budget for each person",
  task: "Budget for one task",
};

/** A task a budget can be set for: its owner and name, and how it reads. */
export interface BudgetTask {
  readonly owner: string;
  readonly name: string;
  readonly label: string;
}

/** A dollar amount as typed: 0 or more, at most six decimal places. */
const AMOUNT = /^\d+(?:\.\d{1,6})?$/;

/** Whether `typed` is a dollar amount. */
function isAmount(typed: string): boolean {
  return AMOUNT.test(typed.trim());
}

/** A form's buttons: removing what is set, where something is, then Cancel and Save. */
function FormActions({
  removeLabel,
  onRemove,
  onCancel,
  onSave,
  blocked,
  saving,
}: {
  /** The remove button's words, or null where nothing is set. */
  removeLabel: string | null;
  onRemove: () => void;
  onCancel: () => void;
  onSave: () => void;
  blocked: boolean;
  saving: boolean;
}): JSX.Element {
  return (
    <DialogFooter className="sm:justify-between">
      {removeLabel === null ? (
        <span />
      ) : (
        <Button type="button" variant="outline" onClick={onRemove}>
          {removeLabel}
        </Button>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          aria-disabled={blocked || saving || undefined}
          onClick={onSave}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </DialogFooter>
  );
}

/** A dialog's frame: its title, its lead and its body. */
function SmallDialog({
  title,
  lead,
  onClose,
  children,
}: {
  title: string;
  lead: string;
  onClose: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <Dialog open onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{lead}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** A task's key in the task list. */
function taskValue(task: Pick<BudgetTask, "owner" | "name">): string {
  return JSON.stringify([task.owner, task.name]);
}

/** The task a budget is for, chosen from those offered; fixed when one is named. */
function TaskChoice({
  tasks,
  chosen,
  fixed,
  onChoose,
}: {
  tasks: readonly BudgetTask[];
  chosen: BudgetTask | null;
  fixed: boolean;
  onChoose: (task: BudgetTask | null) => void;
}): JSX.Element {
  const field = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={field}>Task</Label>
      <select
        id={field}
        value={chosen === null ? "" : taskValue(chosen)}
        disabled={fixed}
        onChange={event =>
          onChoose(
            tasks.find(each => taskValue(each) === event.target.value) ?? null
          )
        }
        className="h-[var(--nx-control-height)] rounded-md border border-input bg-background px-3 text-sm text-foreground"
      >
        {tasks.map(each => (
          <option key={taskValue(each)} value={taskValue(each)}>
            {each.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** What is wrong with an amount, said beside it, or nothing. */
function AmountProblem({
  id,
  refused,
  invalid,
}: {
  id: string;
  refused: string | null;
  invalid: boolean;
}): JSX.Element | null {
  if (refused !== null) return <Refusal id={id}>{refused}</Refusal>;
  if (!invalid) return null;
  return (
    <p id={id} className="text-sm text-danger-text">
      Enter an amount in dollars, such as 20 or 12.50.
    </p>
  );
}

/** The amount in dollars, with what is wrong with it beside it. */
function AmountField({
  amount,
  refused,
  onChange,
}: {
  amount: string;
  refused: string | null;
  onChange: (amount: string) => void;
}): JSX.Element {
  const field = useId();
  const error = useId();
  const invalid = !isAmount(amount);
  const problem = refused !== null || invalid;
  return (
    <div className="grid gap-2">
      <Label htmlFor={field}>Amount in US dollars</Label>
      <Input
        id={field}
        inputMode="decimal"
        value={amount}
        onChange={event => onChange(event.target.value)}
        aria-invalid={problem || undefined}
        aria-describedby={problem ? error : undefined}
      />
      <AmountProblem id={error} refused={refused} invalid={invalid} />
    </div>
  );
}

export interface BudgetDialogProps {
  kind: BudgetKind;
  /** The amount set now, in dollars, or null for none. */
  current: string | null;
  /** For a task's budget: the tasks to choose from, and the one chosen. */
  tasks: readonly BudgetTask[];
  task: BudgetTask | null;
  /** Save `amount` dollars (null removes the budget): null when saved, else why not. */
  onSave: (amount: string | null, task: BudgetTask | null) => SaveAnswer;
  onClose: () => void;
}

/** What a new budget's amount starts at: the site's 20, the others 5. */
function startingAmount(kind: BudgetKind, current: string | null): string {
  if (current !== null) return current;
  return kind === "site" ? "20" : "5";
}

export function BudgetDialog({
  kind,
  current,
  tasks,
  task,
  onSave,
  onClose,
}: BudgetDialogProps): JSX.Element {
  const [amount, setAmount] = useState(startingAmount(kind, current));
  const [chosen, setChosen] = useState<BudgetTask | null>(
    task ?? tasks[0] ?? null
  );
  const save = useSave(onClose);
  const forTask = kind === "task" ? chosen : null;
  const blocked = !isAmount(amount) || (kind === "task" && chosen === null);
  return (
    <SmallDialog
      title={BUDGET_TITLES[kind]}
      lead="Counted in estimated US dollars from the 1st of each month. A notice at 80% and 100%; at 100%, AI runs stop until the 1st."
      onClose={onClose}
    >
      <div className="grid gap-4">
        {kind === "task" ? (
          <TaskChoice
            tasks={tasks}
            chosen={chosen}
            fixed={task !== null}
            onChoose={setChosen}
          />
        ) : null}
        <AmountField
          amount={amount}
          refused={save.refused}
          onChange={typed => {
            save.clear();
            setAmount(typed);
          }}
        />
      </div>
      <FormActions
        removeLabel={current === null ? null : "Remove budget"}
        onRemove={() => void save.run(() => onSave(null, forTask))}
        onCancel={onClose}
        onSave={() => {
          if (!blocked) void save.run(() => onSave(amount.trim(), forTask));
        }}
        blocked={blocked}
        saving={save.saving}
      />
    </SmallDialog>
  );
}

/** A price as the price form takes it: dollars per million tokens, in and out. */
export interface TypedPrice {
  readonly inUsd: string;
  readonly outUsd: string;
}

export interface PriceDialogProps {
  /** The provider's name, and the model. */
  providerName: string;
  model: string;
  /** The owner's price now, or null. */
  current: TypedPrice | null;
  /** Save a price (null removes it): null when saved, else why not. */
  onSave: (price: TypedPrice | null) => SaveAnswer;
  onClose: () => void;
}

/** One of a price's two amounts. */
function PriceField({
  label,
  value,
  describedBy,
  onChange,
}: {
  label: string;
  value: string;
  describedBy: string;
  onChange: (value: string) => void;
}): JSX.Element {
  const field = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={field}>{label}</Label>
      <Input
        id={field}
        inputMode="decimal"
        value={value}
        aria-describedby={describedBy}
        onChange={event => onChange(event.target.value)}
      />
    </div>
  );
}

export function PriceDialog({
  providerName,
  model,
  current,
  onSave,
  onClose,
}: PriceDialogProps): JSX.Element {
  const [inUsd, setIn] = useState(current?.inUsd ?? "");
  const [outUsd, setOut] = useState(current?.outUsd ?? "");
  const save = useSave(onClose);
  const help = useId();
  const blocked = !isAmount(inUsd) || !isAmount(outUsd);
  return (
    <SmallDialog
      title={`Your price for ${model}`}
      lead={`${providerName}, in US dollars per million tokens. It is used in place of Nextly’s list; 0 suits a model run on your own machine.`}
      onClose={onClose}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <PriceField
          label="In (sent)"
          value={inUsd}
          describedBy={help}
          onChange={setIn}
        />
        <PriceField
          label="Out (answered)"
          value={outUsd}
          describedBy={help}
          onChange={setOut}
        />
      </div>
      <p id={help} className="text-sm text-muted-foreground">
        Dollars per million tokens, such as 0.25.
      </p>
      {save.refused === null ? null : <Refusal>{save.refused}</Refusal>}
      <FormActions
        removeLabel={current === null ? null : "Remove price"}
        onRemove={() => void save.run(() => onSave(null))}
        onCancel={onClose}
        onSave={() => {
          if (blocked) return;
          void save.run(() =>
            onSave({ inUsd: inUsd.trim(), outUsd: outUsd.trim() })
          );
        }}
        blocked={blocked}
        saving={save.saving}
      />
    </SmallDialog>
  );
}
