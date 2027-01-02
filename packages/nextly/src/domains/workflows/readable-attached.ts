/**
 * The collections and Singles a workflow holds that a caller may read, by slug.
 *
 * One rule for two readers: the waiting list and its scope judge what can wait for the caller
 * from it, and the admin's workspace answer carries it, so the admin asks for a document's review
 * state, and whether anything can wait for its reader, only where a workflow can hold something.
 * Collections and Singles share one namespace of slugs, so one ask covers both.
 *
 * With no workflow attached anywhere it answers at once, with no read at all.
 *
 * @module domains/workflows/readable-attached
 */

import type { EntityKindRead } from "../../auth/access/removed-with-plugin";
import {
  readableEntities,
  type ReadAccessCaller,
} from "../../auth/entity-read-access";
import { registeredContentSnapshot } from "../../services/lib/registered-content-slugs";

import { registeredWorkflows } from "./registry";

/** Every collection and Single some registered workflow holds, by slug, each once. */
export function attachedEntitySlugs(): string[] {
  const slugs = new Set<string>();
  for (const registered of registeredWorkflows()) {
    for (const slug of registered.collections) slugs.add(slug);
    for (const slug of registered.singles) slugs.add(slug);
  }
  return [...slugs];
}

/**
 * The kind each attached slug is read as: the kind its workflow attaches it
 * as, or both where a collection and a Single hold it, attached or registered,
 * since the answer is kept by slug and must not read a departed entity of
 * either kind as its live namesake.
 */
async function attachedKinds(): Promise<
  (slug: string) => EntityKindRead | undefined
> {
  const collections = new Set<string>();
  const singles = new Set<string>();
  for (const registered of registeredWorkflows()) {
    for (const slug of registered.collections) collections.add(slug);
    for (const slug of registered.singles) singles.add(slug);
  }
  const { shared } = await registeredContentSnapshot();
  return slug => {
    if (shared?.has(slug) === true) return "both";
    if (collections.has(slug)) return singles.has(slug) ? "both" : "collection";
    return singles.has(slug) ? "single" : undefined;
  };
}

/** The attached collections and Singles `caller` may read, by slug. */
export async function readableAttachedEntities(
  caller: ReadAccessCaller
): Promise<Set<string>> {
  const attached = attachedEntitySlugs();
  if (attached.length === 0) return new Set();
  return readableEntities(attached, caller, await attachedKinds());
}
