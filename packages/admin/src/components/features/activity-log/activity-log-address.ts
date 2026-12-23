/**
 * The Activity log's filters as the page's address keeps them, and as the
 * read is asked for them.
 *
 * The address names the read's own parameters, so a shortcut from another
 * screen, a pasted link and the page itself say a filter the same way:
 *
 * - `type`, `source`: one value or a comma list. Only Types and Sources this
 *   page knows are kept.
 * - `date`: `today`, `7d` or `30d`, relative so a shared link stays "the
 *   last 7 days"; or `from` and `to`, two `YYYY-MM-DD` days, for a range.
 * - `who`, `target`, `action`: as the read takes them, dropped when their
 *   shape is not one the read could hold.
 * - `agent`, `for`, `door`, `session` and a plugin's `<plugin>.<name>`: the
 *   Agents box, kept only while Source is Agents alone, since the box is
 *   offered only then.
 * - `row`: the row whose details are open; never sent to the read.
 *
 * Pure. `activityLogHref` is the one builder of links into the page, so a
 * shortcut elsewhere in the admin never spells the address by hand.
 *
 * @module components/features/activity-log/activity-log-address
 */

import { agentDoorWord } from "@admin/components/features/versions/history-story-attribution";
import { ROUTES } from "@admin/constants/routes";

import {
  addDays,
  dayKeyOf,
  endOfDay,
  isDayKey,
  startOfDay,
  type DayKey,
} from "./activity-log-time";
import {
  ACTIVITY_LOG_DOORS,
  ACTIVITY_LOG_SOURCES,
  ACTIVITY_LOG_TYPES,
  type ActivityLogSource,
  type ActivityLogType,
} from "./activity-log-types";

/** The relative spans the Date filter offers. */
export const ACTIVITY_LOG_DATES = ["today", "7d", "30d"] as const;

/** One of the relative spans. */
export type ActivityLogDate = (typeof ACTIVITY_LOG_DATES)[number];

/** Each relative span as the page says it. */
export const ACTIVITY_LOG_DATE_LABELS: Readonly<
  Record<ActivityLogDate, string>
> = {
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
};

/** How many calendar days, today included, each span reaches back. */
const DATE_SPAN_DAYS: Readonly<Record<ActivityLogDate, number>> = {
  today: 1,
  "7d": 7,
  "30d": 30,
};

/** The page's filters, parsed from its address. */
export interface ActivityLogFilters {
  /** Empty for every Type. */
  types: readonly ActivityLogType[];
  /** Empty for every Source. */
  sources: readonly ActivityLogSource[];
  date?: ActivityLogDate;
  /** A range's first day, when `date` is not set. */
  from?: DayKey;
  /** A range's last day, when `date` is not set. */
  to?: DayKey;
  who?: string;
  target?: string;
  action?: string;
  agent?: string;
  for?: string;
  door?: string;
  session?: string;
  /** A plugin's filters, by their parameter `<plugin>.<name>`. */
  plugins: Readonly<Record<string, string>>;
}

/** No filter at all: everything the reader may see. */
export const NO_FILTERS: ActivityLogFilters = {
  types: [],
  sources: [],
  plugins: {},
};

/** The address key naming the row whose details are open. */
export const ROW_PARAM = "row";

/** The Agents box's own address keys, the plugins' apart. */
const AGENT_KEYS = ["agent", "for", "door", "session"] as const;

/** The two lists the Type and Source filters offer by name. */
export const NAMED_TYPE_LISTS: readonly {
  ids: readonly ActivityLogType[];
  label: string;
}[] = [{ ids: ["content", "settings"], label: "Content and Settings" }];

export const NAMED_SOURCE_LISTS: readonly {
  ids: readonly ActivityLogSource[];
  label: string;
}[] = [{ ids: ["people", "agents"], label: "People and agents" }];

/** The longest value the read takes for a filter. */
const MAX_VALUE = 255;

/** A plugin filter's parameter: `<plugin>.<name>`. */
const PLUGIN_PARAM = /^[a-z0-9][a-z0-9-]*\.[A-Za-z0-9][A-Za-z0-9_-]*$/;

const WHO = /^(user|key):.+$/;
const TARGET_SIMPLE = /^(collection|single|settings|user|role|key):.+$/;
const TARGET_ENTRY = /^entry:[^:]+:.+$/;

