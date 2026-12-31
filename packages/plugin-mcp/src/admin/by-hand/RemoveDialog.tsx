/**
 * The question before an app added by hand is removed: what ends with it, and
 * what became of asking.
 *
 * @module admin/by-hand/RemoveDialog
 */
import {
  apiErrorMessage,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  isApiError,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useState, type JSX } from "react";

import { MCP_PLUGIN } from "../contract";
import * as words from "../status/words";

/** Why the app wasn't removed, or null where it is gone, also by an earlier asking. */
async function remove(endpoint: string, id: string): Promise<string | null> {
  try {
    await writePluginRoute({
      plugin: MCP_PLUGIN,
      mount: "root",
      path: `${endpoint}/apps/${encodeURIComponent(id)}`,
      method: "DELETE",
    });
    return null;
  } catch (error) {
    if (!isApiError(error)) return words.REMOVE_UNANSWERED;
    // There is no such app any more: what was asked for.
    if (error.status === 404) return null;
    return apiErrorMessage(error, words.NOT_REMOVED);
  }
}

export function RemoveDialog({
  endpoint,
  app,
  onClose,
  onRemoved,
  returnFocus,
}: {
  endpoint: string;
  app: { readonly id: string; readonly name: string };
  onClose: () => void;
  onRemoved: () => void;
  /** Puts the focus where it goes once this has closed. */
  returnFocus: () => void;
}): JSX.Element {
  const [isSending, setIsSending] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  // Open until the site has answered, so that what came of it is told.
  const close = () => {
    if (!isSending) onClose();
  };
  const send = async (): Promise<void> => {
    if (isSending) return;
    setIsSending(true);
    setRefused(null);
    const why = await remove(endpoint, app.id);
    setIsSending(false);
    if (why === null) onRemoved();
    else setRefused(why);
  };
  return (
    <Dialog open onOpenChange={open => (open ? undefined : close())}>
      <DialogContent
        size="sm"
        onCloseAutoFocus={event => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="leading-snug [overflow-wrap:anywhere]">
            {words.askToRemove(app.name)}
          </DialogTitle>
          <DialogDescription>{words.WHAT_REMOVING_DOES}</DialogDescription>
        </DialogHeader>
        {refused === null ? null : (
          <p role="alert" className="text-sm text-danger-text">
            {refused}
          </p>
        )}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button
            type="button"
            variant="outline"
            aria-disabled={isSending || undefined}
            onClick={close}
          >
            {words.KEEP}
          </Button>
          <Button
            type="button"
            variant="destructive"
            aria-disabled={isSending || undefined}
            aria-busy={isSending}
            onClick={() => void send()}
          >
            {isSending ? words.REMOVING : words.REMOVE}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
