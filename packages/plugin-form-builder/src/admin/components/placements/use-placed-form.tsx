"use client";

/**
 * The form editor's side of where a form is placed: the pages it is on, for
 * "Used on N pages" and the question before Delete, and the status picker's
 * question before a live, placed form leaves the site.
 *
 * @module admin/components/placements/use-placed-form
 */
import { useState, type JSX } from "react";

import type { FormStatus } from "../editor/FormStatusMenu";

import {
  placementCount,
  useFormPlacements,
  type FormPlacements,
} from "./form-placements";
import { UnpublishFormDialog } from "./UnpublishFormDialog";

export interface PlacedForm {
  /** The pages the form is on, as far as they are known. */
  placements: FormPlacements | undefined;
  /** The same, only where the form is on at least one page. */
  placedOn: FormPlacements | undefined;
  /** Pick a status: asked first when a live form on pages would leave. */
  requestStatus: (status: FormStatus) => void;
  /** The question before a live form on pages leaves the site. */
  leaveDialog: JSX.Element;
}

export function usePlacedForm(args: {
  /** The form's id, read once the form is saved. */
  formId: string | undefined;
  /** Whether the form is saved: one that is not is on no page. */
  saved: boolean;
  /** The status as edited. */
  status: FormStatus;
  setStatus: (status: FormStatus) => void;
}): PlacedForm {
  const placements = useFormPlacements(args.saved ? args.formId : undefined);
  const placed = placements !== undefined && placementCount(placements) > 0;
  const [leavingFor, setLeavingFor] = useState<"draft" | "closed">();
  return {
    placements,
    placedOn: placed ? placements : undefined,
    requestStatus: status => {
      // Named first, then the author goes ahead or keeps it live.
      if (args.status === "published" && status !== "published" && placed) {
        setLeavingFor(status);
        return;
      }
      args.setStatus(status);
    },
    leaveDialog: (
      <UnpublishFormDialog
        target={leavingFor}
        placements={placements}
        onCancel={() => setLeavingFor(undefined)}
        onConfirm={status => {
          setLeavingFor(undefined);
          args.setStatus(status);
        }}
      />
    ),
  };
}