/** Text a row could hold: non-empty, bounded, with no control character. */
function storable(value: string | null): string | undefined {
  if (value === null || value === "" || value.length > MAX_VALUE) {
    return undefined;
  }
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return undefined;
  }
  return value;
}

/** The known values of a comma list, each once, in the page's own order. */
function knownList<T extends string>(
  raw: string | null,
  known: readonly T[]
): T[] {
  if (raw === null) return [];
  const given = new Set(raw.split(",").map(value => value.trim()));
  return known.filter(value => given.has(value));
}

function shaped(value: string | null, ...shapes: RegExp[]): string | undefined {
  const kept = storable(value);
  return kept !== undefined && shapes.some(shape => shape.test(kept))
    ? kept
    : undefined;
}

/** The date filter in an address: a span, a range, or none. */
function dateOf(
  params: URLSearchParams
): Pick<ActivityLogFilters, "date" | "from" | "to"> {
  const date = params.get("date");
  const span = ACTIVITY_LOG_DATES.find(known => known === date);
  if (span) return { date: span };
  const from = params.get("from");
  const to = params.get("to");
  const first = from !== null && isDayKey(from) ? from : undefined;
  const last = to !== null && isDayKey(to) ? to : undefined;
  // A range written backwards is read the way round it can mean.
  if (first && last && first > last) return { from: last, to: first };
  return {
    ...(first ? { from: first } : {}),
    ...(last ? { to: last } : {}),
  };
}

/** Whether any of the Agents box's filters is set. */
function hasAgentFields(filters: ActivityLogFilters): boolean {
  return (
    AGENT_KEYS.some(key => filters[key] !== undefined) ||
    Object.keys(filters.plugins).length > 0
  );
}

/** Whether the Agents box applies: Source is Agents alone. */
export function agentsChosen(filters: ActivityLogFilters): boolean {
  return filters.sources.length === 1 && filters.sources[0] === "agents";
}

/** The address's filters, every value the page does not know left out. */
export function parseActivityLogAddress(
  params: URLSearchParams
): ActivityLogFilters {
  const sources = knownList(params.get("source"), ACTIVITY_LOG_SOURCES);
  const filters: ActivityLogFilters = {
    types: knownList(params.get("type"), ACTIVITY_LOG_TYPES),
    sources,
    ...dateOf(params),
    plugins: {},
  };
  const who = shaped(params.get("who"), WHO);
  const target = shaped(params.get("target"), TARGET_SIMPLE, TARGET_ENTRY);
  const action = storable(params.get("action"));
  const narrowed: ActivityLogFilters = {
    ...filters,
    ...(who ? { who } : {}),
    ...(target ? { target } : {}),
    ...(action ? { action } : {}),
  };
  if (!agentsChosen(narrowed)) return narrowed;
  const door = params.get("door");
  const plugins: Record<string, string> = {};
  for (const [key, value] of params) {
    const kept = storable(value);
    if (PLUGIN_PARAM.test(key) && kept !== undefined) plugins[key] = kept;
  }
  const agent = storable(params.get("agent"));
  const person = storable(params.get("for"));
  const session = storable(params.get("session"));
  return {
    ...narrowed,
    ...(agent ? { agent } : {}),
    ...(person ? { for: person } : {}),
    ...(door !== null &&
    (ACTIVITY_LOG_DOORS as readonly string[]).includes(door)
      ? { door }
      : {}),
    ...(session ? { session } : {}),
    plugins,
  };
}

/** The open row in an address, `<record>:<id>`, or null. */
export function openRowOf(params: URLSearchParams): string | null {
  const row = params.get(ROW_PARAM);
  return row !== null && /^(activity|security):.+$/.test(row) ? row : null;
}

/**
 * The filters as address values, every filter key named: `null` removes a
 * key, so writing them replaces whatever the address held before.
 */
