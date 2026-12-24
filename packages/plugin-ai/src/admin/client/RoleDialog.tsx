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
import { useSave } from "./use-save";
import { ROLE_WORDS } from "./words";

/** A provider as the dialog offers it: its id, name and models for the role. */
export interface RoleChoiceProvider {
  readonly id: string;
  readonly name: string;
  readonly models: readonly string[];
}

/** A model on a provider. */
interface Target {
  readonly provider: string;
  readonly model: string;
}

/** A pick as the role route takes it. */
export interface RolePick extends Target {
  readonly fallback?: Target;
}

/** The option value naming another model of a provider's, typed by name. */
const OTHER = "\u0000other";

function valueOf(target: Target): string {
  return JSON.stringify([target.provider, target.model]);
}

function targetOf(value: string): Target | null {
  if (value === "" || value.startsWith(OTHER)) return null;
  const [provider, model] = JSON.parse(value) as [string, string];
  return { provider, model };
}

/**
 * The roles a fallback is offered for: every role a run fails over on, text
 * and embeddings alike. Image has no run that fails over yet, so none is
 * offered there; one already saved is kept as it is rather than dropped.
 */
function takesFallback(role: AIModelRole): boolean {
  return role !== "image";
}

/** The fallback a save sends: the one chosen where the role takes one, else the one already saved. */
function fallbackToSave(
  role: AIModelRole,
  chosen: Target | null,
  current: SettingsRole,
  first: Target | null
): Target | null {
  if (takesFallback(role)) return chosen;
  // The saved one as the role route takes it: its provider and model alone,
  // without what resolving it added (whether it was tested). Dropped once
  // the first model is on its provider, where it could never answer.
  const saved = current?.fallback;
  if (saved === undefined || saved.provider === first?.provider) return null;
  return { provider: saved.provider, model: saved.model };
}

/** The native select's look, as the admin's inputs have it. */
const SELECT =
  "h-[var(--nx-control-height)] rounded-md border border-input bg-background px-3 text-sm text-foreground";

/** Each provider's models for the role, grouped under its name, and optionally another of its models by name. */
function ModelOptions({
  providers,
  offerOther,
}: {
  providers: readonly RoleChoiceProvider[];
  offerOther: boolean;
}): JSX.Element {
  return (
    <>
      {providers.map(provider => (
        <optgroup key={provider.id} label={provider.name}>
          {provider.models.map(model => (
            <option
              key={model}
              value={valueOf({ provider: provider.id, model })}
            >
              {model}
            </option>
          ))}
          {offerOther ? (
            <option value={`${OTHER}${provider.id}`}>
              Other {provider.name} model…
            </option>
          ) : null}
        </optgroup>
      ))}
    </>
  );
}

/** What the dialog says under the model: the server's refusal, or that a model is untested. */
function ModelHint({
  id,
  refused,
  untested,
}: {
  id: string;
  refused: string | null;
  untested: boolean;
}): JSX.Element | null {
  if (refused !== null) return <Refusal id={id}>{refused}</Refusal>;
  if (!untested) return null;
  return (
    <p className="text-sm text-muted-foreground">
      Not in Nextly’s list: it will show as Untested until Test my key passes.
    </p>
  );
}

/**
 * The fallback field and what a fallback does: the same model field as the
 * first model's, on the other providers, with None, and another model of a
 * provider's typed by name, since a provider's list may name none of them.
 */
function FallbackField({
  providers,
  first,
  choice,
  unlisted,
  nameOf,
}: {
  providers: readonly RoleChoiceProvider[];
  first: Target | null;
  choice: ModelChoice;
  /** The saved fallback, where the list doesn't name it. */
  unlisted: Target | null;
  nameOf: (provider: string) => string;
}): JSX.Element {
  const second = choice.first;
  return (
    <div className="grid gap-2">
      <ModelField
        label="Fallback model (optional)"
        none="None"
        value={choice.model}
        providers={providers.filter(each => each.id !== first?.provider)}
        unlisted={unlisted}
        reason={null}
        onChoose={choice.setModel}
      />
      {choice.otherProvider === null ? null : (
        <OtherModelField
          label="Fallback model name"
          value={choice.otherName}
          onChange={choice.setOtherName}
        />
      )}
      {second === null ? (
        <p className="text-sm text-muted-foreground">
          Used only when the first model’s provider fails. None by default.
        </p>
      ) : (
        <WarningLine>
          Used only when{" "}
          {first === null ? "the first provider" : nameOf(first.provider)} fails
          or can’t be reached. Then content for this role goes to a second
          provider, {nameOf(second.provider)}. Which model answered is recorded.
        </WarningLine>
      )}
    </div>
  );
}

/** A model chosen in the dialog, the first or the fallback. */
type ModelChoice = ReturnType<typeof useModelChoice>;

/** The model chosen, as the dialog holds it: a listed one, or another typed by name. */
function useModelChoice(current: Target | null | undefined) {
  const [model, setModel] = useState(() =>
    current === null || current === undefined ? "" : valueOf(current)
  );
  const [otherName, setOtherName] = useState("");
  const otherProvider = model.startsWith(OTHER)
    ? model.slice(OTHER.length)
    : null;
  const typed = otherName.trim();
  const first: Target | null =
    otherProvider === null
      ? targetOf(model)
      : typed === ""
        ? null
        : { provider: otherProvider, model: typed };
  return { model, setModel, otherProvider, otherName, setOtherName, first };
}

