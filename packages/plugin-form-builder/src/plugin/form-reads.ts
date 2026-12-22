/**
 * Reading forms: the `submissionCount` put on every form a read returns, and
 * fetching a submission's parent form as system.
 */

import { NextlyError } from "@nextlyhq/plugin-sdk";

import {
  SCHEMA_ONLY_CONTEXT,
  SCHEMA_ONLY_READ,
} from "../utils/schema-only-read";

import type { NextlyInstance } from "./instance";

/**
 * Fetch the parent form document for a submission.
 */
/**
 * Put a real `submissionCount` on every form a read returned.
 *
 * Spam is excluded, because the number answers "how many people submitted", not
 * "how many bots". `afterRead` fires for single reads and for list reads, so
 * both shapes are handled; the counts run concurrently, and form lists are
 * paginated, so this is a bounded fan-out of small indexed queries rather than
 * a serial walk.
 *
 * A read that asked for the schema alone is left alone. A submission write
 * reads its parent form only to check the payload against that form's fields,
 * and counting there is presentation work nobody on that path reads. It also
 * grows with the form's history, so every submission was paying for a count of
 * every submission before it.
 *
 * The flag decides how much work to do and nothing else. Forged, the worst it
 * can produce is a form read whose `submissionCount` is absent, and it cannot
 * come from a request body in any case: the hook context is set by the
 * server-side caller of the service.
 */
export async function injectSubmissionCount(
  context: unknown,
  submissionSlug: string,
  nextly: NextlyInstance
): Promise<void> {
  const hook = context as {
    data?: unknown;
    context?: Record<string, unknown>;
  };
  if (hook.context?.[SCHEMA_ONLY_READ] === true) return;

  const records = Array.isArray(hook.data)
    ? hook.data
    : hook.data
      ? [hook.data]
      : [];
  await Promise.all(
    records.map(async record => {
      const form = record as Record<string, unknown>;
      if (typeof form.id !== "string") return;
      try {
        // Count as system: whoever may read the form may see its submission
        // volume without holding submission read rights.
        form.submissionCount = await nextly.services.collections.count(
          submissionSlug,
          {
            where: {
              form: { equals: form.id },
              status: { not_equals: "spam" },
            },
          },
          { as: "system" }
        );
      } catch {
        // A failed count must never break reading the form itself.
        form.submissionCount = 0;
      }
    })
  );
}

export async function fetchParentForm(
  formsSlug: string,
  formId: string,
  nextly: NextlyInstance
): Promise<Record<string, unknown> | null> {
  try {
    // D35/D56: read the parent form through the secure managed service as
    // system — the afterCreate hook runs without an ambient user. Replaces the
    // legacy `getCollectionsHandler()` + `overrideAccess` runtime path.
    //
    // The slug arrives RESOLVED. Passing `formOverrides.slug` read the declared
    // name, which a host that renames the collection has taken out of the
    // registry, so the lookup found nothing on exactly the installs the rename
    // API supports.
    //
    // NOT on the caller's transaction, and it cannot be here. The plugin facade
    // rebuilds its context from `user` and `overrideAccess` alone, and
    // `CollectionService.findEntryById` forwards only those two to the entry
    // service, so an executor has nowhere to go on this path: passing one
    // looked like transaction awareness and was discarded before the query.
    //
    // The cost is written down rather than hidden. A submission created inside
    // a transaction alongside a form created in that same transaction cannot
    // see it and is refused, and on a pool whose only connection the
    // transaction holds, this read waits for it. Both fail safely. The pattern
    // for fixing it exists in collection-hook-service and
    // collection-access-service, which forward a context's executor for exactly
    // this reason; bringing it here means changing the entry service and the
    // plugin facade with it.
    const form = await nextly.services.collections.findEntryById(
      formsSlug,
      formId,
      { as: "system", context: { ...SCHEMA_ONLY_CONTEXT } }
    );
    return form;
  } catch (err) {
    // A form that is not there is an answer, and the caller decides what a
    // submission naming no form means. Anything else is the read itself
    // failing, and it is rethrown: swallowing a pool timeout or a throwing
    // `afterRead` hook turned a server fault into "this form could not be
    // read", so the writer was told their submission was invalid, with a status
    // that says not to retry.
    if (!NextlyError.isNotFound(err)) throw err;
    nextly.logger.error?.("Form Builder: form not found", {
      formId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
