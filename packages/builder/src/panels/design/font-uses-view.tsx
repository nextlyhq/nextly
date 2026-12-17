/**
 * Where one of the site's fonts is used, as the Fonts screen draws it, and
 * the two things that follow from it: what Remove says of a font in use, and
 * the question a font that finishes adding asks.
 *
 * The rules are {@link font-uses}'s; how many places a font variable reaches
 * is the Variables tab's own usage read ({@link variable-usage-view}), so the
 * screen and the Colours rows say the same "Used in N places".
 *
 * @module font-uses-view
 */
import type {
  FontFaceDef,
  NamedClass,
  SiteTextMap,
  SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { toast } from "@nextlyhq/ui";
import * as React from "react";

import { roleStack, type SiteFamily } from "./font-library";
import {
  familyUses,
  followedStyleWords,
  nowYourFontWords,
  type FamilyUses,
} from "./font-uses";
import {
  roleFamilies,
  roleSnapshot,
  withFontRole,
  withRoleSnapshot,
  type FontRole,
} from "./site-font-roles-model";
import { useReachTogether } from "./variable-together-reads";
import {
  variableRemoval,
  variableStatus,
  type VariableReach,
  type VariablesAccess,
} from "./variable-usage";
import { useVariableUsage } from "./variable-usage-view";

/** Where one family is used, and how many places its variables reach. */
export interface FamilyUsesHere {
  readonly uses: FamilyUses;
  /** The places its variables reach together; `undefined` until all are read. */
  readonly reach: VariableReach | undefined;
}

/** A family nothing is known to use. */
const UNUSED: FamilyUsesHere = {
  uses: { roles: [], variables: [], counted: [] },
  reach: undefined,
};

/**
 * Where each of the site's families is used, by its key: the roles and font
 * variables naming it, and their places read through `usage` once for every
 * family together. No places are read without `usage`.
 */
export function useFamiliesUses(
  families: readonly SiteFamily[],
  tokens: SiteTokenSet | undefined,
  usage: VariablesAccess | undefined,
  classes?: readonly NamedClass[]
): (key: string) => FamilyUsesHere {
  const byKey = React.useMemo(
    () =>
      new Map(
        families.map(family => [
          family.key,
          familyUses(family.key, tokens, classes),
        ])
      ),
    [families, tokens, classes]
  );
  const identities = React.useMemo(
    () => [...new Set([...byKey.values()].flatMap(uses => uses.counted))],
    [byKey]
  );
  const reads = useVariableUsage(usage, identities);
  const groups = React.useMemo(
    () => [...byKey.values()].map(uses => uses.counted),
    [byKey]
  );
  // A page naming two of a font's variables is one place.
  const together = useReachTogether(usage, groups, reads.values);
  return (key: string): FamilyUsesHere => {
    const uses = byKey.get(key);
    if (uses === undefined) return UNUSED;
    // Every variable naming it counts, a role's own included.
    const reach =
      uses.counted.length === 0 ? undefined : together(uses.counted);
    return { uses, reach };
  };
}

/**
 * The places a font's variables reach, when any do: "Used in 4 places", the
 * words the Colours rows use, so the Fonts table and they say the same.
 */
export function placesUsed(
  reach: VariableReach | undefined
): string | undefined {
  return variableRemoval(reach) === "in-use"
    ? variableStatus(reach)
    : undefined;
}

/**
 * What a removal says of the font variables that lose the font: each one,
 * with what its text falls back to.
 */
export function FallbackList({
  here,
}: {
  here: FamilyUsesHere;
}): React.JSX.Element | null {
  if (here.uses.variables.length === 0) return null;
  return (
    <>
      <p>These variables will fall back:</p>
      <ul className="nx-fonts__fallbacks">
        {here.uses.variables.map(variable => (
          <li key={variable.identity}>
            {`${variable.label} falls back to “${variable.fallback}”`}
          </li>
        ))}
      </ul>
    </>
  );
}

/** A font that finished adding, waiting for the author to say how to use it. */
export interface Asked {
  readonly family: string;
  /** The catalogue's category, when it came from there. */
  readonly category?: string;
}

/** The answers to "Use <font> for", in their order, with the roles each sets. */
const ANSWERS: readonly (readonly [string, readonly FontRole[]])[] = [
  ["Body", ["body"]],
  ["Headings", ["heading"]],
  ["Both", ["body", "heading"]],
];

/** What the question needs from the host: the site's variables and a writer. */
export interface UseForHost {
  readonly tokens: SiteTokenSet | undefined;
  /** The site's faces, `undefined` while unread. */
  readonly faces: readonly FontFaceDef[] | undefined;
  readonly codeFaces: readonly FontFaceDef[];
  /** A role that may not change the design is never asked. */
  readonly readOnly: boolean;
  /** Absent, or while the variables are unread, nothing is asked. */
  readonly onTokensChange: ((tokens: SiteTokenSet) => void) | undefined;
  /** The Site text rows the site's code supplies, which a role change keeps. */
  readonly suppliedText: SiteTextMap | undefined;
  /** The site's classes, where the text styles rows follow are. */
  readonly classes?: readonly NamedClass[] | undefined;
  /**
   * Told once a role is chosen, so the upload editor the question sits in
   * closes: open, it holds the toast's Undo and the canvas out of reach.
   */
  readonly onChosen?: () => void;
}

/** A toast's description saying what a role choice left as it is, if anything. */
function keptDescription(kept: readonly string[]): { description?: string } {
  return kept.length === 0 ? {} : { description: kept.join(" ") };
}

/**
 * The question a font that finished adding asks, and its answers. Body,
 * Headings or Both sets the site's font at once and says so in a toast whose
 * Undo puts back the roles as they were, onto the variables as they are by
 * then; Not now asks nothing more.
 */
export function useUseFor(host: UseForHost): {
  readonly asked: Asked | null;
  /**
   * What a role chosen now leaves as it is: the rows following a text style,
   * which keep its font. Said beside the question.
   */
  readonly kept: readonly string[];
  readonly ask: (family: string, category?: string) => void;
  readonly answer: (roles: readonly FontRole[] | null) => void;
  /** Stop asking about a family once it is removed: it has no faces now. */
  readonly dismiss: (family: string) => void;
} {
  const [asked, setAsked] = React.useState<Asked | null>(null);
  // The toast whose Undo builds on this screen's copy of the variables. It
  // goes when the screen does: past that, the copy no longer follows edits
  // made elsewhere, and an Undo would write them away.
  const offered = React.useRef<string | number | undefined>(undefined);
  React.useEffect(
    () => () => {
      if (offered.current !== undefined) toast.dismiss(offered.current);
    },
    []
  );
  // The variables as last drawn, so an Undo pressed later builds on them.
  const latest = React.useRef(host.tokens);
  latest.current = host.tokens;
  const onTokensChange = host.readOnly ? undefined : host.onTokensChange;
  const ask = (family: string, category?: string): void => {
    if (onTokensChange === undefined || host.tokens === undefined) return;
    setAsked(category === undefined ? { family } : { family, category });
  };
  const answer = (roles: readonly FontRole[] | null): void => {
    const now = latest.current;
    setAsked(null);
    if (roles === null || asked === null || now === undefined) return;
    if (onTokensChange === undefined) return;
    const stack =
      roleFamilies(host.faces ?? [], host.codeFaces).find(
        each => each.family.toLowerCase() === asked.family.toLowerCase()
      )?.stack ?? roleStack(asked.family, asked.category);
    // Each role as it was, its variable whole and its rows' fonts, so Undo
    // puts back exactly these and nothing changed since.
    const before = roles.map(role => roleSnapshot(now, role));
    const set = roles.reduce(
      (tokens, role) => withFontRole(tokens, role, stack, host.suppliedText),
      now
    );
    onTokensChange(set);
    host.onChosen?.();
    offered.current = toast.success(nowYourFontWords(asked.family, roles), {
      // Said again once chosen, of the roles chosen: the question is gone.
      ...keptDescription(followedStyleWords(now, roles, host.classes)),
      action: {
        label: "Undo",
        onClick: () => {
          onTokensChange(
            before.reduce(
              (tokens, snapshot) =>
                withRoleSnapshot(tokens, snapshot, host.suppliedText),
              latest.current ?? set
            )
          );
        },
      },
    });
  };
  const dismiss = (family: string): void => {
    setAsked(current =>
      current !== null && current.family.toLowerCase() === family.toLowerCase()
        ? null
        : current
    );
  };
  const kept = React.useMemo(
    () =>
      asked === null || host.tokens === undefined
        ? []
        : followedStyleWords(host.tokens, ["body", "heading"], host.classes),
    [asked, host.tokens, host.classes]
  );
  return { asked, kept, ask, answer, dismiss };
}

/**
 * "Use <font> for: Body / Headings / Both / Not now", in place, while a font
 * that finished adding waits for an answer, with what a choice leaves as it
 * is; nothing otherwise.
 */
export function UseForQuestion({
  asked,
  kept = [],
  onAnswer,
}: {
  asked: Asked | null;
  /** The rows following a text style, which keep its font, in words. */
  kept?: readonly string[];
  onAnswer: (roles: readonly FontRole[] | null) => void;
}): React.JSX.Element | null {
  const id = React.useId();
  if (asked === null) return null;
  const { family } = asked;
  return (
    <div className="nx-fonts-use" role="group" aria-labelledby={id}>
      <p className="nx-fonts-use__ask" id={id}>
        {`Use ${family} for:`}
      </p>
      <div className="nx-fonts-use__answers">
        {ANSWERS.map(([words, roles]) => (
          <button
            key={words}
            type="button"
            className="nx-vars__link"
            onClick={() => onAnswer(roles)}
          >
            {words}
          </button>
        ))}
        <button
          type="button"
          className="nx-vars__link"
          onClick={() => onAnswer(null)}
        >
          Not now
        </button>
      </div>
      {kept.map(words => (
        <p key={words} className="nx-fonts-use__kept">
          {words}
        </p>
      ))}
    </div>
  );
}
