/**
 * How a value other than a colour is moved in the Design panel's lists, and
 * the one order every picker lists variables in: both read the site's stored
 * order through the rule the lists are drawn with (`variableGroups`), so a
 * picker, a Move item and a list cannot disagree. Kept apart from
 * `tokens-studio` so that file stays within the size its folder allows.
 *
 * @module tokens-studio-order
 */
import {
  orderWithMove,
  type OrderMove,
  type SiteTokenSet,
  type TokenMode,
} from "@nextlyhq/blocks-engine";

import { inColourGroup } from "./colour-groups";
import {
  SPACING_STEPS_GROUP,
  isSpacingStep,
  lengthFamilyOf,
  variableGroups,
} from "./tokens-studio";
import { isSiteDefaultWidth } from "./widths";

/**
 * Every variable's identity in the order Design lists them, group by group,
 * a type size's line height right after it: the one order pickers list in.
 */
export function listedOrder(
  tokens: SiteTokenSet | undefined,
  mode: TokenMode = "light"
): string[] {
  return variableGroups(tokens, mode).flatMap(group =>
    group.entries.flatMap(entry => [
      entry.row.identity,
      ...(entry.lineHeight === undefined ? [] : [entry.lineHeight.identity]),
    ])
  );
}

/** The list a value (not a colour) moves within, by identity, in order. */
export function variableList(tokens: SiteTokenSet, identity: string): string[] {
  for (const group of variableGroups(tokens)) {
    const entry = group.entries.find(e => e.row.identity === identity);
    if (group.group === "colours" || entry === undefined) continue;
    // Content width stays first in Widths: it moves nowhere, and the others
    // move among themselves.
    if (group.group === "content") {
      return isSiteDefaultWidth(entry.row)
        ? []
        : group.entries
            .filter(e => !isSiteDefaultWidth(e.row))
            .map(e => e.row.identity);
    }
    // A Spacing step moves among the steps, any other spacing among the rest.
    const step = group.group === "spacing" && isSpacingStep(tokens, entry);
    return group.entries
      .filter(
        e => group.group !== "spacing" || isSpacingStep(tokens, e) === step
      )
      .map(e => e.row.identity);
  }
  return [];
}

/**
 * The set with a value moved in its list, or `undefined` where nothing
 * moves. Only the stored order changes: no code name, value or CSS.
 */
export function moveVariable(
  tokens: SiteTokenSet,
  identity: string,
  move: OrderMove
): SiteTokenSet | undefined {
  const order = orderWithMove(
    tokens.order,
    variableList(tokens, identity),
    identity,
    move
  );
  return order === undefined ? undefined : { ...tokens, order };
}

/** Whether a value is first or last in its list, for its Move items. */
export function variablePlace(
  tokens: SiteTokenSet,
  identity: string
): { first: boolean; last: boolean } {
  const list = variableList(tokens, identity);
  const at = list.indexOf(identity);
  return { first: at <= 0, last: at === -1 || at === list.length - 1 };
}

/**
 * The set with a just-added variable put in the group its add row ends: a
 * colour in its named group, a spacing in the Spacing steps.
 */
export function inAddedGroup(
  tokens: SiteTokenSet,
  at: number,
  group: string | undefined
): SiteTokenSet {
  const token = tokens.tokens[at];
  // A colour joins its named group, whatever the group is called.
  if (
    group !== SPACING_STEPS_GROUP ||
    token === undefined ||
    token.kind === "color"
  ) {
    return inColourGroup(tokens, at, group);
  }
  if (lengthFamilyOf(token) !== "spacing") return tokens;
  const next = [...tokens.tokens];
  next[at] = { ...token, group };
  return { ...tokens, tokens: next };
}
