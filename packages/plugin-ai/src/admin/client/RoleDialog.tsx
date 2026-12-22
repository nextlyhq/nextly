"use client";

/**
 * Choosing a role's model: the dated list's models that can serve the role,
 * grouped by provider, or another model of a provider's by name (shown
 * Untested until Test my key passes); an optional fallback on a second
 * provider, with where it sends content; and the server's reason, beside the
 * field, when it refuses the pick.
 *
 * @module admin/client/RoleDialog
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
import type { AIModelRole } from "nextly/ai-contract";
import { useId, useState, type JSX } from "react";

import type { SettingsRole } from "../contract";

import { Refusal, WarningLine } from "./parts";
import { ROLE_WORDS } from "./words";

/** A provider as the dialog offers it: its id, name and models for the role. */
export interface RoleChoiceProvider {
  readonly id: string;
  readonly name: string;
  readonly models: readonly string[];
}

/** A pick as the role route takes it. */
export interface RolePick {
  readonly provider: string;
  readonly model: string;
  readonly fallback?: { readonly provider: string; readonly model: string };
}

/** The option value naming another model of a provider's, typed by name. */
const OTHER = "\u0000other";

function valueOf(provider: string, model: string): string {
  return JSON.stringify([provider, model]);
}

function pickOf(value: string): { provider: string; model: string } | null {
  if (value === "") return null;
  const [provider, model] = JSON.parse(value) as [string, string];
  return { provider, model };
}

/** The roles a fallback is offered for: those that write or read text. */
function takesFallback(role: AIModelRole): boolean {
  return role !== "embedding" && role !== "image";
}

export interface RoleDialogProps {
  open: boolean;
  role: AIModelRole;
  current: SettingsRole;
  providers: readonly RoleChoiceProvider[];
  /** Save the pick: null when saved, else the server's reason. */
  onSave: (pick: RolePick) => Promise<string | null>;
  onClose: () => void;
}

export function RoleDialog({
  open,
  role,
  current,
  providers,
  onSave,
  onClose,
}: RoleDialogProps): JSX.Element {
  const words = ROLE_WORDS[role];
  const known = (provider: string, model: string) =>
    providers.some(each => each.id === provider && each.models.includes(model));
  const [model, setModel] = useState(() =>
    current === null ? "" : valueOf(current.provider, current.model)
  );
  const [otherProvider, setOtherProvider] = useState<string | null>(null);
  const [otherName, setOtherName] = useState("");
  const [fallback, setFallback] = useState(() =>
    current?.fallback
      ? valueOf(current.fallback.provider, current.fallback.model)
      : ""
  );
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const modelField = useId();
  const otherField = useId();
  const fallbackField = useId();
  const reason = useId();

  const first =
    otherProvider !== null
      ? otherName.trim() === ""
        ? null
        : { provider: otherProvider, model: otherName.trim() }
      : pickOf(model);
  const untested =
    otherProvider !== null ||
    (first !== null && !known(first.provider, first.model));
  const second = takesFallback(role) ? pickOf(fallback) : null;
  const secondName =
    second === null
      ? null
      : (providers.find(each => each.id === second.provider)?.name ??
        second.provider);
  const firstName =
    first === null
      ? null
      : (providers.find(each => each.id === first.provider)?.name ??
        first.provider);
  const blocked = first === null;

  const choose = (value: string) => {
    setRefused(null);
    if (value.startsWith(OTHER)) {
      setOtherProvider(value.slice(OTHER.length));
      setModel(value);
      return;
    }
    setOtherProvider(null);
    setModel(value);
    // A fallback on the provider now chosen would fail with it.
    if (pickOf(value)?.provider === pickOf(fallback)?.provider) setFallback("");
  };

  const save = async () => {
    if (blocked || saving || first === null) return;
    setSaving(true);
    const why = await onSave(
      second === null ? first : { ...first, fallback: second }
    );
    setSaving(false);
    if (why === null) onClose();
    else setRefused(why);
  };

  // The current model stays offered when the list doesn't name it.
  const currentUnlisted =
    current !== null && !known(current.provider, current.model)
      ? current
      : null;

  return (
    <Dialog open={open} onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Model for {words.name}</DialogTitle>
          <DialogDescription>
            {words.does} Every task that needs this role uses it.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor={modelField}>Model</Label>
            <select
              id={modelField}
              value={model}
              onChange={event => choose(event.target.value)}
              aria-invalid={refused === null ? undefined : true}
              aria-describedby={refused === null ? undefined : reason}
              className="h-[var(--nx-control-height)] rounded-md border border-input bg-background px-3 text-sm text-foreground"
            >
              {model === "" ? <option value="">Choose a model</option> : null}
              {currentUnlisted ? (
                <option
                  value={valueOf(
                    currentUnlisted.provider,
                    currentUnlisted.model
                  )}
                >
                  {currentUnlisted.model} (current)
                </option>
              ) : null}
              {providers.map(provider => (
                <optgroup key={provider.id} label={provider.name}>
                  {provider.models.map(each => (
                    <option key={each} value={valueOf(provider.id, each)}>
                      {each}
                    </option>
                  ))}
                  <option value={`${OTHER}${provider.id}`}>
                    Other {provider.name} model…
                  </option>
                </optgroup>
              ))}
            </select>
          </div>
          {otherProvider === null ? null : (
            <div className="grid gap-2">
              <Label htmlFor={otherField}>Model name</Label>
              <Input
                id={otherField}
                value={otherName}
                spellCheck={false}
                onChange={event => {
                  setRefused(null);
                  setOtherName(event.target.value);
                }}
              />
            </div>
          )}
          {refused === null ? (
            untested && first !== null ? (
              <p className="text-sm text-muted-foreground">
                Not in Nextly’s list: it will show as Untested until Test my key
                passes.
              </p>
            ) : null
          ) : (
            <Refusal id={reason}>{refused}</Refusal>
          )}
          {takesFallback(role) && providers.length > 1 ? (
            <div className="grid gap-2">
              <Label htmlFor={fallbackField}>Fallback model (optional)</Label>
              <select
                id={fallbackField}
                value={fallback}
                onChange={event => setFallback(event.target.value)}
                className="h-[var(--nx-control-height)] rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="">None</option>
                {providers
                  .filter(provider => provider.id !== first?.provider)
                  .map(provider => (
                    <optgroup key={provider.id} label={provider.name}>
                      {provider.models.map(each => (
                        <option key={each} value={valueOf(provider.id, each)}>
                          {each}
                        </option>
                      ))}
                    </optgroup>
                  ))}
              </select>
              {second === null ? (
                <p className="text-sm text-muted-foreground">
                  Used only when the first model’s provider fails. None by
                  default.
                </p>
              ) : (
                <WarningLine>
                  Used only when {firstName ?? "the first provider"} fails or
                  can’t be reached. Then content for this role goes to a second
                  provider, {secondName}. Which model answered is recorded.
                </WarningLine>
              )}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            aria-disabled={blocked || saving || undefined}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
