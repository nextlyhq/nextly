"use client";

/**
 * One model role in "Models for each role": what it is for, its model and
 * provider, "Set in config" and "Untested" where they apply, its fallback and
 * where that sends content, and the button that changes it. A role set in
 * `nextly.config.ts` is shown read-only, saying where to change it.
 *
 * @module admin/client/RoleRow
 */
import { Badge, Button } from "@nextlyhq/plugin-sdk/admin";
import type { AIModelRole } from "nextly/ai-contract";
import type { JSX } from "react";

import type { SettingsRole } from "../contract";

import { ROLE_WORDS } from "./words";

export interface RoleRowProps {
  role: AIModelRole;
  model: SettingsRole;
  /** A provider's name by its id. */
  nameOf: (provider: string) => string;
  /** Whether a model can be chosen at all: a provider is configured. */
  canChoose: boolean;
  onChange: (role: AIModelRole) => void;
}

/** A role's model, provider, tags and fallback, or that it has none. */
function RoleModelLines({
  model,
  nameOf,
}: {
  model: SettingsRole;
  nameOf: (provider: string) => string;
}): JSX.Element {
  if (model === null) {
    return (
      <p className="text-muted-foreground">
        No model. Tasks that need it stay hidden.
      </p>
    );
  }
  const fromConfig = model.setIn === "config";
  return (
    <>
      <p className="flex flex-wrap items-center gap-2">
        <span className="break-all font-mono">{model.model}</span>
        <span className="text-muted-foreground">{nameOf(model.provider)}</span>
        {fromConfig ? <Badge variant="default">Set in config</Badge> : null}
        {model.tested === "untested" ? (
          <Badge variant="warning">Untested</Badge>
        ) : null}
      </p>
      {model.fallback ? (
        <p className="text-muted-foreground">
          Fallback: <span className="font-mono">{model.fallback.model}</span> ·{" "}
          {nameOf(model.fallback.provider)}. If {nameOf(model.provider)} fails,
          content for this role may go to {nameOf(model.fallback.provider)}.
        </p>
      ) : null}
      {fromConfig ? (
        <p className="text-muted-foreground">
          Change it in{" "}
          <code className="font-mono text-xs">nextly.config.ts</code>.
        </p>
      ) : null}
    </>
  );
}

export function RoleRow({
  role,
  model,
  nameOf,
  canChoose,
  onChange,
}: RoleRowProps): JSX.Element {
  const words = ROLE_WORDS[role];
  const editable = model?.setIn !== "config" && canChoose;
  return (
    <li className="grid gap-2 p-4 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] sm:items-start sm:gap-4">
      <div>
        <p className="font-medium text-foreground">{words.name}</p>
        <p className="text-sm text-muted-foreground">{words.does}</p>
      </div>
      <div className="grid min-w-0 gap-1 text-sm">
        <RoleModelLines model={model} nameOf={nameOf} />
      </div>
      <div className="sm:justify-self-end">
        {editable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={
              model === null
                ? `Choose a model for ${words.name}`
                : `Change the model for ${words.name}`
            }
            onClick={() => onChange(role)}
          >
            {model === null ? "Choose" : "Change"}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
