"use client";

/**
 * Rename a component, from the builder's Components panel: its title, on its
 * live copy and every pending draft alike (`POST /components/:id/rename`).
 * Nothing is published, and pages, which draw a component by id, are
 * unchanged.
 *
 * The dialog stays open while the rename is on its way, and says a refusal in
 * the route's own words beside the field.
 *
 * Drawn with the admin's own dialog, as Delete component's is, so it sits
 * beside it rather than among the editor's chrome.
 *
 * @module admin/RenameComponentDialog
 */
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@nextlyhq/ui";
import { useId, useState, type FormEvent, type JSX } from "react";

// The CONTRACT, not the route: the route reaches the store through
// server-only modules.
import {
  MAX_COMPONENT_TITLE,
  renamePath,
  type RenameRequest,
} from "../component-actions-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";

import { refusalMessage } from "./save-pattern-client";

/** Said when a rename is refused without words of its own. */
const RENAME_FAILED = "The component could not be renamed. Try again.";

/** Which component, and what follows. */
export interface RenameComponentDialogProps {
  readonly componentId: string;
  /** Its title now, which the field starts with. */
  readonly title: string;
  /** Closed with the name unchanged. */
  readonly onClose: () => void;
  /** Closed once the new name is saved. */
  readonly onRenamed: () => void;
}

/** The dialog, open while it is drawn. */
export function RenameComponentDialog({
  componentId,
  title,
  onClose,
  onRenamed,
}: RenameComponentDialogProps): JSX.Element {
  const [name, setName] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fieldId = useId();
  const trimmed = name.trim();

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (trimmed === "" || saving) return;
    setSaving(true);
    setError(null);
    try {
      await writePluginRoute({
        plugin: PAGE_BUILDER_PLUGIN_NAME,
        path: renamePath(componentId),
        body: { title: trimmed } satisfies RenameRequest,
      });
      onRenamed();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? refusalMessage(cause, RENAME_FAILED)
          : RENAME_FAILED
      );
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={next => {
        // A dismissal while the rename is on its way is ignored: it would not
        // stop the request, and the author would believe it had.
        if (!next && !saving) onClose();
      }}
    >
      <DialogContent>
        <form onSubmit={event => void submit(event)}>
          <DialogHeader>
            <DialogTitle>Rename component</DialogTitle>
            <DialogDescription>
              Pages that use it keep using it under its new name.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5 py-4">
            <Label htmlFor={fieldId}>Name</Label>
            <Input
              id={fieldId}
              value={name}
              autoFocus
              maxLength={MAX_COMPONENT_TITLE}
              onChange={event => setName(event.target.value)}
            />
            {error === null ? null : (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={trimmed === "" || saving}>
              {saving ? "Renaming…" : "Rename"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
