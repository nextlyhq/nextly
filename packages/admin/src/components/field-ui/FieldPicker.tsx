"use client";

/**
 * The one field picker every surface opens to add a field.
 *
 * It opens on its search box, shows a short most-used group then categories,
 * and finds a type by its name, description, category or any of its synonyms
 * (developer and older Nextly names included). Arrow keys move, Enter picks,
 * Escape closes. Picking a type asks only for a label, with the name derived
 * and shown; picking the field-group type first asks which existing field
 * group, or, where the surface can make one, for a new one the host makes.
 * "Add field" and "Add and add another" hand the choice to the host,
 * which decides where the field goes and how it is stored: the picker writes
 * nothing.
 *
 * A surface configures it rather than forking it: which built-in types it
 * offers, the surface whose plugin types join them, what it excludes, its
 * most-used types, how a label becomes a name, and its field groups.
 *
 * Opened to change a field's type (`FieldTypeChangePicker`), it asks no label:
 * each type says whether the field can become it, why not where it cannot, and
 * what the change does to the values it holds, and picking one hands it to the
 * host. That one is the admin's own, not the plugin kit's: the kit's picker adds
 * fields.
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
} from "@nextlyhq/ui";
import type { FieldSurface, FieldTypeDescription } from "nextly/field-catalog";
import type React from "react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import * as Icons from "@admin/components/icons";
import { Type } from "@admin/components/icons";
import { cn } from "@admin/lib/utils";

import {
  groupFieldTypes,
  offeredFieldTypes,
  searchFieldTypes,
} from "./field-type-search";
import { usePluginFieldTypeEntries } from "./usePluginFieldTypeEntries";

/** An existing field group the picker can embed, told apart from its namesakes. */
export interface FieldGroupOption {
  /** Its address, stored on the new field. */
  slug: string;
  /** Its name, the new field's label until the person changes it. */
  label: string;
  /** What a person reads in the list, with what tells it apart. */
  text: string;
}

/** What one surface offers in the picker. */
export interface FieldPickerConfig {
  /** The surface whose plugin field types join the list. */
  surface: FieldSurface;
  /** The built-in types the surface offers, described with `describeFieldTypes`. */
  types: readonly FieldTypeDescription<string>[];
  /** Types to leave out, built-in or plugin. */
  exclude?: readonly string[];
  /** Type ids shown first, in this order, before the categories. */
  mostUsed?: readonly string[];
  /** The name a label gives a new field; empty when it gives none. */
  deriveName: (label: string) => string;
  /**
   * Why a derived name cannot be saved, in words for the person, or `null` when it can. While it
   * says why, the field cannot be added, by button or by Enter. Told the type the field is picked
   * as, since what a name may be can depend on it (a field that makes no column is not held to a
   * column's length).
   */
  nameProblem?: (name: string, type: string) => string | null;
  /** The type that embeds a field group, and the groups it may embed. */
  fieldGroups?: {
    type: string;
    options: readonly FieldGroupOption[];
    loading?: boolean;
    /**
     * Makes a new field group, where the surface can: the chooser offers "New field group", and
     * the group this resolves with is chosen, as if picked from the list. `null` when the person
     * makes none, which leaves the chooser as it was. The host makes the group, so the picker
     * still writes nothing.
     *
     * @experimental
     */
    onNew?: () => Promise<FieldGroupOption | null>;
  };
}

/** What changing a field's type to one type does to the values it holds, as the server judges it. */
export type TypeChangeMark = "keeps" | "converts" | "may-lose";

/** Whether a field can become one type: with what that does to its values, or why not. */
export type TypeChoice =
  | { available: true; mark?: TypeChangeMark }
  | { available: false; reason: string };

/** The picker opened to change a field's type rather than to add a field. */
export interface FieldPickerChange {
  /** The field's type now, which is not offered. */
  current: string;
  /** Whether the field can become `type`. */
  choiceOf: (type: string) => TypeChoice;
  /**
   * While what each type does is still being judged, or why it could not be: no type is picked
   * until it is known.
   */
  pending?: { kind: "loading" } | { kind: "failed"; message: string };
  /** Called with the type picked, and for the field-group type, the field group chosen. */
  onChange: (choice: { type: string; fieldGroup?: string }) => void;
}

/** What each mark says, beside the type it marks. */
const MARK_WORDS: Readonly<Record<TypeChangeMark, string>> = {
  keeps: "Keeps every value",
  converts: "Converts the values",
  "may-lose": "May lose some values",
};

