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
import { useSave, type SaveAnswer } from "./use-save";

export interface KeyDialogProps {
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
  onSave: (key: string) => SaveAnswer;
  onClose: () => void;
}

/** The key dialog's title, for what it is asked for. */
function keyTitle(name: string, askAgain: boolean, replacing: boolean): string {
  if (askAgain) return `Enter ${name}’s key again`;
  return replacing ? `Replace ${name}’s key` : `Save ${name}’s key here`;
}

/** Why keys can't be saved here, and what to do instead. */
function NoSecret(): JSX.Element {
  return (
    <Refusal>
      Keys can’t be saved here: this site has no secret. Set{" "}
      <code className="font-mono text-xs">NEXTLY_SECRET</code> where the site is
      deployed, then restart. Until then, put the key on the server.
    </Refusal>
  );
}

/** The write-only key field, with what wins over it and a refusal beside it. */
function KeyField({
  value,
  variable,
  refused,
  onChange,
}: {
  value: string;
  variable: string | null;
  refused: string | null;
  onChange: (value: string) => void;
}): JSX.Element {
  const field = useId();
  const help = useId();
  const error = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={field}>API key</Label>
      <Input
        id={field}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={event => onChange(event.target.value)}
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
  );
}

export function KeyDialog({
  name,
  askAgain,
  replacing,
  variable,
  secretPresent,
  onSave,
  onClose,
}: KeyDialogProps): JSX.Element {
  const [key, setKey] = useState("");
  const close = () => {
    setKey("");
    onClose();
  };
  const save = useSave(close);
  const blocked = !secretPresent || key.trim() === "";
  return (
    <Dialog open onOpenChange={next => (next ? undefined : close())}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{keyTitle(name, askAgain, replacing)}</DialogTitle>
          <DialogDescription>
            {askAgain
              ? "The site secret has changed since the key was saved, so it can’t be read. "
              : ""}
            The key is saved encrypted and never shown again, only its last four
            characters.
          </DialogDescription>
        </DialogHeader>
        {secretPresent ? (
          <KeyField
            value={key}
            variable={variable}
            refused={save.refused}
            onChange={setKey}
          />
        ) : (
          <NoSecret />
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              save.clear();
              close();
            }}
          >
            Cancel
          </Button>
          <Button
            type="button"
            aria-disabled={blocked || save.saving || undefined}
            onClick={() => {
              if (!blocked) void save.run(() => onSave(key));
            }}
          >
            {save.saving ? "Saving…" : "Save key"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface RemoveKeyDialogProps {
  name: string;
  /** The variable the provider then reads its key from, or null for none. */
  variable: string | null;
  /** Whether the server gives a key, so the provider keeps working. */
  serverHasKey: boolean;
  /** Remove it: null when removed, else why not. */
  onRemove: () => SaveAnswer;
  onClose: () => void;
}

/** What happens to a provider once its saved key is gone. */
function afterRemoval(
  name: string,
  variable: string | null,
  serverHasKey: boolean
): string {
  if (serverHasKey) return `${name} keeps working with the server’s key.`;
  if (variable === null) return `${name} is then called with no key.`;
  return `Until ${variable} is set where the site is deployed, tasks that use ${name} are refused.`;
}

export function RemoveKeyDialog({
  name,
  variable,
  serverHasKey,
  onRemove,
  onClose,
}: RemoveKeyDialogProps): JSX.Element {
  const remove = useSave(onClose);
  return (
    <Dialog open onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Remove {name}’s saved key?</DialogTitle>
          <DialogDescription>
            The provider stays in nextly.config.ts; only the key saved here is
            removed. {afterRemoval(name, variable, serverHasKey)}
          </DialogDescription>
        </DialogHeader>
        {remove.refused === null ? null : <Refusal>{remove.refused}</Refusal>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Keep it
          </Button>
          <Button
            type="button"
            variant="destructive"
            aria-disabled={remove.saving || undefined}
            onClick={() => void remove.run(onRemove)}
          >
            {remove.saving ? "Removing…" : "Remove saved key"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