export function addressValuesOf(
  filters: ActivityLogFilters,
  plugins: readonly string[] = []
): Record<string, string | null> {
  const list = (ids: readonly string[]) =>
    ids.length > 0 ? ids.join(",") : null;
  // A relative span stands in for a range: never both in one address.
  const range = filters.date ? {} : { from: filters.from, to: filters.to };
  const named: Record<string, string | undefined> = {
    date: filters.date,
    ...range,
    who: filters.who,
    target: filters.target,
    action: filters.action,
    agent: filters.agent,
    for: filters.for,
    door: filters.door,
    session: filters.session,
  };
  const values: Record<string, string | null> = {
    type: list(filters.types),
    source: list(filters.sources),
    from: null,
    to: null,
  };
  for (const [key, value] of Object.entries(named)) values[key] = value ?? null;
  // Every plugin key the address held is named too, so one cleared leaves.
  for (const key of plugins) values[key] = null;
  return { ...values, ...filters.plugins };
}

/** The filters as a query string, without the leading `?`. */
export function serializeActivityLogFilters(
  filters: ActivityLogFilters
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(addressValuesOf(filters))) {
    if (value !== null) params.set(key, value);
  }
  return params.toString();
}

/**
 * The address of the page with `filters` chosen: the one way a link into the
 * page is made.
 */
export function activityLogHref(
  filters: Partial<ActivityLogFilters> = {}
): string {
  const asked: ActivityLogFilters = { ...NO_FILTERS, ...filters };
  // The Agents box's filters apply only while Source is Agents alone, so a
  // link naming one says so, rather than opening the unfiltered log.
  const query = serializeActivityLogFilters(
    hasAgentFields(asked) ? { ...asked, sources: ["agents"] } : asked
  );
  return query
    ? `${ROUTES.SETTINGS_ACTIVITY_LOG}?${query}`
    : ROUTES.SETTINGS_ACTIVITY_LOG;
}

/** Whether any filter narrows the list. */
export function isFiltered(filters: ActivityLogFilters): boolean {
  return countChosen(filters) > 0;
}

/** How many filters are chosen, as the phone's Filters button counts them. */
export function countChosen(filters: ActivityLogFilters): number {
  return (
    (filters.types.length > 0 ? 1 : 0) +
    (filters.sources.length > 0 ? 1 : 0) +
    (filters.date || filters.from || filters.to ? 1 : 0) +
    [
      filters.who,
      filters.target,
      filters.action,
      ...AGENT_KEYS.map(key => filters[key]),
    ].filter(value => value !== undefined).length +
    Object.keys(filters.plugins).length
  );
}

/**
 * Sources changed: the Agents box's choices go with Agents, since they would
 * otherwise narrow a list that no longer shows the box.
 */
export function withSources(
  filters: ActivityLogFilters,
  sources: readonly ActivityLogSource[]
): ActivityLogFilters {
  const next = { ...filters, sources };
  if (agentsChosen(next)) return next;
  return withoutAgentFields(next);
}

/** The filters without the Agents box's choices. */
function withoutAgentFields(filters: ActivityLogFilters): ActivityLogFilters {
  const {
    agent: _agent,
    for: _for,
    door: _door,
    session: _session,
    ...rest
  } = filters;
  return { ...rest, plugins: {} };
}

/**
 * Whether the read is asked for instants worked out in the site's zone: a
 * date filter, relative or by day. Without one, the zone is only how the
 * rows are grouped, and the read needn't wait for it.
 */
export function readsInZone(filters: ActivityLogFilters): boolean {
  return Boolean(filters.date || filters.from || filters.to);
}

/**
 * What the read is asked for these filters, its paging apart: the address's
 * own values, and the date filter as instants in the site's zone, a span
 * measured back from `now`'s day there.
 */
export function readParamsOf(
  filters: ActivityLogFilters,
  timeZone: string,
  now: Date
): URLSearchParams {
  const params = new URLSearchParams();
  const values = addressValuesOf(filters);
  for (const [key, value] of Object.entries(values)) {
    if (value === null || key === "date" || key === "from" || key === "to") {
      continue;
    }
    params.set(key, value);
  }
  if (filters.date) {
    const today = dayKeyOf(now, timeZone);
    const first = addDays(today, 1 - DATE_SPAN_DAYS[filters.date]);
    params.set("from", startOfDay(first, timeZone).toISOString());
  } else {
    if (filters.from) {
      params.set("from", startOfDay(filters.from, timeZone).toISOString());
    }
    if (filters.to) {
      params.set("to", endOfDay(filters.to, timeZone).toISOString());
    }
  }
  return params;
}