/** What the person chose: a type, a label and the name derived from it. */
export interface FieldPickerChoice {
  type: string;
  label: string;
  name: string;
  /** The chosen field group's address, for the field-group type. */
  fieldGroup?: string;
}

export interface FieldPickerProps {
  open: boolean;
  config: FieldPickerConfig;
  /** The heading; "Add a field" when absent. */
  title?: string;
  /** Where the field will go, as the host words it ("to Address"). */
  placement?: string;
  /**
   * The label the label step starts with, for a field that has one already
   * (a type chosen again before the field is saved). Empty when absent.
   */
  initialLabel?: string;
  /**
   * Whether "Add and add another" is offered; false for a host that adds one
   * field at a time, where the picker would only close as "Add field" does.
   * Offered when absent.
   */
  offerAddAnother?: boolean;
  onCancel: () => void;
  /** Called with the choice; `addAnother` keeps the picker open for the next. */
  onAdd: (choice: FieldPickerChoice, how: { addAnother: boolean }) => void;
  /**
   * Where focus goes as the picker closes. Absent, it returns to what opened
   * the picker; a host whose opener takes no focus, or that moves focus on
   * itself after an add, says so here (`preventDefault()` keeps the return).
   */
  onCloseAutoFocus?: (event: Event) => void;
}

type Step =
  | { kind: "type" }
  | { kind: "field-group"; type: FieldTypeDescription<string> }
  | {
      kind: "label";
      type: FieldTypeDescription<string>;
      fieldGroup?: FieldGroupOption;
    };

const iconMap = Icons as unknown as Record<string, React.ElementType>;

/**
 * The active row of a list driven from a search box: clamped to the list as it
 * changes (plugin rows can arrive after it opens), and scrolled into view so a
 * row reached by the arrows is never off-screen.
 */
function useActiveRow(count: number, optionId: (index: number) => string) {
  const [active, setActive] = useState(0);
  const clamped = Math.max(0, Math.min(active, count - 1));
  useEffect(() => {
    // jsdom has no layout, so it has no scrollIntoView either.
    document.getElementById(optionId(clamped))?.scrollIntoView?.({
      block: "nearest",
    });
  }, [clamped, optionId]);
  return [clamped, setActive] as const;
}

/**
 * The arrow and Enter keys of a search box that drives a list: arrows move the
 * active row, clamped to the list, and Enter picks it.
 */
