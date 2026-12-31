"use client";

/**
 * The starter spacing steps and corner sizes in the Design panel: the empty
 * Radius group's add, which says what the host's starter values would bring
 * to a site that has none before it adds them, and the built-in variables
 * listed only while used.
 *
 * The values are the host's: the panel is handed them (`starter` on the
 * panel), so a host with none shows no button. They are added as the site's
 * own variables, in one change, so one Undo takes them all back.
 *
 * @module starter-values
 */
import {
  customPropertiesReferenced,
  resolveTokenPrefix,
  tokenCustomProperty,
  tokenDisplayLabel,
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { Button, Checkbox, Label, Popover, PopoverTrigger } from "@nextlyhq/ui";
import { Plus } from "lucide-react";
import * as React from "react";

import { STARTER_VALUE_WORDS } from "../../glossary/editor-words";

import {
  lengthFamilyOf,
  variableGroups,
  type VariableEntry,
} from "./tokens-studio";
import {
  applyImport,
  type ConflictChoice,
  type ImportOptions,
  type ImportPlan,
  type ImportResult,
} from "./tokens-transfer";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";
import {
  usageState,
  type UsageState,
  type VariablesAccess,
} from "./variable-usage";
import type { VariableUsageHere } from "./variable-usage-view";
import { GroupCard } from "./variables-transfer-colours";

/**
 * Built-in variables the panel lists only while something uses them: a
 * new site's spacing steps replace `space.4`, which stays written so every
 * page naming it (the Pricing starter's) draws as before.
 */
const LISTED_WHILE_USED: ReadonlySet<string> = new Set(["space.4"]);

/**
 * The groups without the built-in variables listed only while used, where
 * nothing uses them: counted unused and not on the open page. The rule the
 * built-in colours a site hides are read by, so a variable whose count is
 * still being read, or can't be read, stays listed.
 */
export function listedWhileUsed<
  G extends { readonly entries: readonly VariableEntry[] },
>(
  groups: readonly G[],
  stateOf: (identity: string) => UsageState,
  onPage: ReadonlySet<string> | undefined,
  /** The row whose editor is open, which stays until the editor closes. */
  open: string | null = null
): G[] {
  const unlisted = (entry: VariableEntry): boolean =>
    entry.row.key !== open &&
    LISTED_WHILE_USED.has(entry.row.identity) &&
    stateOf(entry.row.identity) === "unused" &&
    onPage?.has(entry.row.identity) !== true;
  return groups.map(group =>
    group.entries.some(unlisted)
      ? { ...group, entries: group.entries.filter(entry => !unlisted(entry)) }
      : group
  );
}

/**
 * {@link listedWhileUsed} over the panel's counts, kept while neither the
 * groups, the counts nor the page's uses change.
 */
function useListedWhileUsed<
  G extends { readonly entries: readonly VariableEntry[] },
>(
  groups: readonly G[],
  usage: VariableUsageHere | undefined,
  onPage: ReadonlySet<string> | undefined,
  open: string | null
): G[] {
  return React.useMemo(
    () =>
      listedWhileUsed(
        groups,
        identity => usageState(usage?.reachOf(identity)),
        onPage,
        open
      ),
    [groups, usage, onPage, open]
  );
}

/** A name compared as an author reads it. */
const plain = (text: string): string => text.trim().toLowerCase();

/** What adding the starter values would do, worked out before it is done. */
export interface StarterPlan {
  /** The set with them in. */
  readonly tokens: SiteTokenSet;
  /** The values added. */
  readonly added: readonly SiteToken[];
  /** The values left out, the site having one of that name already. */
  readonly skipped: readonly SiteToken[];
}

/**
 * The set with the starter values added after the site's own, with the ones
 * added and the ones skipped. A value is skipped where the site already
 * writes its CSS variable (under its code name or one spelled the same in
 * CSS), or already shows a value of the same kind (spacing, radius) under
 * its name: nothing the author has is renamed, changed or moved, and the
 * stored order is left as it is.
 */
export function addStarterValues(
  tokens: SiteTokenSet | undefined,
  starter: readonly SiteToken[]
): StarterPlan {
  const base = tokens ?? { tokens: [] };
  // By the CSS variable each writes, as the engine names it: `space-m` and
  // `space.m` both write `--…space-m`, and the site refuses two of one name.
  const written = (token: SiteToken): string =>
    tokenCustomProperty(tokenIdentity(token), "");
  const identities = new Set(base.tokens.map(written));
  const shown = new Set(
    base.tokens.map(
      token =>
        `${lengthFamilyOf(token) ?? ""}:${plain(tokenDisplayLabel(token))}`
    )
  );
  const taken = (token: SiteToken): boolean =>
    identities.has(written(token)) ||
    shown.has(
      `${lengthFamilyOf(token) ?? ""}:${plain(tokenDisplayLabel(token))}`
    );
  const added = starter.filter(token => !taken(token));
  return {
    tokens: {
      ...base,
      tokens: [...base.tokens, ...added.map(token => ({ ...token }))],
    },
    added,
    skipped: starter.filter(taken),
  };
}

/** What the add needs from the panel, where the host gave values. */
export interface StarterValuesHost {
  /** What adding them would do to the site's variables as they are now. */
  readonly plan: () => StarterPlan;
  /** Add the starter values to the site's variables now, as one change. */
  readonly onAdd: () => void;
}

/** The panel's add, or null where the host gave no values. */
export const StarterValues: React.Context<StarterValuesHost | null> =
  React.createContext<StarterValuesHost | null>(null);

/**
 * "Add the starter spacing and radius", in the Radius group while it is
 * empty and the author may edit the design. Drawn as the add rows are. It
 * opens what would be added beside the panel, and nothing is added before
 * that is confirmed.
 */
export function StarterValuesAdd({
  group,
  shown,
  readOnly,
}: {
  group: string;
  /** Whether the group's list shows its empty line: open, empty, unsearched. */
  shown: boolean;
  readOnly: boolean;
}): React.JSX.Element | null {
  const host = React.useContext(StarterValues);
  const [open, setOpen] = React.useState(false);
  const row = React.useRef<HTMLButtonElement>(null);
  if (host === null || readOnly || !shown || group !== "radius") return null;
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <BesidePanelAnchor row={row} />
      <PopoverTrigger asChild>
        <button ref={row} type="button" className="nx-vars__add-row">
          <Plus aria-hidden="true" size={14} />
          {STARTER_VALUE_WORDS.add}
        </button>
      </PopoverTrigger>
      <BesidePanelContent
        className="nx-vars-editor"
        aria-label={STARTER_VALUE_WORDS.add}
      >
        <StarterSummary
          plan={host.plan()}
          onCancel={() => setOpen(false)}
          onAdd={() => {
            setOpen(false);
            host.onAdd();
          }}
        />
      </BesidePanelContent>
    </Popover>
  );
}