/** The filters without what one refused parameter names. */
function withoutParameter(
  filters: ActivityLogFilters,
  issue: { path?: string; code?: string }
): ActivityLogFilters {
  const path = issue.path ?? "";
  // AI turned off refuses the agent filter whole; any other refusal drops
  // only the parameter it names.
  if (issue.code === "AI_OFF") {
    const sources = filters.sources.filter(source => source !== "agents");
    return withoutAgentFields({ ...filters, sources });
  }
  switch (path) {
    case "agent":
    case "for":
    case "door":
    case "session": {
      const { [path]: _gone, ...rest } = filters;
      return rest;
    }
    case "from":
    case "to": {
      const { date: _d, from: _f, to: _t, ...rest } = filters;
      return rest;
    }
    case "type":
      return { ...filters, types: [] };
    case "source":
      return withSources(filters, []);
    case "who":
    case "target":
    case "action": {
      const { [path]: _gone, ...rest } = filters;
      return rest;
    }
  }
  const { [path]: _gone, ...plugins } = filters.plugins;
  return { ...filters, plugins };
}

/**
 * What a refusal naming `paths` leaves of the filters: each named read
 * parameter dropped, with its address keys. `AI_OFF` drops the agent filter
 * whole. Answers null when a path names nothing the address holds, so the
 * page shows the refusal rather than asking again for the same thing.
 */
export function withoutRefused(
  filters: ActivityLogFilters,
  issues: readonly { path?: string; code?: string }[]
): ActivityLogFilters | null {
  const next = issues.reduce(withoutParameter, filters);
  return serializeActivityLogFilters(next) ===
    serializeActivityLogFilters(filters)
    ? null
    : next;
}

/** "2 sources: Keys, Automations", for a list the select can't show. */
export function listSummary(
  noun: "type" | "source",
  labels: readonly string[]
): string {
  return `${labels.length} ${noun}s: ${labels.join(", ")}`;
}

/**
 * The name a comma list of Types or Sources is shown by: a named list's
 * label, one value's own label, or the count and labels of any other list.
 */
function listLabel<T extends string>(
  ids: readonly T[],
  named: readonly { ids: readonly T[]; label: string }[],
  labelOf: (id: T) => string,
  noun: "type" | "source"
): string | undefined {
  if (ids.length === 0) return undefined;
  if (ids.length === 1) return labelOf(ids[0]);
  const list = named.find(
    each =>
      each.ids.length === ids.length && each.ids.every(id => ids.includes(id))
  );
  return list ? list.label : listSummary(noun, ids.map(labelOf));
}

/**
 * A door as the Door filter offers it. "On their own machine" and "API key
 * (agent’s)" say which door the choice means where a row's own word would
 * not; a deployment's door is not an agent's, so it has no choice.
 */
export function doorChoiceLabel(door: string): string | undefined {
  if (door === "local") return "On their own machine";
  if (door === "rest-key") return "API key (agent’s)";
  if (door === "deploy") return undefined;
  return agentDoorWord(door);
}

/** What a chosen filter's chip says, and the filters without it. */
export interface FilterChip {
  key: string;
  text: string;
  cleared: ActivityLogFilters;
}

/** What the chips need to name the chosen filters. */
export interface FilterNames {
  type: (id: ActivityLogType) => string;
  source: (id: ActivityLogSource) => string;
  action: (id: string) => string;
  /** A person or key from `who`, by its value; undefined until known. */
  who: (value: string) => string | undefined;
  /** A target, by its value; undefined until known. */
  target: (value: string) => string | undefined;
  /** An entry's title, from a loaded row about it; undefined until one loads. */
  entry: (slug: string, id: string) => string | undefined;
  /** A collection's label, by its slug. */
  collection: (slug: string) => string;
  /** A person by id, for Working for. */
  person: (id: string) => string | undefined;
  /** A plugin filter's label and its value's label. */
  plugin: (
    parameter: string,
    value: string
  ) => { label: string; value: string };
  /** "Docs Agent for Sara Malik", from the loaded rows of that session. */
  session: (id: string) => string | undefined;
  /** A day in a range: "1 Dec". */
  day: (day: DayKey) => string;
}

/**
 * A target's chip: "Entry: “Spring menu”", from a loaded row about the entry,
 * "One entry in Blog posts" before one loads, or "Target: Blog posts".
 */
