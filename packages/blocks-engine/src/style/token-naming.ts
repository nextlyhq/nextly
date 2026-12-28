/**
 * Whether a site token's name and id can be used: the one rule the emitter,
 * the DTCG exporter and the DTCG importer share (`tokenNamingProblem`), and the
 * identity rule a rename applies on its own (`identityProblem`). Kept beside
 * `site-tokens`, which re-exports what callers outside it read.
 *
 * @module style/token-naming
 */
import {
  MAX_TOKEN_NAME_LENGTH,
  MAX_TOKEN_NAME_SEGMENTS,
  isAuthorableTokenName,
} from "./declarations";

/**
 * What is wrong with the name a token carries, or nothing.
 *
 * Answered once, for every gate that decides whether a token can be written —
 * the emitter, the DTCG exporter and the DTCG importer all ask it, and each
 * phrases its own message from the result. Returning the PROBLEM rather than a
 * sentence is what lets them share the rule without sharing wording that would
 * be wrong in two of the three.
 *
 * The split between grammar and length is the rule itself. A token's identity is
 * `id ?? name`, so a renamed token is written under its id and its display name
 * reaches no stylesheet and no exported file. Both fields meet the grammar,
 * because either can BE the identity and either would reach a selector; only the
 * identity meets the emission cap. Capping the display name instead drops a
 * working token the moment an author gives it a long label.
 */
export type TokenNamingProblem =
  | { field: "name" | "id"; reason: "grammar" }
  | { field: "name" | "id"; reason: "length" }
  | { field: "name"; reason: "depth" };

/**
 * Why a LABEL cannot be used, or nothing.
 *
 * A label is what an author reads. It never becomes a custom property, so the
 * emission cap does not reach it — that belongs to the identity.
 *
 * It does reach an exported file, though, and that is why it carries rules at
 * all: the DTCG exporter splits it on dots and makes each part a key, so its
 * grammar decides what those keys may contain and its DEPTH decides how far the
 * reader has to descend to find the token underneath them.
 */
function labelProblem(name: unknown): TokenNamingProblem | undefined {
  // Persisted settings reach here unvalidated, and `RegExp.test` COERCES: a
  // stored `123` becomes "123" and satisfies the grammar, after which the value
  // travels on as a number and throws where a string was assumed.
  if (typeof name !== "string") return { field: "name", reason: "grammar" };
  if (!isAuthorableTokenName(name)) return { field: "name", reason: "grammar" };
  // Counted in place: a label carries no length cap, so splitting it
  // materialises every part of an oversized one only to refuse it.
  let parts = 1;
  for (let at = 0; at < name.length && parts <= MAX_TOKEN_NAME_SEGMENTS; at++) {
    if (name[at] === ".") parts++;
  }
  if (parts > MAX_TOKEN_NAME_SEGMENTS)
    return { field: "name", reason: "depth" };
  return undefined;
}

/**
 * Why an IDENTITY cannot be used, or nothing.
 *
 * An identity is what a token is WRITTEN under — it becomes the custom property
 * and every stored reference reads it — so the emission cap applies. Depth does
 * not: an identity never becomes DTCG groups, and refusing one for its depth is
 * what clears a working id and breaks every reference to it.
 *
 * Separate from {@link labelProblem} rather than a flag on it, because the two
 * subjects take different rules and a caller holding a bare string cannot be
 * relied on to say which it has.
 */
export function identityProblem(
  identity: unknown,
  field: "name" | "id"
): TokenNamingProblem | undefined {
  if (typeof identity !== "string") return { field, reason: "grammar" };
  if (!isAuthorableTokenName(identity)) return { field, reason: "grammar" };
  if (identity.length > MAX_TOKEN_NAME_LENGTH)
    return { field, reason: "length" };
  return undefined;
}

/**
 * Why a token cannot be written, or nothing.
 *
 * Composed from the two rules above so each applies to its own subject: the
 * label is checked as a label, the identity as an identity. A token with an id
 * is checked as both, because the id is the identity and the name is the label.
 */
export function tokenNamingProblem(token: {
  name: unknown;
  id?: unknown;
}): TokenNamingProblem | undefined {
  const label = labelProblem(token.name);
  if (label !== undefined) return label;
  if (token.id !== undefined) {
    const stated = identityProblem(token.id, "id");
    if (stated !== undefined) return stated;
    return undefined;
  }
  // With no id the label IS the identity, so it meets the emission cap too.
  return identityProblem(token.name, "name");
}