function listKeys(
  count: number,
  active: number,
  setActive: (next: number) => void,
  pick: (index: number) => void
) {
  return (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (count === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(Math.min(count - 1, Math.max(0, active + step)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (count > 0) pick(active);
    }
  };
}

export function FieldPicker(props: FieldPickerProps): React.JSX.Element {
  return <PickerDialog {...props} />;
}

/**
 * The picker opened to change a field's type rather than to add a field: the same search and list,
 * each type as `change` judges it, and no label asked.
 */
export function FieldTypeChangePicker({
  open,
  config,
  title,
  change,
  onCancel,
}: Pick<FieldPickerProps, "open" | "config" | "title" | "onCancel"> & {
  change: FieldPickerChange;
}): React.JSX.Element {
  return (
    <PickerDialog
      open={open}
      config={config}
      title={title}
      change={change}
      onCancel={onCancel}
      // Nothing is added while a type changes: `change` hands back the type picked.
      onAdd={() => undefined}
    />
  );
}

function PickerDialog({
  open,
  config,
  title = "Add a field",
  placement,
  initialLabel,
  offerAddAnother,
  onCancel,
  onAdd,
  onCloseAutoFocus,
  change,
}: FieldPickerProps & { change?: FieldPickerChange }): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={next => !next && onCancel()}>
      <DialogContent className="max-w-xl" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {placement ??
              (change
                ? "Search for the field's new type."
                : "Search for a field type, then give the field a label.")}
          </DialogDescription>
        </DialogHeader>
        {/* Mounted with the dialog, so every opening starts on a fresh search. */}
        {open && (
          <PickerBody
            config={config}
            initialLabel={initialLabel}
            offerAddAnother={offerAddAnother}
            onCancel={onCancel}
            onAdd={onAdd}
            change={change}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PickerBody({
  config,
  initialLabel,
  offerAddAnother,
  onCancel,
  onAdd,
  change,
}: Pick<
  FieldPickerProps,
  "config" | "initialLabel" | "offerAddAnother" | "onCancel" | "onAdd"
> & { change?: FieldPickerChange }) {
  const [step, setStep] = useState<Step>({ kind: "type" });
  const [query, setQuery] = useState("");

  const back = () => setStep({ kind: "type" });

  if (step.kind === "type") {
    return (
      <TypeStep
        config={config}
        change={change}
        query={query}
        onQueryChange={setQuery}
        onCancel={onCancel}
        onPick={type => {
          if (config.fieldGroups && type.type === config.fieldGroups.type) {
            setStep({ kind: "field-group", type });
          } else if (change) {
            // A type change keeps the field's label and name: there is none to ask.
            change.onChange({ type: type.type });
          } else {
            setStep({ kind: "label", type });
          }
        }}
      />
    );
  }
  if (step.kind === "field-group") {
    return (
      <FieldGroupStep
        options={config.fieldGroups?.options ?? []}
        loading={config.fieldGroups?.loading === true}
        onNew={config.fieldGroups?.onNew}
        onBack={back}
        onPick={fieldGroup => {
          if (!change) {
            setStep({ kind: "label", type: step.type, fieldGroup });
          } else if (choiceIn(change, step.type.type).available) {
            // Asked again: the type can stop being available while the group is chosen.
            change.onChange({
              type: step.type.type,
              fieldGroup: fieldGroup.slug,
            });
          }
        }}
      />
    );
  }
  return (
    <LabelStep
      key={`${step.type.type}:${step.fieldGroup?.slug ?? ""}`}
      type={step.type}
      fieldGroup={step.fieldGroup}
      initialLabel={initialLabel}
      offerAddAnother={offerAddAnother !== false}
      deriveName={config.deriveName}
      nameProblem={config.nameProblem}
      onBack={() =>
        setStep(
          step.fieldGroup
            ? { kind: "field-group", type: step.type }
            : { kind: "type" }
        )
      }
      onAdd={(label, name, addAnother) => {
        onAdd(
          {
            type: step.type.type,
            label,
            name,
            ...(step.fieldGroup ? { fieldGroup: step.fieldGroup.slug } : {}),
          },
          { addAnother }
        );
        if (addAnother) {
          setQuery("");
          setStep({ kind: "type" });
        }
      }}
    />
  );
}

/**
 * Whether a type can be picked: every one when adding a field; when changing a field's type, as the
 * host judges it, and none while that is still being judged or could not be.
 */
function choiceIn(
  change: FieldPickerChange | undefined,
  type: string
): TypeChoice {
  if (change === undefined) return { available: true };
  if (change.pending !== undefined) return { available: false, reason: "" };
  return change.choiceOf(type);
}

/** What the type step says below its list: no match, or why no type can be picked yet. */
function typeStepStatus(
  change: FieldPickerChange | undefined,
  results: readonly FieldTypeDescription<string>[] | null,
  query: string
): string {
  if (change?.pending?.kind === "loading") {
    return "Checking what each type does to the saved values…";
  }
  if (change?.pending?.kind === "failed") return change.pending.message;
  return results?.length === 0
    ? `No field type matches “${query.trim()}”.`
    : "";
}

function TypeStep({
  config,
  change,
  query,
  onQueryChange,
  onCancel,
  onPick,
}: {
  config: FieldPickerConfig;
  change?: FieldPickerChange;
  query: string;
  onQueryChange: (query: string) => void;
  onCancel: () => void;
  onPick: (type: FieldTypeDescription<string>) => void;
}) {
  const listId = useId();
  const pluginRows = usePluginFieldTypeEntries(config.surface);
  const current = change?.current;
  const offered = useMemo(
    () =>
      offeredFieldTypes(config.types, pluginRows, config.exclude).filter(
        // A field's own type is not a change.
        type => type.type !== current
      ),
    [config.types, pluginRows, config.exclude, current]
  );
  const results = searchFieldTypes(offered, query);
  const groups = useMemo(
    () => groupFieldTypes(offered, config.mostUsed ?? []),
    [offered, config.mostUsed]
  );
  // The rows in the order the arrows walk them, grouped or not.
  const rows = results ?? groups.flatMap(group => group.types);
  const optionId = useCallback(
    (index: number) => `${listId}-option-${index}`,
    [listId]
  );
  const [active, setActive] = useActiveRow(rows.length, optionId);
  // A type that cannot be picked stays listed, with why, and neither a click nor Enter picks it.
  const pick = (type: FieldTypeDescription<string>) => {
    if (choiceIn(change, type.type).available) onPick(type);
  };

  const renderOption = (type: FieldTypeDescription<string>) => {
    const index = rows.indexOf(type);
    const Icon = iconMap[type.icon] ?? Type;
    const choice = choiceIn(change, type.type);
    return (
      <div
        key={type.type}
        id={optionId(index)}
        role="option"
        aria-selected={index === active}
        aria-disabled={choice.available ? undefined : true}
        data-type={type.type}
        onMouseDown={event => event.preventDefault()}
        onMouseEnter={() => setActive(index)}
        onClick={() => pick(type)}
        className={cn(
          "flex items-center gap-3 rounded-md border p-2",
          choice.available ? "cursor-pointer" : "cursor-not-allowed",
          // The active row is marked as the kit marks a selected card, a
          // primary border and tint, plus the focus ring: a tint keeps the
          // row's own text tokens legible in both colour schemes, where a
          // solid accent fill hid the muted description in dark.
          index === active
            ? "border-primary bg-primary/10 ring-2 ring-ring"
            : "border-border bg-background"
        )}
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted/50">
          <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block truncate text-sm font-medium",
              !choice.available && "text-muted-foreground"
            )}
          >
            {type.label}
          </span>
          {/* Why the field cannot become it, in full, where it cannot. */}
          {!choice.available && choice.reason ? (
            <span className="block text-xs text-muted-foreground">
              Unavailable: {choice.reason}
            </span>
          ) : (
            <span className="block truncate text-xs text-muted-foreground">
              {type.hint}
            </span>
          )}
          {choice.available && choice.mark && (
            <span
              className={cn(
                "block text-xs font-medium",
                choice.mark === "may-lose"
                  ? "text-destructive"
                  : "text-muted-foreground"
              )}
            >
              {MARK_WORDS[choice.mark]}
            </span>
          )}
        </span>
      </div>
    );
  };

  return (
    <>
      <Input
        role="combobox"
        aria-label="Search field types"
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={rows.length > 0 ? optionId(active) : undefined}
        placeholder="Search field types"
        value={query}
        autoFocus
        onChange={event => {
          onQueryChange(event.target.value);
          setActive(0);
        }}
        onKeyDown={listKeys(rows.length, active, setActive, index =>
          pick(rows[index])
        )}
      />
      <div
        id={listId}
        role="listbox"
        aria-label="Field types"
        // Padded so the active row's ring is not clipped by the scroll edge.
        className="max-h-[400px] space-y-3 overflow-y-auto p-1"
      >
        {results
          ? results.map(renderOption)
          : groups.map(group => (
              <div key={group.heading} role="group" aria-label={group.heading}>
                <div
                  aria-hidden
                  className="mb-1.5 text-xs uppercase tracking-wider text-muted-foreground"
                >
                  {group.heading}
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {group.types.map(renderOption)}
                </div>
              </div>
            ))}
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {typeStepStatus(change, results, query)}
      </p>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Asks the host for a new field group and picks the one it makes. While it is being made, a second
 * click would ask for a second one; one made after the chooser was left (Back, or another step)
 * is not this chooser's to pick.
 */
function useMakeNewGroup(
  onNew: (() => Promise<FieldGroupOption | null>) | undefined,
  onPick: (option: FieldGroupOption) => void
): { making: boolean; makeNew: () => Promise<void> } {
  const [making, setMaking] = useState(false);
  const present = useRef(true);
  useEffect(() => {
    present.current = true;
    return () => {
      present.current = false;
    };
  }, []);
  const makeNew = async () => {
    if (!onNew) return;
    setMaking(true);
    try {
      const made = await onNew();
      if (made && present.current) onPick(made);
    } finally {
      if (present.current) setMaking(false);
    }
  };
  return { making, makeNew };
}

function FieldGroupStep({
  options,
  loading,
  onNew,
  onBack,
  onPick,
}: {
  options: readonly FieldGroupOption[];
  loading: boolean;
  onNew?: () => Promise<FieldGroupOption | null>;
  onBack: () => void;
  onPick: (option: FieldGroupOption) => void;
}) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const { making, makeNew } = useMakeNewGroup(onNew, onPick);
  const q = query.trim().toLowerCase();
  const matches = options.filter(option =>
    option.text.toLowerCase().includes(q)
  );
  const optionId = useCallback(
    (index: number) => `${listId}-option-${index}`,
    [listId]
  );
  const [active, setActive] = useActiveRow(matches.length, optionId);
  const message = loading
    ? "Loading field groups…"
    : options.length === 0
      ? "There are no field groups yet."
      : matches.length === 0
        ? `No field group matches “${query.trim()}”.`
        : "";

  return (
    <>
      <Input
        role="combobox"
        aria-label="Search field groups"
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={
          matches.length > 0 ? optionId(active) : undefined
        }
        placeholder="Search field groups"
        value={query}
        autoFocus
        onChange={event => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={listKeys(matches.length, active, setActive, index =>
          onPick(matches[index])
        )}
      />
      <div
        id={listId}
        role="listbox"
        aria-label="Field groups"
        className="max-h-[400px] space-y-1.5 overflow-y-auto p-1"
      >
        {matches.map((option, index) => (
          <div
            key={option.slug}
            id={optionId(index)}
            role="option"
            aria-selected={index === active}
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => setActive(index)}
            onClick={() => onPick(option)}
            className={cn(
              "cursor-pointer rounded-md border p-2 text-sm",
              index === active
                ? "border-primary bg-primary/10 ring-2 ring-ring"
                : "border-border bg-background"
            )}
          >
            {option.text}
          </div>
        ))}
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {message}
      </p>
      <DialogFooter>
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        {onNew && (
          <Button
            variant="outline"
            disabled={making}
            // The host's dialog settles it; nothing here waits on the click.
            onClick={() => void makeNew()}
          >
            New field group
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/**
 * The name a label gives a new field, and whether it can be added: a label is needed, and the
 * name it derives must be one the surface can save. Only a name the label gave is judged; with no
 * label there is nothing to judge yet.
 */
function labelledName(
  label: string,
  type: string,
  deriveName: (label: string) => string,
  nameProblem: ((name: string, type: string) => string | null) | undefined
): { trimmed: string; name: string; problem: string | null; addable: boolean } {
  const trimmed = label.trim();
  const name = trimmed ? deriveName(trimmed) : "";
  const problem = name && nameProblem ? nameProblem(name, type) : null;
  return { trimmed, name, problem, addable: name !== "" && problem === null };
}

/** The name the label gives, and why it cannot be saved when it cannot. */
function DerivedName({
  name,
  problem,
  problemId,
}: {
  name: string;
  problem: string | null;
  problemId: string;
}): React.JSX.Element {
  return (
    <>
      <p className="text-xs text-muted-foreground">
        Name: <code>{name || "—"}</code>
      </p>
      {problem !== null && (
        <p id={problemId} role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </>
  );
}

function LabelStep({
  type,
  fieldGroup,
  initialLabel,
  offerAddAnother,
  deriveName,
  nameProblem,
  onBack,
  onAdd,
}: {
  type: FieldTypeDescription<string>;
  fieldGroup?: FieldGroupOption;
  initialLabel?: string;
  offerAddAnother: boolean;
  deriveName: (label: string) => string;
  nameProblem?: (name: string, type: string) => string | null;
  onBack: () => void;
  onAdd: (label: string, name: string, addAnother: boolean) => void;
}) {
  const inputId = useId();
  const [label, setLabel] = useState(fieldGroup?.label ?? initialLabel ?? "");
  const { trimmed, name, problem, addable } = labelledName(
    label,
    type.type,
    deriveName,
    nameProblem
  );
  const problemId = useId();
  const add = (addAnother: boolean) => {
    if (addable) onAdd(trimmed, name, addAnother);
  };

  return (
    <>
      <div className="text-sm">
        <span data-picked className="font-medium">
          {type.label}
        </span>
        {fieldGroup && (
          <span className="text-muted-foreground"> · {fieldGroup.text}</span>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Label</Label>
        <Input
          id={inputId}
          value={label}
          autoFocus
          aria-invalid={problem !== null}
          aria-describedby={problem !== null ? problemId : undefined}
          onChange={event => setLabel(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              add(false);
            }
          }}
        />
        <DerivedName name={name} problem={problem} problemId={problemId} />
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        {offerAddAnother && (
          <Button
            variant="outline"
            disabled={!addable}
            onClick={() => add(true)}
          >
            Add and add another
          </Button>
        )}
        <Button disabled={!addable} onClick={() => add(false)}>
          Add field
        </Button>
      </DialogFooter>
    </>
  );
}
