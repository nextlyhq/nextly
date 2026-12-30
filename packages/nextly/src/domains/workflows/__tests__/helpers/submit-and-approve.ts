/**
 * A document's waiting change sent to review and approved, part by part, as the person `editor`
 * does it in the admin: each step names the version the part shows then.
 */
import type { TestNextly } from "../../../../plugins/test-nextly";
import { reviewStateOf } from "../../review-api";
import { takeWorkflowStep } from "../../steps";

/** The document whose parts are approved. */
export interface Reviewed {
  scopeKind: "collection" | "single";
  scopeSlug: string;
  entryId: string;
}

/** Submits and approves each of `parts`, a language or null for the shared part. */
export async function submitAndApprove(
  t: TestNextly,
  document: Reviewed,
  parts: readonly (string | null)[]
): Promise<void> {
  const caller = { kind: "user", userId: "editor" } as const;
  for (const step of ["submit", "approve"]) {
    for (const part of parts) {
      const state = await reviewStateOf(t.adapter as never, document, caller);
      const { revision, version } = state.parts.find(p => p.part === part)!;
      await takeWorkflowStep(
        t.adapter as never,
        {
          document,
          step,
          parts: [part],
          seen: [{ part, revision, version }],
          comment: "Read",
          caller,
        } as never
      );
    }
  }
}
