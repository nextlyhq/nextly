"use client";

/**
 * The two key dialogs of "Providers and keys": saving a provider's key here
 * (write-only: the field is never filled in, and is emptied on close and
 * after a save), and removing a key saved here, which leaves the provider in
 * `nextly.config.ts` as it is.
 *
 * @module admin/client/KeyDialogs
 */
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@nextlyhq/plugin-sdk/admin";
import { useId, useState, type JSX } from "react";

import { Refusal } from "./parts";

export interface KeyDialogProps {
  open: boolean;
  /** The provider's name. */
  name: string;
  /** The saved key no longer opens, so it is asked for again. */
  askAgain: boolean;
  /** Whether a key is saved here already. */
  replacing: boolean;
  /** The variable the server's key is read from, which wins when set. */
  variable: string | null;
  /** Whether the site has a secret to save keys under. */
  secretPresent: boolean;
  /** Save the key: null when saved, else why not. */
  onSave: (key: string) => Promise<string | null>;
  onClose: () => void;
}

export function KeyDialog({
  open,
  name,
  askAgain,
  replacing,
  variable,
  secretPresent,
  onSave,
  onClose,
}: KeyDialogProps): JSX.Element {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const field = useId();
  const help = useId();
  const error = useId();

  const close = () => {
    setKey("");
    setRefused(null);
    onClose();
  };

  const blocked = !secretPresent || key.trim() === "";

  const save = async () => {
    if (blocked || saving) return;
    setSaving(true);
    const why = await onSave(key);
    setSaving(false);
    if (why === null) {
      close();
      return;
    }
    setRefused(why);
  };

  const title = askAgain
    ? `Enter ${name}’s key again`
    : replacing
      ? `Replace ${name}’s key`
      : `Save ${name}’s key here`;

  return (
    <Dialog open={open} onOpenChange={next => (next ? undefined : close())}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {askAgain
              ? "The site secret has changed since the key was saved, so it can’t be read. "
              : ""}
            The key is saved encrypted and never shown again, only its last four
            characters.
          </DialogDescription>
        </DialogHeader>
        {secretPresent ? (
          <div className="grid gap-2">
            <Label htmlFor={field}>API key</Label>
            <Input
              id={field}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={event => setKey(event.target.value)}
              aria-describedby={refused === null ? help : `${help} ${error}`}
              aria-invalid={refused === null ? undefined : true}
            />
            <p id={help} className="text-sm text-muted-foreground">
              {variable === null
                ? "Saved here, encrypted."
                : `If the server also has ${variable}, the server’s key is used.`}
            </p>
            {refused === null ? null : <Refusal id={error}>{refused}</Refusal>}
          </div>
        ) : (
          <Refusal>
            Keys can’t be saved here: this site has no secret. Set{" "}
            <code className="font-mono text-xs">NEXTLY_SECRET</code> where the
            site is deployed, then restart. Until then, put the key on the
            server.
          </Refusal>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            type="button"
            aria-disabled={blocked || saving || undefined}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save key"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface RemoveKeyDialogProps {
  open: boolean;
  name: string;
  /** The variable the provider then reads its key from, or null for none. */
  variable: string | null;
  /** Whether the server gives a key, so the provider keeps working. */
  serverHasKey: boolean;
  /** Remove it: null when removed, else why not. */
  onRemove: () => Promise<string | null>;
  onClose: () => void;
}

export function RemoveKeyDialog({
  open,
  name,
  variable,
  serverHasKey,
  onRemove,
  onClose,
}: RemoveKeyDialogProps): JSX.Element {
  const [removing, setRemoving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const close = () => {
    setRefused(null);
    onClose();
  };
  const remove = async () => {
    if (removing) return;
    setRemoving(true);
    const why = await onRemove();
    setRemoving(false);
    if (why === null) close();
    else setRefused(why);
  };
  const after = serverHasKey
    ? `${name} keeps working with the server’s key.`
    : variable === null
      ? `${name} is then called with no key.`
      : `Until ${variable} is set where the site is deployed, tasks that use ${name} are refused.`;
  return (
    <Dialog open={open} onOpenChange={next => (next ? undefined : close())}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Remove {name}’s saved key?</DialogTitle>
          <DialogDescription>
            The provider stays in nextly.config.ts; only the key saved here is
            removed. {after}
          </DialogDescription>
        </DialogHeader>
        {refused === null ? null : <Refusal>{refused}</Refusal>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            Keep it
          </Button>
          <Button
            type="button"
            variant="destructive"
            aria-disabled={removing || undefined}
            onClick={() => void remove()}
          >
            {removing ? "Removing…" : "Remove saved key"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
