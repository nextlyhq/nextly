/**
 * What a pasted list of colours would do, line by line, and the site's
 * colours with it done: the plan Paste colors shows before anything is
 * added, and the one change "Add N colors" makes.
 *
 * Each line is read by the engine's one reader for colour text, which an
 * imported file's strings go through too, so a line one accepts the other
 * accepts. A line naming a colour the kit already has updates it; any other
 * readable line adds a colour, named as written or "Color 1", "Color 2"…, in
 * the group chosen. The paste is worked out over the set as it grows, line
 * after line, so a name repeated within one paste updates the colour the
 * earlier line adds, and what the list says is what is written.
 *
 * Pure: the box draws it, and its tests read it apart from the box.
 *
 * @module paste-colours-plan
 */
import {
  codeNameOf,
  readColourLine,
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";

import { inColourGroup } from "./colour-groups";
import {
  addVariable,
  labelNewVariable,
  removeToken,
  variableGroups,
  variableLabelIssue,
} from "./tokens-studio";
import { valueWritten } from "./variable-editor";

/** What a line will do once added. */
export type PasteStatus =
  /** A colour the kit doesn't have, added in the group chosen. */
  | { readonly kind: "new" }
  /** The light value of the colour shown as `name`. */
  | { readonly kind: "updates"; readonly name: string }
  /** Not a colour: skipped, with why, in words. */
  | { readonly kind: "unreadable"; readonly reason: string }
  /** A colour whose name or value can't be used: skipped until changed. */
  | { readonly kind: "refused"; readonly reason: string };

/** One non-blank line of a paste, read. */
export interface PasteRow {
  /** Which line of the text, counted from 0, blank lines included. */
  readonly line: number;
  /** The line as pasted. */
  readonly raw: string;
  /** The name it gets: as written, as renamed in the list, or "Color N". */
  readonly name: string;
  /** Its value in the stored form; absent where the line isn't a colour. */
  readonly value?: string;
  readonly status: PasteStatus;
}

/** A paste worked out: its rows, and the site's colours with it added. */
export interface PastePlan {
  readonly rows: readonly PasteRow[];
  /** The set with every row that can be, added or updated, in order. */
  readonly tokens: SiteTokenSet;
  /** How many rows add a colour, update one, or are skipped. */
  readonly adds: number;
  readonly updates: number;
  readonly skipped: number;
  /** The colours added, by identity, which an Undo removes. */
  readonly added: readonly string[];
  /** Each colour updated, as it was before the paste: what an Undo puts back. */
  readonly replaced: readonly SiteToken[];
}

/** The set a paste starts from where the site has no variables yet. */
const EMPTY: SiteTokenSet = { tokens: [] };

/** What the `n`th line with no name of its own is called. */
function unnamed(n: number): string {
  return `Color ${String(n)}`;
}

/**
 * A pasted text worked out over the site's colours.
 *
 * `renamed` holds the names the author typed in the list, by line; an empty
 * one gives the line back its own name, or "Color N". `group` is the named
 * group new colours join, one the site has or one this paste makes; updated
 * colours stay where they are.
 */
export function planPaste(
  text: string,
  tokens: SiteTokenSet | undefined,
  {
    renamed,
    group,
  }: {
    renamed?: ReadonlyMap<number, string>;
    group?: string | undefined;
  } = {}
): PastePlan {
  let set = tokens ?? EMPTY;
  const rows: PasteRow[] = [];
  const added: string[] = [];
  const replaced = new Map<string, SiteToken>();
  let count = 0;
  for (const [line, raw] of text.split(/\r\n|\r|\n/).entries()) {
    const read = readColourLine(raw);
    if (read === undefined) continue;
    if (!read.ok) {
      rows.push({
        line,
        raw,
        name: "",
        status: { kind: "unreadable", reason: read.reason },
      });
      continue;
    }
    let name = (renamed?.get(line) ?? "").trim() || (read.name ?? "");
    if (name === "") {
      // The next "Color N" no colour is called yet, so a line with no name
      // never updates a colour by chance.
      count += 1;
      while (colourNamed(set, unnamed(count)) !== undefined) count += 1;
      name = unnamed(count);
    }
    const done = pasted(set, name, read.value, group);
    if ("issue" in done) {
      rows.push({
        line,
        raw,
        name,
        value: read.value,
        status: { kind: "refused", reason: done.issue },
      });
      continue;
    }
    set = done.tokens;
    if ("added" in done) added.push(done.added);
    else {
      // As it was before the paste: an earlier line may have updated it, or
      // added it, in which case removing it takes this line back too.
      const identity = tokenIdentity(done.was);
      if (!replaced.has(identity) && !added.includes(identity)) {
        replaced.set(identity, done.was);
      }
    }
    rows.push({
      line,
      raw,
      name,
      value: read.value,
      status:
        "added" in done
          ? { kind: "new" }
          : { kind: "updates", name: done.updated },
    });
  }
  const adds = rows.filter(row => row.status.kind === "new").length;
  const updates = rows.filter(row => row.status.kind === "updates").length;
  return {
    rows,
    tokens: set,
    adds,
    updates,
    skipped: rows.length - adds - updates,
    added,
    replaced: [...replaced.values()],
  };
}

/**
 * The site's colours with a paste taken back, on the variables as they are
 * now: the colours it added removed and those it updated as they were, so
 * an edit made since to any other variable stays.
 */
export function unpasted(
  now: SiteTokenSet,
  plan: Pick<PastePlan, "added" | "replaced">
): SiteTokenSet {
  const gone = new Set(plan.added);
  const back = new Map(
    plan.replaced.map(token => [tokenIdentity(token), token])
  );
  let set: SiteTokenSet = {
    ...now,
    tokens: now.tokens.map(token => back.get(tokenIdentity(token)) ?? token),
  };
  // From the end, so each removal leaves the places still to visit as they
  // were.
  for (let at = set.tokens.length - 1; at >= 0; at -= 1) {
    const token = set.tokens[at];
    if (token !== undefined && gone.has(tokenIdentity(token))) {
      set = removeToken(set, at);
    }
  }
  return set;
}

/**
 * The colour a pasted name means, where the kit has one: the same name,
 * capitals aside, else the same code name, so `--yellow-50` copied from a
 * style sheet finds "Yellow 50". Its stored place and the name it shows.
 */
function colourNamed(
  tokens: SiteTokenSet,
  name: string
): { readonly at: number; readonly label: string } | undefined {
  const colours =
    variableGroups(tokens).find(group => group.group === "colours")
      ?.entries ?? [];
  const wanted = name.trim().toLowerCase();
  const code = codeNameOf(name);
  const entry =
    colours.find(each => each.label.toLowerCase() === wanted) ??
    (code === ""
      ? undefined
      : colours.find(each => codeOf(each.row.name) === code));
  return entry === undefined
    ? undefined
    : { at: entry.row.at, label: entry.label };
}

/** A code name without its kind's prefix: `color.yellow-50` is `yellow-50`. */
function codeOf(name: string): string {
  const dot = name.indexOf(".");
  return dot === -1 ? name : name.slice(dot + 1);
}

/**
 * The set with one pasted colour in it: the colour of that name given the
 * value as its light value, else a new colour, named and valued, in the
 * group. Or why it can't be, in words: a name another variable shows, or a
 * value the site's stylesheet wouldn't write.
 */
function pasted(
  tokens: SiteTokenSet,
  name: string,
  value: string,
  group: string | undefined
):
  | {
      readonly tokens: SiteTokenSet;
      /** The name the colour updated shows, and the colour as it was. */
      readonly updated: string;
      readonly was: SiteToken;
    }
  | { readonly tokens: SiteTokenSet; readonly added: string }
  | { readonly issue: string } {
  const existing = colourNamed(tokens, name);
  const was = existing === undefined ? undefined : tokens.tokens[existing.at];
  if (existing !== undefined && was !== undefined) {
    const written = valueWritten(tokens, existing.at, "light", value);
    if ("issue" in written) return { issue: written.issue };
    return { tokens: written.tokens, updated: existing.label, was };
  }
  const made = addVariable(tokens, "colour");
  const issue = variableLabelIssue(made.tokens, made.at, name);
  if (issue !== undefined) return { issue };
  const named = labelNewVariable(made.tokens, made.at, name);
  const written = valueWritten(named, made.at, "light", value);
  if ("issue" in written) return { issue: written.issue };
  const placed = inColourGroup(written.tokens, made.at, group);
  const token = placed.tokens[made.at];
  return token === undefined
    ? { issue: "This color couldn't be added." }
    : { tokens: placed, added: tokenIdentity(token) };
}
