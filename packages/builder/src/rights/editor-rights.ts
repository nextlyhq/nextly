/**
 * The kinds of change the person editing may make, as the editor reads them.
 *
 * The server judges every page write by the kinds of change it makes
 * (`pageEditKinds` in `@nextlyhq/blocks-engine`) and refuses a kind the
 * person's role lacks the switch for. The host answers the same question
 * once, from the same switches, and hands the answer to the shell; every
 * control that would make a kind the person may not make is held with the
 * reason, and nothing here asks for a permission itself.
 *
 * Absent, every kind is allowed: a host that grants no such switches edits
 * as it always did.
 *
 * @module rights/editor-rights
 */
import { PAGE_EDIT_KINDS, type PageEditKind } from "@nextlyhq/blocks-engine";
import { createContext, useContext, type Context } from "react";

import { ROLE_RIGHT_WORDS } from "../glossary/words";

/**
 * The kinds of change the person may make, or `undefined` for every kind.
 *
 * @experimental
 */
export type EditorAllowedEdits = ReadonlySet<PageEditKind> | undefined;

/** The answer, provided by the shell around everything it draws. */
export const EditorAllowedEditsContext: Context<EditorAllowedEdits> =
  createContext<EditorAllowedEdits>(undefined);

/** Whether `kind` is one the person may make, under `allowed`. */
export function editAllowed(
  allowed: EditorAllowedEdits,
  kind: PageEditKind
): boolean {
  return allowed === undefined || allowed.has(kind);
}

/**
 * Why a control making `kind` is held, or `undefined` where the person may
 * make it: the sentence a held control points to.
 */
export function heldForRole(
  allowed: EditorAllowedEdits,
  kind: PageEditKind
): string | undefined {
  return editAllowed(allowed, kind) ? undefined : ROLE_RIGHT_WORDS[kind];
}

/**
 * Why a set of kinds is refused, or `undefined` where every one is allowed:
 * the first missing kind's sentence, in the order the server names them.
 */
export function refusedForRole(
  allowed: EditorAllowedEdits,
  kinds: Iterable<PageEditKind>
): string | undefined {
  if (allowed === undefined) return undefined;
  const asked = new Set(kinds);
  const first = PAGE_EDIT_KINDS.find(
    kind => asked.has(kind) && !allowed.has(kind)
  );
  return first === undefined ? undefined : ROLE_RIGHT_WORDS[first];
}

/**
 * Why controls that may make any of `kinds` are held for the person, or
 * `undefined` where they may make at least one of them: each control's own
 * change is judged again as it is made. Nothing is held for no kind.
 */
export function heldUnlessAny(
  allowed: EditorAllowedEdits,
  kinds: ReadonlySet<PageEditKind>
): string | undefined {
  if (allowed === undefined || [...kinds].some(kind => allowed.has(kind))) {
    return undefined;
  }
  return refusedForRole(allowed, kinds);
}

/** The kinds the person may make, read where a control decides. */
export function useAllowedEdits(): EditorAllowedEdits {
  return useContext(EditorAllowedEditsContext);
}

/** Why a control making `kind` is held, read where it is drawn. */
export function useHeldForRole(kind: PageEditKind): string | undefined {
  return heldForRole(useAllowedEdits(), kind);
}
