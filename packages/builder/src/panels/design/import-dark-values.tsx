"use client";

/**
 * The dark values a colour keeps when an import changes its light value from
 * a file that has none: the import preview's offer to remove them with the
 * import, and the plan with them removed.
 *
 * An import never removes what a file leaves out (`laidOnto` keeps the site's
 * dark value), so a light-only palette laid over a site with dark values
 * leaves each changed colour's old dark value beside a light value it was
 * never paired with: a half-dark mode no one chose. The preview's Dark row
 * says so (`conflictFields`), and this offer, unticked until the author ticks
 * it, as the starter spacing offer is, takes those dark values out. Without
 * one, dark mode uses the light value.
 *
 * @module import-dark-values
 */
import {
  tokenDisplayLabel,
  tokenIdentity,
  type SiteToken,
} from "@nextlyhq/blocks-engine";
import { Checkbox, Label } from "@nextlyhq/ui";
import * as React from "react";

import { DARK_VALUE_WORDS } from "../../glossary/editor-words";

import type { ImportPlan } from "./tokens-transfer";
import type { ConflictField } from "./tokens-transfer-conflicts";

type ReadyPlan = Extract<ImportPlan, { ok: true }>;

/** The conflicts whose colour would keep a dark value the file lacks. */
function keepingDark(plan: ReadyPlan): ReadyPlan["conflicts"] {
  return plan.conflicts.filter(conflict =>
    conflict.fields.some(field => field.keptDark === true)
  );
}

/**
 * Whether the preview offers to remove the dark values a changed colour
 * would keep: the files state no dark value for any colour, so they bring no
 * dark mode of their own, and at least one colour they change has one here.
 */
export function offersDarkRemoval(plan: ReadyPlan): boolean {
  return !plan.darkInFile && keepingDark(plan).length > 0;
}

/**
 * The plan with the offer ticked: each colour that would keep this site's
 * dark value is taken with its light value alone, and its Dark row says
 * "none". A colour the author keeps as this site has it is not taken, so it
 * keeps its dark value with the rest of it; `applyImport` decides that from
 * the choices, as it does for every conflict.
 */
export function withoutKeptDarks(plan: ReadyPlan): ReadyPlan {
  const kept = new Set(keepingDark(plan).map(conflict => conflict.identity));
  if (kept.size === 0) return plan;
  const lightOnly = (token: SiteToken, identity: string): SiteToken =>
    kept.has(identity)
      ? { ...token, values: { light: token.values.light } }
      : token;
  const dropped = (field: ConflictField): ConflictField =>
    field.keptDark === true
      ? { field: field.field, mine: field.mine, imported: "none" }
      : field;
  return {
    ...plan,
    incoming: plan.incoming.map(token =>
      lightOnly(token, tokenIdentity(token))
    ),
    conflicts: plan.conflicts.map(conflict =>
      kept.has(conflict.identity)
        ? {
            ...conflict,
            imported: lightOnly(conflict.imported, conflict.identity),
            fields: conflict.fields.map(dropped),
          }
        : conflict
    ),
  };
}

/**
 * The import preview's offer, unticked until the author ticks it, naming the
 * colours whose dark values would go.
 */
function DarkRemovalOffer({
  plan,
  checked,
  onChange,
}: {
  /** The plan as the files read, before the offer is ticked. */
  plan: ReadyPlan;
  checked: boolean;
  onChange: (checked: boolean) => void;
}): React.JSX.Element {
  const id = React.useId();
  const note = React.useId();
  const names = keepingDark(plan).map(conflict =>
    tokenDisplayLabel(conflict.mine)
  );
  return (
    <section className="nx-vars-import__section">
      <h3>{DARK_VALUE_WORDS.heading}</h3>
      <div className="nx-vars-import__offer">
        <Checkbox
          id={id}
          checked={checked}
          aria-describedby={note}
          onCheckedChange={next => onChange(next === true)}
        />
        <div>
          <Label htmlFor={id}>{DARK_VALUE_WORDS.removeOnImport}</Label>
          <p id={note} className="nx-vars-import__offer-note">
            {DARK_VALUE_WORDS.removeOnImportNote(names)}
          </p>
        </div>
      </div>
    </section>
  );
}

/**
 * The preview's dark-value offer and the plan it shows: `withoutStarters`
 * where the starter values' offer is ticked, else `whole`, and that without
 * the dark values a changed colour would keep once this offer is ticked.
 * The offer is made from `whole`, the plan as the files read, so the
 * starter values' offer does not change whether it is made. `offer` is
 * nothing where it isn't.
 */
export function useDarkRemoval(
  whole: ReadyPlan,
  withoutStarters: ReadyPlan | undefined
): {
  plan: ReadyPlan;
  /** What applying takes of a plan: without the kept dark values if ticked. */
  taken: (ready: ReadyPlan) => ReadyPlan;
  offer: React.ReactNode;
} {
  const read = withoutStarters ?? whole;
  // Unticked until the author says: removing is never the default.
  const [ticked, setTicked] = React.useState(false);
  const offered = offersDarkRemoval(whole);
  const taken = (ready: ReadyPlan): ReadyPlan =>
    offered && ticked ? withoutKeptDarks(ready) : ready;
  return {
    plan: taken(read),
    taken,
    offer: offered ? (
      <DarkRemovalOffer plan={whole} checked={ticked} onChange={setTicked} />
    ) : null,
  };
}
