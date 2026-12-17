"use client";

import {
  Button,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@nextlyhq/ui";
import { useId, useState, type JSX } from "react";

import { Filter, X } from "@admin/components/icons";

import {
  CUSTOM_RANGE,
  actionControl,
  agentControls,
  dateControl,
  pluginControls,
  pluginDrawn,
  sourceControl,
  targetControl,
  typeControl,
  whoControl,
  type ControlNames,
  type FilterControl,
} from "./activity-filter-options";
import {
  NO_FILTERS,
  countChosen,
  filterChips,
  isFiltered,
  type ActivityLogFilters as Filters,
  type FilterChip,
  type FilterNames,
} from "./activity-log-address";
import { isDayKey } from "./activity-log-time";
import type { ActivityLogFilterChoices } from "./activity-log-types";
import { AgentsBox } from "./AgentsBox";
import { FilterSelect } from "./FilterSelect";

export interface ActivityLogFiltersProps {
  filters: Filters;
  onChange: (filters: Filters) => void;
  /** The read's choices; undefined until they arrive. */
  choices: ActivityLogFilterChoices | undefined;
  names: ControlNames;
  chipNames: FilterNames;
  /** At 1024 px and up: the selects inline. Below: one Filters button and a sheet. */
  wide: boolean;
  /** "Europe/London (GMT)", for a date range's times. */
  zone: string;
  /** The phone sheet's closing button: "Show 50+ rows". */
  showRowsLabel: string;
}

/** The six main selects, in the page's order. */
function mainControls(
  filters: Filters,
  choices: ActivityLogFilterChoices | undefined,
  names: ControlNames
): FilterControl[] {
  return [
    typeControl(filters, choices),
    sourceControl(filters, choices),
    whoControl(filters, choices, names),
    targetControl(filters, choices, names),
    actionControl(filters, choices),
    dateControl(filters, names.today),
  ];
}

/** A range of two days, with the zone its times are read in. */
function DateRange({
  filters,
  onChange,
  zone,
}: {
  filters: Filters;
  onChange: (filters: Filters) => void;
  zone: string;
}): JSX.Element {
  const fromId = useId();
  const toId = useId();
  const set = (key: "from" | "to", value: string) => {
    const { [key]: _old, ...rest } = filters;
    onChange(isDayKey(value) ? { ...rest, [key]: value } : rest);
  };
  const input =
    "h-[var(--nx-control-height-md)] min-w-0 rounded-md border border-control-border bg-card px-2 text-[13px] text-foreground";
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
      <label htmlFor={fromId}>From</label>
      <input
        id={fromId}
        type="date"
        className={input}
        value={filters.from ?? ""}
        max={filters.to}
        onChange={event => set("from", event.target.value)}
      />
      <label htmlFor={toId}>To</label>
      <input
        id={toId}
        type="date"
        className={input}
        value={filters.to ?? ""}
        min={filters.from}
        onChange={event => set("to", event.target.value)}
      />
      <span>Times in {zone}</span>
    </div>
  );
}

