/**
 * What a component write's hook reads off its context: the id being written,
 * the Direct API the request carries, whether the hook runs inside a
 * transaction its caller owns, and whether that Direct API can read a Single.
 *
 * Shared by the guards on a component write (the site default's guard among
 * them) and the component rewrite's check of the site's defaults, so each
 * reads the context the same way.
 *
 * @module component-hook-reads
 */
import type { ClassUsageDirectApi } from "./class-usage-runtime";
import type { DefaultLayoutDirectApi } from "./default-layout/store";

/**
 * The Direct API a guard reads through. The class index's declaration, which
 * `class-usage-runtime.test-d.ts` pins against the real `Nextly`, rather than
 * a second declaration beside it that could drift.
 */
export type LayoutGuardDirectApi = ClassUsageDirectApi;

/** Whether this hook is running inside a transaction its caller owns. */
export function isInsideACallerTransaction(context: unknown): boolean {
  return (
    typeof context === "object" &&
    context !== null &&
    (context as { executor?: unknown }).executor !== undefined
  );
}

/** Whether the Direct API handed to the hook can read a Single. */
export function readsSingles(
  nextly: unknown
): nextly is Pick<DefaultLayoutDirectApi, "findSingle"> {
  return (
    typeof nextly === "object" &&
    nextly !== null &&
    typeof (nextly as { findSingle?: unknown }).findSingle === "function"
  );
}

/**
 * The id being deleted or unpublished, or null when the context does not carry
 * one. A delete names it in `data`; an update may send only the changed fields,
 * so the row as stored names it there.
 */
export function componentIdOf(context: unknown): string | null {
  if (typeof context !== "object" || context === null) return null;
  const hook = context as { data?: unknown; originalData?: unknown };
  return idIn(hook.data) ?? idIn(hook.originalData);
}

/** A row's non-empty string `id`, or null. */
function idIn(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return null;
  const id = (row as { id?: unknown }).id;
  return typeof id === "string" && id !== "" ? id : null;
}

/** The Direct API the request carries, or null. */
export function directApiOf(context: unknown): LayoutGuardDirectApi | null {
  if (typeof context !== "object" || context === null) return null;
  const req = (context as { req?: unknown }).req;
  if (typeof req !== "object" || req === null) return null;
  const nextly = (req as { nextly?: unknown }).nextly;
  return typeof nextly === "object" && nextly !== null
    ? (nextly as LayoutGuardDirectApi)
    : null;
}
