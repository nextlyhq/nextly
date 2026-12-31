/**
 * The mark beside a setting the site's code sets that an admin can change
 * too, drawn from the plugin's answer for that setting:
 *
 * - changed here: "Changed here", the code's value ("Your code says
 *   1024px") and "Use the code value", which removes the change;
 * - locked by the code: "Set by your developer", with the setting shown
 *   read-only by the screen around it;
 * - neither: nothing.
 *
 * One component, drawn by the Design panel and by the Page Builder's
 * Settings, so every setting says it the same way.
 *
 * @module panels/design/code-value-mark
 */
import { Badge, Button } from "@nextlyhq/ui";
import { Lock } from "lucide-react";
import * as React from "react";

import { CODE_VALUE_WORDS, yourCodeSays } from "../../glossary/words";

/** How a setting the site's code also sets stands. */
export interface CodeValueState {
  /** An admin's change is in use in place of the code's value. */
  readonly changed: boolean;
  /** The code locks it. */
  readonly locked: boolean;
}

export interface CodeValueMarkProps {
  /** How the setting stands. */
  readonly state: CodeValueState;
  /** The code's value, as the screen writes values ("1024px"). */
  readonly codeValue: string;
  /**
   * Removes the admin's change, so the code's value applies. Absent, the
   * way back is not offered (a reader who may not change the setting).
   */
  readonly onUseCode?: () => void;
  /** While a change is being saved: the way back waits for it. */
  readonly disabled?: boolean;
  /**
   * Whether "Changed here" is said in this line; `false` where the screen
   * says it beside each value changed (a screen size's row).
   */
  readonly showTag?: boolean;
}

/** "Changed here" as a tag, for a screen that says it beside a value. */
export function ChangedHereTag(): React.JSX.Element {
  return <Badge variant="primary">{CODE_VALUE_WORDS.changedHere}</Badge>;
}

/** The line under a setting the site's code sets: see the module. */
export function CodeValueMark({
  state,
  codeValue,
  onUseCode,
  disabled = false,
  showTag = true,
}: CodeValueMarkProps): React.JSX.Element | null {
  if (state.locked) {
    return (
      <p
        className="flex items-center gap-1.5 text-xs text-muted-foreground"
        data-code-value="locked"
      >
        <Lock className="size-3.5 shrink-0" aria-hidden="true" />
        {CODE_VALUE_WORDS.setByDeveloper}
      </p>
    );
  }
  if (!state.changed) return null;
  return (
    <p
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground"
      data-code-value="changed"
    >
      {showTag ? <ChangedHereTag /> : null}
      <span>{yourCodeSays(codeValue)}</span>
      {onUseCode === undefined ? null : (
        <>
          <span aria-hidden="true">·</span>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs"
            disabled={disabled}
            onClick={onUseCode}
          >
            {CODE_VALUE_WORDS.useCodeValue}
          </Button>
        </>
      )}
    </p>
  );
}