/**
 * What adding the starter values would do: each group they go in with their
 * names, and the ones left out because the site has a value of that name.
 */
function StarterSummary({
  plan,
  onCancel,
  onAdd,
}: {
  plan: StarterPlan;
  onCancel: () => void;
  onAdd: () => void;
}): React.JSX.Element {
  // By the group the panel lists each in, as the import's summary does.
  const groups = new Map<string, string[]>();
  for (const { heading, entries } of variableGroups({
    tokens: [...plan.added],
  })) {
    for (const entry of entries) {
      const title = plan.added[entry.row.at]?.group ?? heading;
      groups.set(title, [...(groups.get(title) ?? []), entry.label]);
    }
  }
  return (
    <div className="nx-vars-editor__body">
      <p className="nx-vars-editor__label">{STARTER_VALUE_WORDS.add}</p>
      <ul className="nx-vars-import__groups">
        {[...groups].map(([title, names]) => (
          <GroupCard key={title} title={title} names={names} />
        ))}
      </ul>
      {plan.skipped.length === 0 ? null : (
        <section className="nx-vars-import__section">
          <h3>{STARTER_VALUE_WORDS.skipped}</h3>
          <p className="nx-vars-import__names">
            {plan.skipped.map(tokenDisplayLabel).join(", ")}
          </p>
        </section>
      )}
      <div className="nx-vars-editor__actions">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          {STARTER_VALUE_WORDS.cancel}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={plan.added.length === 0}
          onClick={onAdd}
        >
          {STARTER_VALUE_WORDS.addCount(plan.added.length)}
        </Button>
      </div>
    </div>
  );
}

/**
 * The add for a panel: its starter values added to the variables as they are
 * now, in one `onChange`. Null where the host gave none.
 */
