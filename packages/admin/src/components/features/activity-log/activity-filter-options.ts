/**
 * What each filter offers and what choosing one does to the filters: the
 * choices the read answered, grouped as the selects show them, and the value
 * a select holds for the filters as they stand.
 *
 * Pure, so each control's choices and its effect on the address are tested
 * without opening a select.
 *
 * @module components/features/activity-log/activity-filter-options
 */

import {
  ACTIVITY_LOG_DATE_LABELS,
  ACTIVITY_LOG_DATES,
  NAMED_SOURCE_LISTS,
  NAMED_TYPE_LISTS,
  agentsChosen,
  doorChoiceLabel,
  listSummary,
  withSources,
  type ActivityLogDate,
  type ActivityLogFilters,
} from "./activity-log-address";
import { addDays, type DayKey } from "./activity-log-time";
import {
  ACTIVITY_LOG_SOURCES,
  ACTIVITY_LOG_TYPES,
  type ActivityLogChoice,
  type ActivityLogFilterChoices,
  type ActivityLogSource,
  type ActivityLogType,
} from "./activity-log-types";
import { ANY, type FilterGroup, type FilterOption } from "./FilterSelect";

/** A list's value in a select: its ids, after this mark. */
const LIST = "list:";
/** A list from an address the select can't offer. */
const OTHER_LIST = "__other-list";
/** The Date select's value for a range of two days. */
export const CUSTOM_RANGE = "custom";

/** One filter's select: its value now, its choices, and what a choice does. */
export interface FilterControl {
  /** The address key this control writes, as tests and chips name it. */
  key: string;
  label: string;
  value: string;
  groups: FilterGroup[];
  apply: (value: string) => ActivityLogFilters;
}

/** What the controls need beyond the filters and the read's choices. */
export interface ControlNames {
  collection: (slug: string) => string;
  /** A `who` value's name before the choices hold it: undefined until known. */
  who: (value: string) => string | undefined;
  /** A `target` value's name before the choices hold it. */
  target: (value: string) => string | undefined;
  /** Today in the site's zone, for a range's first days. */
  today: DayKey;
}

function labelIn(
  choices: readonly ActivityLogChoice[] | undefined,
  id: string
): string {
  return choices?.find(choice => choice.id === id)?.label ?? id;
}

/** What a Type's or Source's select is built from. */
interface ListSpec<T extends string> {
  key: "type" | "source";
  label: string;
  anyLabel: string;
  ids: readonly T[];
  known: readonly T[];
  offered: readonly ActivityLogChoice[] | undefined;
  named: readonly { ids: readonly T[]; label: string }[];
  apply: (ids: T[]) => ActivityLogFilters;
}

/** A list's value in the select. */
function listValue(ids: readonly string[]): string {
  return `${LIST}${ids.join(",")}`;
}

/** The value the select holds for `ids`: none, one, a named list, or another list. */
function listSelectValue<T extends string>(
  ids: readonly T[],
  match: { ids: readonly T[] } | undefined
): string {
  if (ids.length === 0) return ANY;
  if (ids.length === 1) return ids[0];
  return match ? listValue(match.ids) : OTHER_LIST;
}

/**
 * The named lists the select offers: each whose parts are all offered, and
 * the one the address chose, shown but not chosen again, when it isn't.
 */
function namedListOptions<T extends string>(
  spec: ListSpec<T>,
  offeredIds: ReadonlySet<string>,
  match: { ids: readonly T[]; label: string } | undefined
): FilterOption[] {
  const lists = spec.named.filter(list =>
    list.ids.every(id => offeredIds.has(id))
  );
  const held = match && !lists.includes(match) ? [match] : [];
  return [
    ...lists.map(list => ({ value: listValue(list.ids), label: list.label })),
    ...held.map(list => ({
      value: listValue(list.ids),
      label: list.label,
      disabled: true,
    })),
  ];
}

/** The single choices, the address's own value first while the choices are not in. */
function singleOptions<T extends string>(
  spec: ListSpec<T>,
  offeredIds: ReadonlySet<string>
): FilterOption[] {
  const singles = (spec.offered ?? []).map(choice => ({
    value: choice.id,
    label: choice.label,
  }));
  const [only] = spec.ids;
  return spec.ids.length === 1 && !offeredIds.has(only)
    ? [
        { value: only, label: labelIn(spec.offered, only), disabled: true },
        ...singles,
      ]
    : singles;
}

