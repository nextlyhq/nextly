"use client";

/**
 * The starter spacing steps and corner sizes in the Design panel: the empty
 * Radius group's one-click add, which puts the host's starter values into a
 * site that has none, and the built-in variables listed only while used.
 *
 * The values are the host's: the panel is handed them (`starter` on the
 * panel), so a host with none shows no button. They are added as the site's
 * own variables, in one change, so one Undo takes them all back.
 *
 * @module starter-values
 */
import {
  tokenDisplayLabel,
  tokenIdentity,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { Plus } from "lucide-react";
import * as React from "react";

import { STARTER_VALUE_WORDS } from "../../editor-words";

import { lengthFamilyOf, type VariableEntry } from "./tokens-studio";
import { usageState, type UsageState } from "./variable-usage";
import type { VariableUsageHere } from "./variable-usage-view";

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
  onPage: ReadonlySet<string> | undefined
): G[] {
  const unlisted = (entry: VariableEntry): boolean =>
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
export function useListedWhileUsed<
  G extends { readonly entries: readonly VariableEntry[] },
>(
  groups: readonly G[],
  usage: VariableUsageHere | undefined,
  onPage: ReadonlySet<string> | undefined
): G[] {
  return React.useMemo(
    () =>
      listedWhileUsed(
        groups,
        identity => usageState(usage?.reachOf(identity)),
        onPage
      ),
    [groups, usage, onPage]
  );
}

/** A name compared as an author reads it. */
const plain = (text: string): string => text.trim().toLowerCase();

/**
 * The set with the starter values added after the site's own, and how many
 * were added. A value is skipped where the site already uses its code name,
 * or already shows a value of the same kind (spacing, radius) under its
 * name: nothing the author has is renamed, changed or moved, and the stored
 * order is left as it is.
 */
export function addStarterValues(
  tokens: SiteTokenSet | undefined,
  starter: readonly SiteToken[]
): { tokens: SiteTokenSet; added: number } {
  const base = tokens ?? { tokens: [] };
  const identities = new Set(base.tokens.map(tokenIdentity));
  const shown = new Set(
    base.tokens.map(
      token => `${lengthFamilyOf(token) ?? ""}:${plain(tokenDisplayLabel(token))}`
    )
  );
  const added = starter.filter(
    token =>
      !identities.has(tokenIdentity(token)) &&
      !shown.has(
        `${lengthFamilyOf(token) ?? ""}:${plain(tokenDisplayLabel(token))}`
      )
  );
  return {
    tokens: {
      ...base,
      tokens: [...base.tokens, ...added.map(token => ({ ...token }))],
    },
    added: added.length,
  };
}

/** What the one-click add needs from the panel, where the host gave values. */
export interface StarterValuesHost {
  /** Add the starter values to the site's variables now, as one change. */
  readonly onAdd: () => void;
}

/** The panel's one-click add, or null where the host gave no values. */
export const StarterValues: React.Context<StarterValuesHost | null> =
  React.createContext<StarterValuesHost | null>(null);

/**
 * "Add the starter spacing and radius", in the Radius group while it is
 * empty and the author may edit the design. Drawn as the add rows are.
 */
export function StarterValuesAdd({
  group,
  empty,
  readOnly,
}: {
  group: string;
  empty: boolean;
  readOnly: boolean;
}): React.JSX.Element | null {
  const host = React.useContext(StarterValues);
  if (host === null || readOnly || !empty || group !== "radius") return null;
  return (
    <button type="button" className="nx-vars__add-row" onClick={host.onAdd}>
      <Plus aria-hidden="true" size={14} />
      {STARTER_VALUE_WORDS.add}
    </button>
  );
}

/**
 * The one-click add for a panel: its starter values added to the variables
 * as they are now, in one `onChange`. Null where the host gave none.
 */
export function useStarterValuesHost(
  starter: readonly SiteToken[] | undefined,
  currentTokens: () => SiteTokenSet | undefined,
  onChange: (tokens: SiteTokenSet) => void
): StarterValuesHost | null {
  return React.useMemo(
    () =>
      starter === undefined || starter.length === 0
        ? null
        : {
            onAdd: () => {
              const next = addStarterValues(currentTokens(), starter);
              if (next.added > 0) onChange(next.tokens);
            },
          },
    [starter, currentTokens, onChange]
  );
}