function useStarterValuesHost(
  starter: readonly SiteToken[] | undefined,
  currentTokens: () => SiteTokenSet | undefined,
  onChange: (tokens: SiteTokenSet) => void
): StarterValuesHost | null {
  return React.useMemo(
    () =>
      starter === undefined || starter.length === 0
        ? null
        : {
            plan: () => addStarterValues(currentTokens(), starter),
            onAdd: () => {
              // Worked out again on the variables as they are by now.
              const next = addStarterValues(currentTokens(), starter);
              if (next.added.length > 0) onChange(next.tokens);
            },
          },
    [starter, currentTokens, onChange]
  );
}

/** The host's starter values, and its reads of how widely each is used. */
export interface StarterValuesSource {
  readonly values: readonly SiteToken[];
  /** Absent: their use can't be read, so an import never offers to drop them. */
  readonly usage?: VariablesAccess | undefined;
  /**
   * The variables the open page uses now, read from the editor's document,
   * so a use not yet saved (and so not counted) holds them too. Absent: no
   * page is open.
   */
  readonly onPage?: (() => ReadonlySet<string>) | undefined;
}

/**
 * Whether the site holds every starter value as the host gave it: the same
 * code name, name, value, group and use, nothing renamed, changed or removed.
 */
function startersUnchanged(
  tokens: SiteTokenSet,
  starter: readonly SiteToken[]
): boolean {
  const held = new Map(
    tokens.tokens.map(token => [tokenIdentity(token), token])
  );
  return starter.every(value => {
    const mine = held.get(tokenIdentity(value));
    return (
      mine !== undefined &&
      tokenDisplayLabel(mine) === tokenDisplayLabel(value) &&
      mine.values.light === value.values.light &&
      mine.values.dark === value.values.dark &&
      mine.group === value.group &&
      mine.purpose === value.purpose
    );
  });
}

/** Whether a file brings spacing or radius values of its own. */
function bringsSpacingOrRadius(
  incoming: readonly SiteToken[],
  starter: readonly SiteToken[]
): boolean {
  const starters = new Set(starter.map(tokenIdentity));
  return incoming.some(token => {
    const family = lengthFamilyOf(token);
    return (
      (family === "spacing" || family === "radius") &&
      !starters.has(tokenIdentity(token))
    );
  });
}

/**
 * Whether an import of `incoming` into `tokens` offers to remove the
 * starter values: the file brings spacing or radius of its own, and the
 * site still holds every starter value unchanged, and nothing uses any of
 * them, as the host counts it whole and on the open page as it is now.
 * Read when the preview opens.
 */