/** A Type's or Source's select: one value, a named list, or another list. */
function listControl<T extends string>(spec: ListSpec<T>): FilterControl {
  const { ids } = spec;
  const offeredIds = new Set((spec.offered ?? []).map(choice => choice.id));
  const match = spec.named.find(
    list =>
      list.ids.length === ids.length && list.ids.every(id => ids.includes(id))
  );
  const value = listSelectValue(ids, match);
  const singles = singleOptions(spec, offeredIds);
  const lists = namedListOptions(spec, offeredIds, match);
  // "People and agents" sits after Agents, as the prototype offers it.
  const agentsAt = singles.findIndex(option => option.value === "agents");
  const at =
    spec.key === "source" && agentsAt >= 0 ? agentsAt + 1 : singles.length;
  const other: FilterOption[] =
    value === OTHER_LIST
      ? [
          {
            value: OTHER_LIST,
            label: listSummary(
              spec.key,
              ids.map(id => labelIn(spec.offered, id))
            ),
            disabled: true,
          },
        ]
      : [];
  const options: FilterOption[] = [
    ...other,
    { value: ANY, label: spec.anyLabel },
    ...singles.slice(0, at),
    ...lists,
    ...singles.slice(at),
  ];
  return {
    key: spec.key,
    label: spec.label,
    value,
    groups: [{ options }],
    apply: next => {
      if (next === ANY) return spec.apply([]);
      const wanted = next.startsWith(LIST)
        ? next.slice(LIST.length).split(",")
        : [next];
      return spec.apply(spec.known.filter(id => wanted.includes(id)));
    },
  };
}

/** The Type select. */
export function typeControl(
  filters: ActivityLogFilters,
  choices: ActivityLogFilterChoices | undefined
): FilterControl {
  return listControl<ActivityLogType>({
    key: "type",
    label: "Type",
    anyLabel: "Any type",
    ids: filters.types,
    known: ACTIVITY_LOG_TYPES,
    offered: choices?.types,
    named: NAMED_TYPE_LISTS,
    apply: types => ({ ...filters, types }),
  });
}

/** The Source select. Leaving Agents takes the Agents box's choices with it. */
export function sourceControl(
  filters: ActivityLogFilters,
  choices: ActivityLogFilterChoices | undefined
): FilterControl {
  return listControl<ActivityLogSource>({
    key: "source",
    label: "Source",
    anyLabel: "Any source",
    ids: filters.sources,
    known: ACTIVITY_LOG_SOURCES,
    offered: choices?.sources,
    named: NAMED_SOURCE_LISTS,
    apply: sources => withSources(filters, sources),
  });
}

/** A value the address holds that the choices don't (yet), so it still shows. */
function heldOption(
  value: string | undefined,
  groups: FilterGroup[],
  label: string
): FilterGroup[] {
  if (value === undefined) return groups;
  const offered = groups.some(group =>
    group.options.some(option => option.value === value)
  );
  return offered
    ? groups
    : [{ options: [{ value, label, disabled: true }] }, ...groups];
}

/** A plain select writing one key: its value, or none. */
function singleControl(
  filters: ActivityLogFilters,
  key: "who" | "target" | "action" | "agent" | "for" | "door",
  label: string,
  anyLabel: string,
  groups: FilterGroup[],
  held: string
): FilterControl {
  const current = filters[key];
  const all: FilterGroup[] = [
    { options: [{ value: ANY, label: anyLabel }] },
    ...groups.filter(group => group.options.length > 0),
  ];
  return {
    key,
    label,
    value: current ?? ANY,
    groups: heldOption(current, all, held),
    apply: value => {
      const { [key]: _old, ...rest } = filters;
      return value === ANY ? rest : { ...rest, [key]: value };
    },
  };
}

/** The Who select: people, then API keys. */
export function whoControl(
  filters: ActivityLogFilters,
  choices: ActivityLogFilterChoices | undefined,
  names: ControlNames
): FilterControl {
  const held = filters.who
    ? (names.who(filters.who) ??
      (filters.who.startsWith("key:") ? "1 API key" : "1 person"))
    : "";
  return singleControl(
    filters,
    "who",
    "Who",
    "Anyone",
    [
      {
        label: "People",
        options: (choices?.who.people ?? []).map(person => ({
          value: `user:${person.id}`,
          label: person.label,
        })),
      },
      {
        label: "API keys",
        options: (choices?.who.keys ?? []).map(key => ({
          value: `key:${key.id}`,
          label: `API key ${key.label}`,
        })),
      },
    ],
    held
  );
}

/**
 * The Target select: collections, Singles, settings areas, people, roles and
 * keys. One entry is too narrow to list: it shows as a chip, and the select
 * reads "Any target" beside it.
 */
export function targetControl(
  filters: ActivityLogFilters,
  choices: ActivityLogFilterChoices | undefined,
  names: ControlNames
): FilterControl {
  const entry = filters.target?.startsWith("entry:") === true;
  const shown = entry ? { ...filters, target: undefined } : filters;
  const targets = choices?.targets;
  const group = (
    label: string,
    prefix: string,
    list: readonly ActivityLogChoice[] | undefined
  ): FilterGroup => ({
    label,
    options: (list ?? []).map(choice => ({
      value: `${prefix}:${choice.id}`,
      label: choice.label,
    })),
  });
  const control = singleControl(
    shown,
    "target",
    "Target",
    "Any target",
    [
      {
        label: "Collections",
        options: (targets?.collections ?? []).map(slug => ({
          value: `collection:${slug}`,
          label: names.collection(slug),
        })),
      },
      {
        label: "Singles",
        options: (targets?.singles ?? []).map(slug => ({
          value: `single:${slug}`,
          label: names.collection(slug),
        })),
      },
      group("Settings", "settings", targets?.settings),
      group("People", "user", targets?.people),
      group("Roles", "role", targets?.roles),
      group("API keys", "key", targets?.keys),
    ],
    shown.target ? (names.target(shown.target) ?? "1 target") : ""
  );
  // Choosing a target replaces the entry the address named.
  return entry
    ? {
        ...control,
        apply: value => {
          const { target: _t, ...rest } = filters;
          return value === ANY ? filters : { ...rest, target: value };
        },
      }
    : control;
}

