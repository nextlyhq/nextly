"use client";

/**
 * The warning a Schema Builder collection or Single shows while its review workflow can't be
 * used at this start, so it has none: the workflow it names is no longer defined in code, or the
 * attachment is refused (most often because drafts are off), in the server's own words. Its
 * review state was removed and its drafts can be published without approval until it is fixed.
 *
 * On the collection in the Builder it offers to choose another workflow (its settings, on
 * Advanced); in Settings › Workflows it links to the collection in the Builder. The same warning
 * is in the start-up log, `nextly build` and `nextly migrate:check`.
 *
 * @module components/features/schema-builder/builder-settings-modal/WorkflowFallbackNotice
 */
import { Alert, AlertDescription, AlertTitle, Button } from "@nextlyhq/ui";
import { ArrowRight, TriangleAlert } from "lucide-react";
import type { JSX } from "react";

import { Link } from "@admin/components/ui/link";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import type { WorkflowFallback } from "@admin/types/workflows";

/** Why it has no workflow, in one sentence: which workflow, and why it can't be used. */
function whyLine(fallback: WorkflowFallback): JSX.Element {
  const named = <code className="text-xs">{fallback.workflow}</code>;
  if (fallback.reason === "missing") {
    return <>It names {named}, which this site no longer defines in code.</>;
  }
  // The server's reason, which starts lower-case after the colon a refusal is said with.
  return (
    <>
      It names {named}, which can&rsquo;t be used: {fallback.why}
    </>
  );
}

type WorkflowFallbackNoticeProps = {
  fallback: WorkflowFallback;
  /** How the entity is named: its address, as Settings › Workflows lists it. */
  name: string;
} & (
  | {
      /** On the entity in the Builder: Choose a workflow opens its settings. */
      where: "builder";
      onChoose: () => void;
      /**
       * Whether Status or Version history is off in its settings: the one refusal turning them
       * back on answers. Another (a permission collision, say) is answered as its reason says.
       */
      draftsOff: boolean;
    }
  | { where: "settings" }
);

export function WorkflowFallbackNotice(
  props: WorkflowFallbackNoticeProps
): JSX.Element {
  const { fallback, name } = props;
  const missing = fallback.reason === "missing";
  return (
    <Alert variant="warning" role="status">
      {/* Held at its size beside text that wraps on a phone. */}
      <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
      <div className="min-w-0 space-y-2">
        <AlertTitle>
          {props.where === "builder"
            ? `${name} has no review workflow right now`
            : `${name} has no review workflow`}
        </AlertTitle>
        <AlertDescription className="space-y-2">
          <p className="break-words">
            {whyLine(fallback)} Until then it has no workflow: its review state
            was removed, and its drafts can be published without approval.
          </p>
          {props.where === "builder" ? (
            <>
              <Button type="button" size="sm" onClick={props.onChoose}>
                Choose a workflow
              </Button>
              <p>
                {missing ? (
                  <>
                    Or add <code className="text-xs">{fallback.workflow}</code>{" "}
                    back in code.
                  </>
                ) : props.draftsOff ? (
                  "Or turn Status and Version history back on in its settings."
                ) : (
                  "Or change what the reason above names."
                )}{" "}
                The same warning shows in the start-up log,{" "}
                <code className="text-xs">nextly build</code>,{" "}
                <code className="text-xs">nextly migrate:check</code> and
                Settings › Workflows.
              </p>
            </>
          ) : (
            <Link
              href={buildRoute(
                fallback.kind === "collection"
                  ? ROUTES.BUILDER_COLLECTIONS_EDIT
                  : ROUTES.BUILDER_SINGLES_EDIT,
                { slug: fallback.slug }
              )}
              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
            >
              Open {name} in the Schema Builder
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Link>
          )}
        </AlertDescription>
      </div>
    </Alert>
  );
}