export async function offersStarterRemoval(
  incoming: readonly SiteToken[],
  tokens: SiteTokenSet,
  starter: StarterValuesSource | undefined,
  signal: AbortSignal
): Promise<boolean> {
  if (starter === undefined || starter.usage === undefined) return false;
  if (!bringsSpacingOrRadius(incoming, starter.values)) return false;
  if (!startersUnchanged(tokens, starter.values)) return false;
  const ids = starter.values.map(tokenIdentity);
  // The open page's uses, saved or not: the counts know only the saved.
  const onPage = starter.onPage?.();
  if (ids.some(id => onPage?.has(id) === true)) return false;
  // A read that takes too long makes no offer, rather than holding the
  // preview back.
  const gaveUp = new AbortController();
  signal.addEventListener("abort", () => gaveUp.abort(), { once: true });
  const timer = setTimeout(() => gaveUp.abort(), USAGE_READ_MS);
  try {
    const read = await Promise.race([
      starter.usage.usage(ids, gaveUp.signal),
      new Promise<never>((_, reject) => {
        gaveUp.signal.addEventListener(
          "abort",
          () => reject(new Error("abort")),
          {
            once: true,
          }
        );
      }),
    ]);
    // A block type's own defaults count here, as the site's removal check
    // counts them, though the listing leaves them out.
    return ids.every(id => {
      const reach = read.variables.get(id);
      return (
        usageState(reach) === "unused" && reach?.blockDefaults.length === 0
      );
    });
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** How long the import preview waits for the starter values' use. */
const USAGE_READ_MS = 3_000;

/**
 * The set without the starter values an import was told to remove: only
 * those still exactly as the host gave them, so a value the import itself
 * changed stays. The stored order loses them too.
 */
function withoutStarters(
  tokens: SiteTokenSet,
  starter: readonly SiteToken[]
): SiteTokenSet {
  const kept = new Map(starter.map(token => [tokenIdentity(token), token]));
  const removed = new Set(
    tokens.tokens
      .filter(token => {
        const value = kept.get(tokenIdentity(token));
        return (
          value !== undefined && startersUnchanged({ tokens: [token] }, [value])
        );
      })
      .map(tokenIdentity)
  );
  return {
    ...tokens,
    tokens: tokens.tokens.filter(token => !removed.has(tokenIdentity(token))),
    ...(tokens.order === undefined
      ? {}
      : { order: tokens.order.filter(id => !removed.has(id)) }),
  };
}

/** A plan an import can be applied from. */
type ReadyPlan = Extract<ImportPlan, { ok: true }>;

/**
 * The starter values an import of `plan` may remove from `into`: those the
 * site holds as the host gave them that the file neither brings nor names,
 * nor the site's own values name. One the file brings is the file's to
 * settle, as a conflict or an update; one it names (a text style's
 * `$token`, a `var()`) must be there for the file's to arrive.
 */
function removableStarters(
  into: SiteTokenSet,
  plan: ReadyPlan,
  starter: readonly SiteToken[]
): SiteToken[] {
  const brought = new Set(plan.incoming.map(tokenIdentity));
  return stillRemovable(
    { tokens: { ...into, tokens: [...into.tokens, ...plan.incoming] } },
    starter.filter(
      value =>
        !brought.has(tokenIdentity(value)) && startersUnchanged(into, [value])
    ),
    plan.extras
  );
}

/**
 * Those of `removable` nothing in `applied` or `incoming` names, beside
 * them, by {@link withoutStartersIf}'s rule: judged with them in, whatever
 * it keeps is named.
 */
function stillRemovable(
  applied: { readonly tokens: SiteTokenSet },
  removable: readonly SiteToken[],
  incoming: unknown
): SiteToken[] {
  const ids = new Set(removable.map(tokenIdentity));
  const judged = withoutStartersIf(
    {
      ...applied,
      tokens: {
        ...applied.tokens,
        tokens: [
          ...applied.tokens.tokens.filter(
            token => !ids.has(tokenIdentity(token))
          ),
          ...removable,
        ],
      },
    },
    true,
    { values: removable },
    incoming
  );
  const left = new Set(judged.tokens.tokens.map(tokenIdentity));
  return removable.filter(value => !left.has(tokenIdentity(value)));
}

/**
 * The import planned again against the site without the starter values it
 * may remove, for the preview while the offer is ticked. Planned against the
 * whole site, a kit's own value under a starter's name (its "M" as
 * `spacing.m`) is a name used twice, though the starter "M" goes with the
 * same change.
 */
export function planWithoutStarters(
  planned: ReadyPlan,
  into: SiteTokenSet,
  starter: readonly SiteToken[],
  plan: (into: SiteTokenSet) => ImportPlan
): ImportPlan {
  return plan(withoutStarters(into, removableStarters(into, planned, starter)));
}

/**
 * A ticked import: `plan` ({@link planWithoutStarters}) applied to the site
 * as it is now without the starter values it may remove, so their names are
 * free for the file's. A starter value anything the import leaves names is
 * kept, where it was: the import is applied again with it in place, and a
 * name it then shares with the file's is refused as any other.
 */
export function applyWithoutStarters(
  plan: ReadyPlan,
  into: SiteTokenSet,
  choices: ReadonlyMap<string, ConflictChoice>,
  options: ImportOptions,
  starter: readonly SiteToken[]
): ImportResult {
  let removable = removableStarters(into, plan, starter);
  for (;;) {
    const applied = applyImport(
      plan,
      withoutStarters(into, removable),
      choices,
      options
    );
    if (!applied.ok) return applied;
    const gone = stillRemovable(applied, removable, plan.extras);
    if (gone.length === removable.length) return applied;
    removable = gone;
  }
}

/**
 * The import preview's offer, unticked until the author ticks it: remove
 * the starter spacing steps and corners, which the file's own replace.
 */
export function StarterRemovalOffer({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}): React.JSX.Element {
  const id = React.useId();
  const note = React.useId();
  return (
    <section className="nx-vars-import__section">
      <h3>{STARTER_VALUE_WORDS.startersHeading}</h3>
      <div className="nx-vars-import__offer">
        <Checkbox
          id={id}
          checked={checked}
          aria-describedby={note}
          onCheckedChange={next => onChange(next === true)}
        />
        <div>
          <Label htmlFor={id}>{STARTER_VALUE_WORDS.removeOnImport}</Label>
          <p id={note} className="nx-vars-import__offer-note">
            {STARTER_VALUE_WORDS.removeOnImportNote}
          </p>
        </div>
      </div>
    </section>
  );
}

/**
 * An applied import's set without the starter values, where the author
 * ticked the preview's offer and it was made; as it was otherwise.
 */
export function withoutStartersIf<T extends { readonly tokens: SiteTokenSet }>(
  applied: T,
  ticked: boolean,
  starter: StarterValuesSource | undefined,
  /**
   * What else the file brings that may name a variable, beyond what the
   * applied set holds as plain data: its text styles, which the applied
   * result carries only as an edit to make.
   */
  incoming?: unknown
): T {
  if (!ticked || starter === undefined) return applied;
  // Only the starter values still as the host gave them may go; any the
  // rest of the import names stays, and so does whatever a kept one names.
  let removable = new Set(
    starter.values
      .filter(value => startersUnchanged(applied.tokens, [value]))
      .map(tokenIdentity)
  );
  for (;;) {
    const named = namedByTheRest({ applied, incoming }, removable);
    const next = new Set([...removable].filter(id => !named(id)));
    if (next.size === removable.size) break;
    removable = next;
  }
  return {
    ...applied,
    tokens: withoutStarters(
      applied.tokens,
      starter.values.filter(token => removable.has(tokenIdentity(token)))
    ),
  };
}

/**
 * Whether anything an import leaves, beside the starter values it would
 * remove, names a variable: a text style or a Default text row by its
 * `$token`, or any value through `var()`, read by the engine's own parser
 * so an escaped spelling counts as the server counts it.
 */
function namedByTheRest(
  {
    applied,
    incoming,
  }: {
    readonly applied: { readonly tokens: SiteTokenSet };
    readonly incoming: unknown;
  },
  removable: ReadonlySet<string>
): (identity: string) => boolean {
  const { prefix } = resolveTokenPrefix(applied.tokens.prefix);
  // The stored order lists identities, and names nothing a page reads.
  const { order: _order, ...set } = applied.tokens;
  const tokens = new Set<string>();
  const properties = new Set<string>();
  collectReferences(
    {
      ...applied,
      tokens: {
        ...set,
        tokens: set.tokens.filter(
          token => !removable.has(tokenIdentity(token))
        ),
      },
      incoming,
    },
    tokens,
    properties
  );
  return identity =>
    tokens.has(identity) ||
    properties.has(tokenCustomProperty(identity, prefix));
}

/** Every `$token` named, and every custom property read, under `value`. */
function collectReferences(
  value: unknown,
  tokens: Set<string>,
  properties: Set<string>
): void {
  if (typeof value === "string") {
    for (const name of customPropertiesReferenced(value) ?? []) {
      properties.add(name);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectReferences(item, tokens, properties);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (key === "$token" && typeof item === "string") tokens.add(item);
    else collectReferences(item, tokens, properties);
  }
}

/** What the variables view hands its rows for the starter values. */
export interface StarterViewInputs {
  /** The host's starter values; absent, no add is offered. */
  readonly starter: readonly SiteToken[] | undefined;
  /** The variables the open page uses, which are listed whatever the count. */
  readonly usedOnPage: ReadonlySet<string> | undefined;
  readonly currentTokens: () => SiteTokenSet | undefined;
  readonly onChange: (tokens: SiteTokenSet) => void;
}

/**
 * What the variables view takes from the starter values: its groups
 * without the built-ins listed only while used ({@link useListedWhileUsed}),
 * and the add ({@link useStarterValuesHost}).
 */
export function useStarterView<
  G extends { readonly entries: readonly VariableEntry[] },
>(
  view: StarterViewInputs & {
    matched: readonly G[];
    usage: VariableUsageHere | undefined;
    /** The row whose editor is open. */
    open: string | null;
  }
): { listed: G[]; starter: StarterValuesHost | null } {
  return {
    listed: useListedWhileUsed(
      view.matched,
      view.usage,
      view.usedOnPage,
      view.open
    ),
    starter: useStarterValuesHost(
      view.starter,
      view.currentTokens,
      view.onChange
    ),
  };
}
