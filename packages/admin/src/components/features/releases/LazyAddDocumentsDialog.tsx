"use client";

/**
 * The release page's Add documents sheet, with its code fetched when it first
 * opens: it is a picker most visits to a release never open.
 *
 * Until the code arrives, a sheet in the same frame stands in for it, opened
 * on the click itself, so the click is answered at once and nothing moves
 * when the real sheet replaces it. A failed fetch is said in that sheet with
 * a way to try again, and the page beside it stays as it was.
 *
 * @module components/features/releases/LazyAddDocumentsDialog
 */

import type { JSX } from "react";

import { Loader2, X } from "@admin/components/icons";
import { useHasOpened } from "@admin/components/shared/modal-awaiting-code";
import { ModuleLoadFailure } from "@admin/components/shared/module-load-failure";
import {
  Button,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Skeleton,
} from "@admin/components/ui";
import { useRetryableModule } from "@admin/hooks/useRetryableModule";
import { retryableModule } from "@admin/lib/retryable-module";

import { ADD_DOCUMENTS_SHEET_FRAME } from "./add-documents";
import type { AddDocumentsDialogProps } from "./AddDocumentsDialog";
import { useReturnFocusOnClose } from "./dialog-opener";

const addDocumentsModule = retryableModule(() =>
  import("./AddDocumentsDialog").then(m => m.AddDocumentsDialog)
);

/** The sheet as it stands until its code has arrived, or could not. */
function SheetAwaitingCode({
  open,
  onOpenChange,
  failure,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  failure: { exhausted: boolean; onRetry: () => void } | null;
  /**
   * Where focus goes when this closes before the code arrives: the real
   * sheet's own focus return, so closing while it loads lands where closing
   * it afterwards would.
   */
  returnFocus?: (event: Event) => void;
}): JSX.Element {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className={ADD_DOCUMENTS_SHEET_FRAME}
        {...(returnFocus ? { onCloseAutoFocus: returnFocus } : {})}
      >
        <SheetHeader className="space-y-1 border-b border-border px-5 py-4 text-left">
          {/* The same title row as the real sheet, close control included:
            on a phone the sheet covers the page, so there is no scrim to tap
            while its code is on its way. */}
          <div className="flex items-start justify-between gap-3">
            <SheetTitle className="text-base">
              {failure ? "Could not open" : "Add documents"}
            </SheetTitle>
            <SheetClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-mr-2 -mt-1 h-8 w-8 shrink-0 p-0"
                aria-label="Close"
              >
                <X aria-hidden className="h-4 w-4" />
              </Button>
            </SheetClose>
          </div>
          <SheetDescription className="sr-only">
            {failure ? "Add documents could not be loaded." : "Loading…"}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-3 px-5 py-4">
          {failure ? (
            <ModuleLoadFailure
              message="Add documents could not be loaded."
              exhausted={failure.exhausted}
              onRetry={failure.onRetry}
            />
          ) : (
            <>
              <div className="flex items-center justify-center py-6">
                <Loader2
                  aria-hidden
                  className="h-6 w-6 animate-spin text-muted-foreground"
                />
              </div>
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-3/4" />
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function LoadedAddDocumentsDialog(props: AddDocumentsDialogProps): JSX.Element {
  const { state, attempt, retry } = useRetryableModule(
    addDocumentsModule,
    "The add documents sheet's code"
  );
  if (state.status === "ok") {
    const AddDocumentsDialog = state.value;
    return <AddDocumentsDialog {...props} />;
  }
  return (
    <SheetAwaitingCode
      open={props.open}
      onOpenChange={props.onOpenChange}
      {...(props.returnFocus ? { returnFocus: props.returnFocus } : {})}
      failure={
        state.status === "error"
          ? { exhausted: attempt > 0, onRetry: retry }
          : null
      }
    />
  );
}

export function LazyAddDocumentsDialog(
  props: AddDocumentsDialogProps
): JSX.Element | null {
  // The opener is read here, in the render the click causes: this component
  // is on the page before the sheet opens, while the sheet that stands in
  // for the code takes focus as it opens, so the real sheet, rendered after
  // the code arrives, would find that stand-in focused instead.
  const returnFocus = useReturnFocusOnClose(props.open);
  return useHasOpened(props.open) ? (
    <LoadedAddDocumentsDialog {...props} returnFocus={returnFocus} />
  ) : null;
}