function targetChipText(target: string, names: FilterNames): string {
  const entry = /^entry:([^:]+):(.+)$/.exec(target);
  if (entry) {
    const title = names.entry(entry[1], entry[2]);
    return title
      ? `Entry: “${title}”`
      : `One entry in ${names.collection(entry[1])}`;
  }
  return `Target: ${names.target(target) ?? "1 target"}`;
}

/** One chip's builder: its text for the filters, or nothing when it is not chosen. */
type ChipOf = (
  filters: ActivityLogFilters,
  names: FilterNames
) => FilterChip | undefined;

/** The filters without the given keys. */
function without(
  filters: ActivityLogFilters,
  ...keys: (keyof ActivityLogFilters)[]
): ActivityLogFilters {
  const next = { ...filters };
  for (const key of keys) delete next[key];
  return next;
}

/** A chip for one plain key: its text, cleared by removing the key. */
function keyChip(
  key: "who" | "action" | "agent" | "for" | "door" | "session",
  text: (value: string, names: FilterNames) => string
): ChipOf {
  return (filters, names) => {
    const value = filters[key];
    return value === undefined
      ? undefined
      : { key, text: text(value, names), cleared: without(filters, key) };
  };
}

/** Each chip, in the controls' order. */
const CHIPS: readonly ChipOf[] = [
  (filters, names) => {
    const text = listLabel(filters.types, NAMED_TYPE_LISTS, names.type, "type");
    return text
      ? {
          key: "type",
          text: `Type: ${text}`,
          cleared: { ...filters, types: [] },
        }
      : undefined;
  },
  (filters, names) => {
    const text = listLabel(
      filters.sources,
      NAMED_SOURCE_LISTS,
      names.source,
      "source"
    );
    return text
      ? {
          key: "source",
          text: `Source: ${text}`,
          cleared: withSources(filters, []),
        }
      : undefined;
  },
  keyChip(
    "who",
    (value, names) =>
      `Who: ${names.who(value) ?? (value.startsWith("key:") ? "1 API key" : "1 person")}`
  ),
  (filters, names) =>
    filters.target === undefined
      ? undefined
      : {
          key: "target",
          text: targetChipText(filters.target, names),
          cleared: without(filters, "target"),
        },
  keyChip("action", (value, names) => `Action: ${names.action(value)}`),
  (filters, names) => {
    const text = dateChipText(filters, names);
    return text === undefined
      ? undefined
      : { key: "date", text, cleared: without(filters, "date", "from", "to") };
  },
  keyChip("agent", value => `Agent: ${value}`),
  keyChip(
    "for",
    (value, names) => `For ${names.person(value) ?? "one person"}`
  ),
  keyChip("door", value => `Door: ${doorChoiceLabel(value) ?? value}`),
  keyChip("session", (value, names) => {
    const who = names.session(value);
    return who ? `One agent session: ${who}` : "One agent session";
  }),
];

/** The date filter's chip: a span's name, or a range's two days. */
function dateChipText(
  filters: ActivityLogFilters,
  names: FilterNames
): string | undefined {
  if (filters.date) return ACTIVITY_LOG_DATE_LABELS[filters.date];
  if (!filters.from && !filters.to) return undefined;
  const first = filters.from ? names.day(filters.from) : "the start";
  const last = filters.to ? names.day(filters.to) : "now";
  return `${first} – ${last}`;
}

/** The chosen filters as chips, in the controls' order. */
export function filterChips(
  filters: ActivityLogFilters,
  names: FilterNames
): FilterChip[] {
  const chips = CHIPS.flatMap(chipOf => chipOf(filters, names) ?? []);
  for (const [parameter, value] of Object.entries(filters.plugins)) {
    const { [parameter]: _p, ...plugins } = filters.plugins;
    const named = names.plugin(parameter, value);
    chips.push({
      key: parameter,
      text: `${named.label}: ${named.value}`,
      cleared: { ...filters, plugins },
    });
  }
  return chips;
}

/**
 * The filters in words, "Type: Sign-ins and security · Last 30 days", as an
 * export names the view it holds; "No filters" when none is chosen.
 */
export function filterSummary(
  filters: ActivityLogFilters,
  names: FilterNames
): string {
  const chips = filterChips(filters, names);
  return chips.length > 0
    ? chips.map(chip => chip.text).join(" · ")
    : "No filters";
}