/** The Action select, in the read's own words. */
export function actionControl(
  filters: ActivityLogFilters,
  choices: ActivityLogFilterChoices | undefined
): FilterControl {
  return singleControl(
    filters,
    "action",
    "Action",
    "Any action",
    [
      {
        options: (choices?.actions ?? []).map(action => ({
          value: action.id,
          label: action.label,
        })),
      },
    ],
    filters.action ?? ""
  );
}

/** The Date select. "Custom range…" starts on the last 7 days, to change. */
export function dateControl(
  filters: ActivityLogFilters,
  today: DayKey
): FilterControl {
  const ranged = filters.from !== undefined || filters.to !== undefined;
  return {
    key: "date",
    label: "Date",
    value: filters.date ?? (ranged ? CUSTOM_RANGE : ANY),
    groups: [
      {
        options: [
          { value: ANY, label: "Any time" },
          ...ACTIVITY_LOG_DATES.map(date => ({
            value: date,
            label: ACTIVITY_LOG_DATE_LABELS[date],
          })),
          { value: CUSTOM_RANGE, label: "Custom range…" },
        ],
      },
    ],
    apply: value => {
      const { date: _d, from: _f, to: _t, ...rest } = filters;
      if (value === ANY) return rest;
      if (value === CUSTOM_RANGE) {
        return ranged
          ? { ...rest, from: filters.from, to: filters.to }
          : { ...rest, from: addDays(today, -6), to: today };
      }
      return { ...rest, date: value as ActivityLogDate };
    },
  };
}

/** The Agents box's selects: the agent, whom it worked for, and the door. */
export function agentControls(
  filters: ActivityLogFilters,
  choices: ActivityLogFilterChoices | undefined
): FilterControl[] {
  if (!agentsChosen(filters) || !choices?.agents) return [];
  const pluginsOffered = (choices.plugins ?? []).length > 0;
  const doors = (choices.doors ?? []).flatMap(door => {
    const label = doorChoiceLabel(door);
    // An AI app is a door only where a plugin connects one.
    if (label === undefined || (door === "chat-app" && !pluginsOffered)) {
      return [];
    }
    return [{ value: door, label }];
  });
  return [
    singleControl(
      filters,
      "agent",
      "Agent",
      "Any agent",
      [{ options: choices.agents.map(name => ({ value: name, label: name })) }],
      filters.agent ?? ""
    ),
    singleControl(
      filters,
      "for",
      "Working for",
      "For anyone",
      [
        {
          options: choices.who.people.map(person => ({
            value: person.id,
            label: `For ${person.label}`,
          })),
        },
      ],
      "For one person"
    ),
    singleControl(
      filters,
      "door",
      "Door",
      "Any door",
      [{ options: doors }],
      filters.door ? (doorChoiceLabel(filters.door) ?? filters.door) : ""
    ),
  ];
}

/**
 * A running plugin's filters, each a select of its own choices; a filter
 * that offers no list is not drawn, and its value from an address shows as a
 * chip instead.
 */
export function pluginControls(
  filters: ActivityLogFilters,
  choices: ActivityLogFilterChoices | undefined
): FilterControl[] {
  if (!agentsChosen(filters)) return [];
  return (choices?.plugins ?? []).flatMap(plugin => {
    if (!plugin.choices) return [];
    const current = filters.plugins[plugin.parameter];
    const groups: FilterGroup[] = [
      {
        options: [
          { value: ANY, label: `Any ${plugin.label.toLowerCase()}` },
          ...plugin.choices.map(choice => ({
            value: choice.value,
            label: choice.label,
          })),
        ],
      },
    ];
    return [
      {
        key: plugin.parameter,
        label: plugin.label,
        value: current ?? ANY,
        groups: heldOption(current, groups, current ?? ""),
        apply: value => {
          const { [plugin.parameter]: _old, ...rest } = filters.plugins;
          return {
            ...filters,
            plugins:
              value === ANY ? rest : { ...rest, [plugin.parameter]: value },
          };
        },
      },
    ];
  });
}

/** Whether a plugin's filter is drawn as a control, so its chip is left out at width. */
export function pluginDrawn(
  parameter: string,
  choices: ActivityLogFilterChoices | undefined
): boolean {
  return (choices?.plugins ?? []).some(
    plugin => plugin.parameter === parameter && plugin.choices !== undefined
  );
}
