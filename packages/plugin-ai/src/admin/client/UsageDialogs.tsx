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
import { useId, useState, type JSX } from "react";

import { Refusal } from "./parts";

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

export interface BudgetDialogProps {
  open: boolean;
  kind: BudgetKind;
  /** The amount set now, in dollars, or null for none. */
  current: string | null;
  /** For a task's budget: the tasks to choose from, and the one chosen. */
  tasks: readonly BudgetTask[];
  task: BudgetTask | null;
  /** Save `amount` dollars (null removes the budget): null when saved, else why not. */
  onSave: (
    amount: string | null,
    task: BudgetTask | null
  ) => Promise<string | null>;
  onClose: () => void;
}

export function BudgetDialog({
  open,
  kind,
  current,
  tasks,
  task,
  onSave,
  onClose,
}: BudgetDialogProps): JSX.Element {
  const [amount, setAmount] = useState(
    current ?? (kind === "site" ? "20" : "5")
  );
  const [chosen, setChosen] = useState<BudgetTask | null>(
    task ?? tasks[0] ?? null
  );
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const amountField = useId();
  const taskField = useId();
  const error = useId();
  const invalid = !AMOUNT.test(amount.trim());
  const blocked = invalid || (kind === "task" && chosen === null);

  const save = async (value: string | null) => {
    if (saving || (value !== null && blocked)) return;
    setSaving(true);
    const why = await onSave(value, kind === "task" ? chosen : null);
    setSaving(false);
    if (why === null) onClose();
    else setRefused(why);
  };

  return (
    <Dialog open={open} onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{BUDGET_TITLES[kind]}</DialogTitle>
          <DialogDescription>
            Counted in estimated US dollars from the 1st of each month. A notice
            at 80% and 100%; at 100%, AI runs stop until the 1st.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {kind === "task" ? (
            <div className="grid gap-2">
              <Label htmlFor={taskField}>Task</Label>
              <select
                id={taskField}
                value={
                  chosen === null
                    ? ""
                    : JSON.stringify([chosen.owner, chosen.name])
                }
                disabled={task !== null}
                onChange={event => {
                  const [owner, name] = JSON.parse(event.target.value) as [
                    string,
                    string,
                  ];
                  setChosen(
                    tasks.find(
                      each => each.owner === owner && each.name === name
                    ) ?? null
                  );
                }}
                className="h-[var(--nx-control-height)] rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                {tasks.map(each => (
                  <option
                    key={`${each.owner} ${each.name}`}
                    value={JSON.stringify([each.owner, each.name])}
                  >
                    {each.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="grid gap-2">
            <Label htmlFor={amountField}>Amount in US dollars</Label>
            <Input
              id={amountField}
              inputMode="decimal"
              value={amount}
              onChange={event => {
                setRefused(null);
                setAmount(event.target.value);
              }}
              aria-invalid={invalid || refused !== null ? true : undefined}
              aria-describedby={invalid || refused !== null ? error : undefined}
            />
            {refused !== null ? (
              <Refusal id={error}>{refused}</Refusal>
            ) : invalid ? (
              <p id={error} className="text-sm text-danger-text">
                Enter an amount in dollars, such as 20 or 12.50.
              </p>
            ) : null}
          </div>
        </div>
        <DialogFooter className="sm:justify-between">
          {current === null ? (
            <span />
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={() => void save(null)}
            >
              Remove budget
            </Button>
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              aria-disabled={blocked || saving || undefined}
              onClick={() => void save(amount.trim())}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface PriceDialogProps {
  open: boolean;
  /** The model's provider and name. */
  provider: string;
  providerName: string;
  model: string;
  /** The owner's price now, in dollars per million tokens, or null. */
  current: { readonly inUsd: string; readonly outUsd: string } | null;
  /** Save a price (null removes it): null when saved, else why not. */
  onSave: (
    price: { readonly inUsd: string; readonly outUsd: string } | null
  ) => Promise<string | null>;
  onClose: () => void;
}

export function PriceDialog({
  open,
  providerName,
  model,
  current,
  onSave,
  onClose,
}: PriceDialogProps): JSX.Element {
  const [inUsd, setIn] = useState(current?.inUsd ?? "");
  const [outUsd, setOut] = useState(current?.outUsd ?? "");
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inField = useId();
  const outField = useId();
  const help = useId();
  const blocked = !AMOUNT.test(inUsd.trim()) || !AMOUNT.test(outUsd.trim());

  const save = async (
    price: { readonly inUsd: string; readonly outUsd: string } | null
  ) => {
    if (saving || (price !== null && blocked)) return;
    setSaving(true);
    const why = await onSave(price);
    setSaving(false);
    if (why === null) onClose();
    else setRefused(why);
  };

  return (
    <Dialog open={open} onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Your price for {model}</DialogTitle>
          <DialogDescription>
            {providerName}, in US dollars per million tokens. It is used in
            place of Nextly’s list; 0 suits a model run on your own machine.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor={inField}>In (sent)</Label>
            <Input
              id={inField}
              inputMode="decimal"
              value={inUsd}
              aria-describedby={help}
              onChange={event => setIn(event.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={outField}>Out (answered)</Label>
            <Input
              id={outField}
              inputMode="decimal"
              value={outUsd}
              aria-describedby={help}
              onChange={event => setOut(event.target.value)}
            />
          </div>
        </div>
        <p id={help} className="text-sm text-muted-foreground">
          Dollars per million tokens, such as 0.25.
        </p>
        {refused === null ? null : <Refusal>{refused}</Refusal>}
        <DialogFooter className="sm:justify-between">
          {current === null ? (
            <span />
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={() => void save(null)}
            >
              Remove price
            </Button>
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              aria-disabled={blocked || saving || undefined}
              onClick={() =>
                void save({ inUsd: inUsd.trim(), outUsd: outUsd.trim() })
              }
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
