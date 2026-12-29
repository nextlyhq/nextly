/**
 * What a person chose for an app, kept while the page asks them again.
 *
 * @module admin/consent/choice
 */
import type { AccessLevel } from "../../oauth/sign-in/ceiling";
import type { AskAnswer } from "../../oauth/sign-in/consent-request";

/** How much the app may do, and the collections and Singles it may see. */
export interface Choice {
  readonly level: AccessLevel;
  readonly chosen: ReadonlySet<string>;
}

/**
 * The choice a card opens with. The first time that is Read only, on all the
 * person can read, or on nothing where that is more than one app may be given.
 * Asked again, it is what they last chose of what is still there: something
 * new is never ticked for them.
 */
export function startingChoice(
  { content, levels, mostContent }: AskAnswer,
  last: Choice | null
): Choice {
  const slugs = content.map(({ slug }) => slug);
  if (last === null) {
    return {
      level: "read",
      chosen: new Set(slugs.length > mostContent ? [] : slugs),
    };
  }
  return {
    level: levels.includes(last.level) ? last.level : "read",
    chosen: new Set(slugs.filter(slug => last.chosen.has(slug))),
  };
}