/** Chosen filters as chips, each with a named clear button. */
function Chips({
  chips,
  onChange,
}: {
  chips: FilterChip[];
  onChange: (filters: Filters) => void;
}): JSX.Element | null {
  if (chips.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Chosen filters">
      {chips.map(chip => (
        <li
          key={chip.key}
          className="inline-flex min-h-7 max-w-full items-center gap-1 rounded-[7px] border border-primary bg-card pl-2.5 pr-0.5 text-[12.5px]"
        >
          <span className="min-w-0 truncate">{chip.text}</span>
          <button
            type="button"
            aria-label={`Clear ${chip.text}`}
            className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => onChange(chip.cleared)}
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Every control, stacked or inline. */
function Controls({
  filters,
  onChange,
  choices,
  names,
  zone,
  stacked,
}: {
  filters: Filters;
  onChange: (filters: Filters) => void;
  choices: ActivityLogFilterChoices | undefined;
  names: ControlNames;
  zone: string;
  stacked: boolean;
}): JSX.Element {
  const controls = mainControls(filters, choices, names);
  const date = controls[controls.length - 1];
  return (
    <>
      <div
        className={
          stacked
            ? "grid grid-cols-1 gap-3"
            : "grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2"
        }
      >
        {controls.map(control => (
          <FilterSelect
            key={control.key}
            label={control.label}
            value={control.value}
            groups={control.groups}
            showLabel={stacked}
            onValueChange={value => onChange(control.apply(value))}
          />
        ))}
      </div>
      {date.value === CUSTOM_RANGE && (
        <DateRange filters={filters} onChange={onChange} zone={zone} />
      )}
      <AgentsBox
        agentControls={agentControls(filters, choices)}
        pluginControls={pluginControls(filters, choices)}
        showLabels={stacked}
        onChange={onChange}
      />
    </>
  );
}

/**
 * The Activity log's filters: Type, Source, Who, Target, Action and Date,
 * and the Agents box while Source is Agents. Inline at 1024 px and up, with
 * chips only for what no select shows (one entry, one agent session, a
 * plugin filter with no list). Below that, one Filters button with a count,
 * a chip for every chosen filter, and the same controls in a full-screen
 * sheet. A choice applies as it is made, in either.
 */
export function ActivityLogFilters({
  filters,
  onChange,
  choices,
  names,
  chipNames,
  wide,
  zone,
  showRowsLabel,
}: ActivityLogFiltersProps): JSX.Element {
  const [sheetOpen, setSheetOpen] = useState(false);
  const chips = filterChips(filters, chipNames);
  if (wide) {
    // At width, only what no select shows is a chip.
    const shown = chips.filter(
      chip =>
        chip.key === "session" ||
        (chip.key === "target" && filters.target?.startsWith("entry:")) ||
        (chip.key.includes(".") && !pluginDrawn(chip.key, choices))
    );
    return (
      <div
        role="search"
        aria-label="Filter the activity"
        className="grid gap-2.5"
      >
        <Controls
          filters={filters}
          onChange={onChange}
          choices={choices}
          names={names}
          zone={zone}
          stacked={false}
        />
        <Chips chips={shown} onChange={onChange} />
      </div>
    );
  }
  const chosen = countChosen(filters);
  return (
    <div
      role="search"
      aria-label="Filter the activity"
      className="grid gap-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          onClick={() => setSheetOpen(true)}
        >
          <Filter className="size-4" aria-hidden />
          Filters
          {chosen > 0 && (
            <span
              aria-label={`${chosen} chosen`}
              className="inline-grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-none text-primary-foreground"
            >
              {chosen}
            </span>
          )}
        </Button>
        {isFiltered(filters) && (
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-[13px]"
            onClick={() => onChange(NO_FILTERS)}
          >
            Clear filters
          </Button>
        )}
      </div>
      <Chips chips={chips} onChange={onChange} />
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent
          side="right"
          className="flex h-full w-full max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
        >
          <SheetHeader className="relative shrink-0 border-b border-border px-5 py-4 pr-14 text-left">
            <SheetClose asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Close"
                className="absolute right-3 top-3"
              >
                <X className="size-4" aria-hidden />
              </Button>
            </SheetClose>
            <SheetTitle className="text-base">Filters</SheetTitle>
            <SheetDescription className="sr-only">
              Each choice applies as it is made.
            </SheetDescription>
          </SheetHeader>
          <div className="grid flex-1 content-start gap-4 overflow-y-auto px-5 py-4">
            <Controls
              filters={filters}
              onChange={onChange}
              choices={choices}
              names={names}
              zone={zone}
              stacked
            />
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-5 py-3">
            <Button variant="outline" onClick={() => onChange(NO_FILTERS)}>
              Clear all
            </Button>
            <SheetClose asChild>
              <Button>{showRowsLabel}</Button>
            </SheetClose>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
