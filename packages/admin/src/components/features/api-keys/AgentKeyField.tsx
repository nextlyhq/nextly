"use client";

/**
 * AgentKeyField
 *
 * The switch that marks an API key as an agent's, shared by the create and
 * edit forms so both say the same thing. A marked key's calls are recorded as
 * an agent's and follow the rules agents follow; it is still an API key, so
 * it never approves, publishes without review or makes preview links.
 *
 * Laid out with `FieldShell`, as every other field on the key forms, and
 * driven by the form's own field through `checked` and `onCheckedChange`.
 */

import { FieldShell, Switch } from "@nextlyhq/ui";
import type { JSX } from "react";

/** The field's label, also what the keys list calls a marked key. */
export const AGENT_KEY_LABEL = "Agent's key";

/**
 * Why an agent's key that would never end is refused, as the server words it:
 * said by both forms before they submit.
 */
export const AGENT_KEY_MUST_END =
  "A key for an agent must end: choose 7d, 30d or 90d, not unlimited";

export interface AgentKeyFieldProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled: boolean;
  /** Why the mark can't be set as asked, shown under the field. */
  error?: string;
}

export function AgentKeyField({
  checked,
  onCheckedChange,
  disabled,
  error,
}: AgentKeyFieldProps): JSX.Element {
  return (
    <FieldShell
      label={AGENT_KEY_LABEL}
      error={error}
      description="Turn on for a key an AI agent will use. Its calls are recorded as an agent's and follow the rules for agents."
    >
      <Switch
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
      />
    </FieldShell>
  );
}
