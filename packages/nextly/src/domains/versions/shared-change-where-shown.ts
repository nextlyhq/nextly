/**
 * A change to a document's shared part, asked the field rules of each language that shows it.
 *
 * The shared part's values show in every language it is live in, so a change to them, put live by
 * a publish of the shared part or by a publish of one language that carries or promotes it, is a
 * change to each of those languages: each one's field rules are asked of it, not only the rules of
 * the language whose change carries it. Each language is shown the change laid over its own live
 * document, with its own text on any structure the change holds (`sharedChangeIn`), so a text the
 * change holds for another language never reads as an edit here. The one walk every publish door
 * of an entry and of a Single takes; each asks its own field-write gate.
 *
 * @module domains/versions/shared-change-where-shown
 */
import type { ValidationIssue } from "../../shared/lib/entry-validation";

import { sharedChangeIn, type PartKeys } from "./part-drafts";

/**
 * The refusals of `change` in each of `locales`, each tagged with its language: `ask` is the
 * caller's own field-write gate, handed the change as that language is shown it (each field a
 * whole value) and that language's live values of the same fields. A gate that refuses by
 * throwing ends the walk with its refusal.
 */
export async function sharedChangeRefusalsWhereShown(args: {
  change: Readonly<Record<string, unknown>>;
  locales: readonly string[];
  /** The document's part keys, whose structured fields the change holds a share of. */
  keys: PartKeys;
  /** Each language's live document. */
  liveIn: (locale: string) => Promise<Record<string, unknown>>;
  ask: (
    locale: string,
    shown: Record<string, unknown>,
    live: Record<string, unknown>
  ) => Promise<readonly ValidationIssue[]>;
}): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  for (const locale of args.locales) {
    const live = await args.liveIn(locale);
    // Each field the change holds is its whole value, merged where it was built, with this
    // language's text on any structure it holds.
    const shown = sharedChangeIn(args.change, { keys: args.keys, live });
    // This language's live values of the same fields, with the document's identity: a gate judges
    // every protected field the live document it is handed holds, and a field the change leaves
    // out is no edit of it, so it is not handed one.
    const judged = Object.fromEntries(
      ["id", ...Object.keys(shown)]
        .filter(name => Object.hasOwn(live, name))
        .map(name => [name, live[name]])
    );
    for (const issue of await args.ask(locale, shown, judged)) {
      issues.push({ ...issue, locale });
    }
  }
  return issues;
}