export interface RoleDialogProps {
  role: AIModelRole;
  current: SettingsRole;
  providers: readonly RoleChoiceProvider[];
  /** Save the pick: null when saved, else the server's reason. */
  onSave: (pick: RolePick) => Promise<string | null>;
  onClose: () => void;
}

/** Whether the dated list offers `target` among its provider's models. */
function isListed(
  providers: readonly RoleChoiceProvider[],
  target: Target
): boolean {
  return providers.some(
    each => each.id === target.provider && each.models.includes(target.model)
  );
}

/** A saved model the list doesn't name, so it stays offered; none where the list names it. */
function unlistedOf(
  providers: readonly RoleChoiceProvider[],
  saved: Target | null | undefined
): Target | null {
  return saved === null || saved === undefined || isListed(providers, saved)
    ? null
    : saved;
}

/**
 * The saved fallback to keep offering where the list doesn't name it; none
 * once the first model is on its provider, where it could never answer.
 */
function offeredSavedFallback(
  providers: readonly RoleChoiceProvider[],
  current: SettingsRole,
  first: Target | null
): Target | null {
  const saved = unlistedOf(providers, current?.fallback);
  return saved !== null && saved.provider === first?.provider ? null : saved;
}

/** The provider a select's value names, a listed model's or another typed by name. */
function providerOf(value: string): string | null {
  if (value.startsWith(OTHER)) return value.slice(OTHER.length);
  return targetOf(value)?.provider ?? null;
}

/** The model select: the current model where the list lacks it, then each provider's. */
function ModelField({
  label = "Model",
  none = null,
  value,
  providers,
  unlisted,
  reason,
  onChoose,
}: {
  label?: string;
  /** An always-offered empty choice's words, as a fallback's None; else one only until a model is chosen. */
  none?: string | null;
  value: string;
  providers: readonly RoleChoiceProvider[];
  unlisted: Target | null;
  /** The id of the refusal beside the field, while there is one. */
  reason: string | null;
  onChoose: (value: string) => void;
}): JSX.Element {
  const field = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={field}>{label}</Label>
      <select
        id={field}
        value={value}
        onChange={event => onChoose(event.target.value)}
        aria-invalid={reason === null ? undefined : true}
        aria-describedby={reason ?? undefined}
        className={SELECT}
      >
        {none !== null ? (
          <option value="">{none}</option>
        ) : value === "" ? (
          <option value="">Choose a model</option>
        ) : null}
        {unlisted === null ? null : (
          <option value={valueOf(unlisted)}>{unlisted.model} (current)</option>
        )}
        <ModelOptions providers={providers} offerOther />
      </select>
    </div>
  );
}

/** Another model of a provider's, typed by name. */
function OtherModelField({
  label = "Model name",
  value,
  onChange,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
}): JSX.Element {
  const field = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={field}>{label}</Label>
      <Input
        id={field}
        value={value}
        spellCheck={false}
        onChange={event => onChange(event.target.value)}
      />
    </div>
  );
}

export function RoleDialog({
  role,
  current,
  providers,
  onSave,
  onClose,
}: RoleDialogProps): JSX.Element {
  const words = ROLE_WORDS[role];
  const choice = useModelChoice(current);
  const fallback = useModelChoice(current?.fallback);
  const saver = useSave(onClose);
  const reason = useId();
  const first = choice.first;
  const nameOf = (id: string) =>
    providers.find(each => each.id === id)?.name ?? id;
  const second = fallbackToSave(role, fallback.first, current, first);
  const refused = saver.refused;

  const choose = (value: string) => {
    saver.clear();
    choice.setModel(value);
    // A fallback on the provider now chosen would fail with it.
    if (providerOf(value) === providerOf(fallback.model)) {
      fallback.setModel("");
    }
  };

  // "Other … model" chosen for the fallback with no name typed yet: not
  // "None", which would remove the saved fallback, so Save waits for a name.
  const fallbackUnnamed =
    takesFallback(role) &&
    fallback.otherProvider !== null &&
    fallback.first === null;
  const save = () => {
    if (first === null || fallbackUnnamed) return;
    void saver.run(() =>
      onSave(second === null ? first : { ...first, fallback: second })
    );
  };

  return (
    <Dialog open onOpenChange={next => (next ? undefined : onClose())}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Model for {words.name}</DialogTitle>
          <DialogDescription>
            {words.does} Every task that needs this role uses it.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <ModelField
            value={choice.model}
            providers={providers}
            // The current model stays offered when the list doesn't name it.
            unlisted={unlistedOf(providers, current)}
            reason={refused === null ? null : reason}
            onChoose={choose}
          />
          {choice.otherProvider === null ? null : (
            <OtherModelField
              value={choice.otherName}
              onChange={typed => {
                saver.clear();
                choice.setOtherName(typed);
              }}
            />
          )}
          <ModelHint
            id={reason}
            refused={refused}
            untested={first !== null && !isListed(providers, first)}
          />
          {takesFallback(role) && providers.length > 1 ? (
            <FallbackField
              providers={providers}
              first={first}
              choice={fallback}
              unlisted={offeredSavedFallback(providers, current, first)}
              nameOf={nameOf}
            />
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            aria-disabled={
              first === null || fallbackUnnamed || saver.saving || undefined
            }
            onClick={save}
          >
            {saver.saving ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
